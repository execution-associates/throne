//! The way to the site: its few answers about the account, and the sockets it carries. It is
//! asked where a machine is and to pass on bytes; nothing it says is believed about who that is.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use super::noise::PAYLOAD;

pub const PING: Duration = Duration::from_secs(20);
/// A socket that has said nothing for this long is dead.
pub const DEAD: Duration = Duration::from_secs(50);
const WAIT: Duration = Duration::from_secs(20);

pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// Why the site did not do it.
#[derive(Debug)]
pub enum Refused {
    /// The sign-in is over, or not yet given.
    SignedOut,
    /// The machine is not connected.
    Offline,
    Other(String),
}

impl From<Refused> for String {
    fn from(refused: Refused) -> String {
        match refused {
            Refused::SignedOut => "signed-out".into(),
            Refused::Offline => "offline".into(),
            Refused::Other(why) => why,
        }
    }
}

fn unreachable<E>(_: E) -> Refused {
    Refused::Other("unreachable".into())
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Seen {
    pub id: String,
    pub online: bool,
    /// Epoch ms: since when it has been as it is; null for one that never came.
    pub since: Option<u64>,
    /// Why nothing opens through the site just now, in its words: passed on to the page as it is,
    /// which shows it as text (packages/ui/src/linked/why.ts). A site need not say it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<serde_json::Value>,
}

pub struct Site<'a> {
    pub origin: &'a str,
    pub token: &'a str,
}

impl Site<'_> {
    async fn answer(&self, request: reqwest::RequestBuilder) -> Result<reqwest::Response, Refused> {
        let answer = request
            .bearer_auth(self.token)
            .timeout(WAIT)
            .send()
            .await
            .map_err(unreachable)?;
        match answer.status().as_u16() {
            200..=299 => Ok(answer),
            401 => Err(Refused::SignedOut),
            409 => Err(Refused::Other("other-account".into())),
            _ => Err(Refused::Other("unreachable".into())),
        }
    }

    fn client() -> Result<reqwest::Client, Refused> {
        reqwest::Client::builder()
            // The token goes to the site and nowhere it points to.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(unreachable)
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, Refused> {
        let request = Self::client()?.get(format!("{}/api/link/app/{path}", self.origin));
        self.answer(request)
            .await?
            .json()
            .await
            .map_err(unreachable)
    }

    pub async fn post<B: Serialize>(&self, path: &str, body: &B) -> Result<(), Refused> {
        let request = Self::client()?
            .post(format!("{}/api/link/app/{path}", self.origin))
            .json(body);
        self.answer(request).await.map(|_| ())
    }

    /// Why nothing opens through the site just now, in one line of its own words, if it has any.
    pub async fn why(&self) -> Option<String> {
        words(self.get::<serde_json::Value>("me").await.ok()?.get("why")?)
    }

    pub async fn dial(&self, path: &str) -> Result<Socket, Refused> {
        let address = format!(
            "{}/api/link/app/{path}",
            self.origin.replacen("http", "ws", 1)
        );
        let mut request = address.into_client_request().map_err(unreachable)?;
        let bearer = format!("Bearer {}", self.token)
            .parse()
            .map_err(unreachable)?;
        request.headers_mut().insert("authorization", bearer);
        let limits = WebSocketConfig::default()
            .max_message_size(Some(PAYLOAD))
            .max_frame_size(Some(PAYLOAD));
        let dialled = tokio_tungstenite::connect_async_with_config(request, Some(limits), true);
        match tokio::time::timeout(WAIT, dialled).await {
            Ok(Ok((socket, _))) => Ok(socket),
            Ok(Err(tokio_tungstenite::tungstenite::Error::Http(answer))) => {
                Err(match answer.status().as_u16() {
                    401 => Refused::SignedOut,
                    // With 402 the site has a reason of its own, which it is asked for (`why`).
                    402 | 404 | 503 => Refused::Offline,
                    _ => Refused::Other("unreachable".into()),
                })
            }
            _ => Err(Refused::Other("unreachable".into())),
        }
    }
}

/// A site's reason as text, no longer than the page takes one (packages/ui/src/linked/why.ts).
fn words(why: &serde_json::Value) -> Option<String> {
    let line = |name: &str, most: usize| {
        let text = why.get(name)?.as_str()?.trim();
        (!text.is_empty()).then(|| text.chars().take(most).collect::<String>())
    };
    Some(format!("{}. {}", line("title", 120)?, line("text", 600)?))
}

/// The next payload, or none once the socket is over. Said by the relay itself: nothing.
pub async fn next(socket: &mut Socket) -> Option<Vec<u8>> {
    loop {
        match socket.next().await? {
            Ok(Message::Binary(bytes)) => return Some(bytes.to_vec()),
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(_) => {}
        }
    }
}

pub async fn say(socket: &mut Socket, payload: Vec<u8>) -> Result<(), String> {
    socket
        .send(Message::Binary(payload.into()))
        .await
        .map_err(|_| "The connection was lost.".into())
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};

    use super::*;

    /// A site that opens nothing just now, and says why where it is asked.
    fn site(status: &'static str, me: &'static str) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut asked = Vec::new();
                let mut part = [0; 1024];
                while !asked.windows(4).any(|end| end == b"\r\n\r\n") {
                    let read = stream.read(&mut part).unwrap();
                    if read == 0 {
                        break;
                    }
                    asked.extend_from_slice(&part[..read]);
                }
                let (status, body) = if asked.starts_with(b"GET /api/link/app/me ") {
                    ("200 OK", me)
                } else {
                    (status, "{}")
                };
                let length = body.len();
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {length}\r\nconnection: close\r\n\r\n{body}"
                );
            }
        });
        origin
    }

    #[test]
    fn a_site_with_a_reason_is_asked_for_it() {
        // As Link::load does it: this test may be the first of them all.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let origin = site(
            "402 Payment Required",
            r#"{"why":{"title":" Closed today ","text":"Back tomorrow."}}"#,
        );
        let token = "t";
        let there = Site {
            origin: &origin,
            token,
        };
        tauri::async_runtime::block_on(async {
            for path in ["connect?machine=m", "pair?room=r"] {
                assert!(matches!(there.dial(path).await, Err(Refused::Offline)));
            }
            assert_eq!(
                there.why().await.as_deref(),
                Some("Closed today. Back tomorrow.")
            );
        });
        let origin = site("500 No", r#"{"user":"sam"}"#);
        let there = Site {
            origin: &origin,
            token,
        };
        tauri::async_runtime::block_on(async {
            assert!(matches!(
                there.dial("pair?room=r").await,
                Err(Refused::Other(_))
            ));
            assert_eq!(there.why().await, None);
        });
        assert_eq!(words(&serde_json::json!({ "title": "x", "text": 7 })), None);
    }
}
