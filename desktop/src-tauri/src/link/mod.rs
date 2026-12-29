//! Machines this app opens through a site that only passes sealed bytes on (`throne join` at the
//! machine). The app's UI is its own, bundled and never the site's; its key for each machine is
//! made here, kept in the system's keystore and never handed to the page; and a machine is the
//! one whose key was pinned when the person typed its code.
//!
//! Only the window this opens may call these commands, and only its bundled page.

mod code;
mod keys;
mod noise;
mod relay;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, Manager, State, WebviewUrl};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

use keys::Keys;
use noise::{Handshake, Key};
use relay::{Seen, Site};

pub const WINDOW: &str = "linked";

pub fn base64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}
fn from_base64url(text: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text)
        .ok()
}
fn key_from(text: &str) -> Option<Key> {
    from_base64url(text)?.try_into().ok()
}

/// A machine this app was let in to.
#[derive(Serialize, Deserialize, Clone)]
pub struct Machine {
    id: String,
    name: String,
    /// Its public key, pinned at pairing.
    key: String,
}

#[derive(Default, Serialize, Deserialize, Clone)]
struct Kept {
    site: Option<String>,
    machines: Vec<Machine>,
    #[serde(default)]
    hold_updates: bool,
}

/// A pairing under way, whose words are on both screens.
struct Meeting {
    answer: Option<oneshot::Sender<bool>>,
    done: Option<oneshot::Receiver<Result<Machine, String>>>,
}

pub struct Link {
    file: PathBuf,
    /// The file is there and could not be read: which machines this app opens is not known.
    unreadable: bool,
    kept: Mutex<Kept>,
    keys: Keys,
    /// A token shown to the site, waiting for the person to approve it there.
    asked: Mutex<Option<(String, String)>>,
    meeting: Mutex<Option<Meeting>>,
    open: Mutex<HashMap<u32, mpsc::UnboundedSender<Vec<u8>>>>,
    next: AtomicU32,
}

impl Link {
    pub fn load(folder: PathBuf) -> Self {
        // One provider for every TLS connection, the updater's own: rustls asks for it by name.
        // What must stay secret does not rest on it, but on the channel inside (noise.rs).
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let file = folder.join("link.json");
        let (kept, unreadable) = remembered(&file);
        Link {
            file,
            unreadable,
            kept: Mutex::new(kept),
            keys: Keys::new(folder.join("link-keys")),
            asked: Mutex::new(None),
            meeting: Mutex::new(None),
            open: Mutex::new(HashMap::new()),
            next: AtomicU32::new(1),
        }
    }

    /// Whether the person holds the app's updates back. So does a file that can't be read, which
    /// may have said so.
    pub fn holds_updates(&self) -> bool {
        self.unreadable || self.kept.lock().unwrap().hold_updates
    }

    fn change(&self, change: impl FnOnce(&mut Kept)) -> Result<(), String> {
        if self.unreadable {
            return Err(format!(
                "{} can't be read, so nothing was changed. Move it away to start over.",
                self.file.display()
            ));
        }
        let mut kept = self.kept.lock().unwrap();
        let mut next = kept.clone();
        change(&mut next);
        let bytes = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
        replace(&self.file, &bytes)
            .map_err(|_| "What this app remembers could not be saved.".to_string())?;
        *kept = next;
        Ok(())
    }

    fn site(&self) -> Result<(String, String), String> {
        let site = self.kept.lock().unwrap().site.clone().ok_or("signed-out")?;
        let token = self.keys.get(&format!("site {site}")).ok_or("signed-out")?;
        Ok((site, token))
    }

    fn machine(&self, id: &str) -> Result<(Machine, Key, Key), String> {
        let machine = self
            .kept
            .lock()
            .unwrap()
            .machines
            .iter()
            .find(|one| one.id == id)
            .cloned()
            .ok_or("This app was not let in to that machine.")?;
        let theirs = key_from(&machine.key).ok_or("The machine's key is not readable.")?;
        let ours = self
            .keys
            .get(&format!("machine {id}"))
            .and_then(|text| key_from(&text))
            .ok_or("This app's key for the machine is gone. Connect the machine again.")?;
        Ok((machine, ours, theirs))
    }
}

/// What the file says, and whether it is there but says nothing that can be read.
fn remembered(file: &std::path::Path) -> (Kept, bool) {
    match std::fs::read(file) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(kept) => (kept, false),
            Err(_) => (Kept::default(), true),
        },
        Err(error) => (
            Kept::default(),
            error.kind() != std::io::ErrorKind::NotFound,
        ),
    }
}

/// The name a machine that just showed its key goes by here, or why it is not taken. An id names
/// one key for good: another key under it is another machine that would take its place.
fn place(kept: &Kept, id: &str, key: &str, name: &str) -> Result<String, String> {
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    if !id
        .strip_prefix("m_")
        .is_some_and(|rest| rest.len() == 16 && rest.chars().all(plain))
    {
        return Err("The machine said something this app does not know.".into());
    }
    match kept.machines.iter().find(|one| one.id == id) {
        Some(known) if known.key == key => return Ok(known.name.clone()),
        Some(known) => {
            return Err(format!(
                "This is not {}, though it says that it is. Nothing was connected, and {} is as it was.",
                known.name, known.name
            ))
        }
        None => {}
    }
    let name = match plain_name(name) {
        name if name.is_empty() => "a machine with no name".to_string(),
        name => name,
    };
    let taken = |name: &str| {
        kept.machines
            .iter()
            .any(|one| one.name.to_lowercase() == name.to_lowercase())
    };
    if !taken(&name) {
        return Ok(name);
    }
    // Two of one name are told apart from the first moment, on the screen with the words too.
    Ok((2..)
        .map(|number| format!("{name} (another, {number})"))
        .find(|name| !taken(name))
        .expect("a number is free"))
}

/// Puts a file in the place of another in one step: a crash leaves the old one or the new one,
/// never a part.
fn replace(file: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let new = file.with_extension("json.new");
    let mut out = std::fs::File::create(&new)?;
    out.write_all(bytes)?;
    out.sync_all()?;
    drop(out);
    std::fs::rename(&new, file)
}

/// The site's origin: https, or http on this computer.
fn site_of(address: &str) -> Result<String, String> {
    let origin = super::origin_of(address)?;
    let here = matches!(origin.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if origin.scheme() != "https" && !here {
        return Err("Use https:// for the site.".into());
    }
    Ok(origin.origin().ascii_serialization())
}

/// A name another computer gave, or this one: a short line of plain text.
fn plain_name(name: &str) -> String {
    let plain: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || " .,'()_-".contains(*c))
        .take(60)
        .collect();
    plain.trim().to_string()
}

fn own_name() -> String {
    let name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| {
            let out = std::process::Command::new("hostname").output().ok()?;
            String::from_utf8(out.stdout).ok()
        })
        .unwrap_or_default();
    let name = plain_name(name.trim().split('.').next().unwrap_or(""));
    if name.is_empty() {
        "this computer".into()
    } else {
        name
    }
}

#[derive(Serialize)]
pub struct Told {
    site: Option<String>,
    signed_in: bool,
    machines: Vec<Machine>,
    in_keystore: bool,
    holds_updates: bool,
}

#[tauri::command]
pub fn link_state(link: State<Link>) -> Told {
    let kept = link.kept.lock().unwrap().clone();
    Told {
        signed_in: link.site().is_ok(),
        site: kept.site,
        machines: kept.machines,
        in_keystore: link.keys.in_keystore(),
        holds_updates: link.holds_updates(),
    }
}

/// Holds the app's updates until the person says otherwise, one that is downloaded already too.
#[tauri::command]
pub fn link_hold_updates(app: AppHandle, link: State<Link>, hold: bool) -> Result<(), String> {
    link.change(|kept| kept.hold_updates = hold)?;
    if hold {
        super::drop_waiting(&app);
    }
    Ok(())
}

/// Opens the site in the person's browser, to let this app use the relay for their account. The
/// app makes the token and shows the site its hash, so nothing secret passes through a browser.
#[tauri::command]
pub fn link_sign_in(app: AppHandle, link: State<Link>, address: String) -> Result<String, String> {
    let site = site_of(&address)?;
    let token = base64url(&noise::new_key()?);
    let hash = code::token_hash(&token);
    *link.asked.lock().unwrap() = Some((site.clone(), token));
    let mut url = url::Url::parse(&format!("{site}/app")).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("request", &hash)
        .append_pair("name", &own_name());
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| format!("Open {url} in your browser."))?;
    // Both screens show it, so that nobody approves an app that is not the one in front of them.
    Ok(hash[..6].to_uppercase())
}

/// Whether the person has approved it. Asked again until they have.
#[tauri::command]
pub async fn link_signed_in(link: State<'_, Link>) -> Result<bool, String> {
    let Some((site, token)) = link.asked.lock().unwrap().clone() else {
        return Ok(link.site().is_ok());
    };
    let asking = Site {
        origin: &site,
        token: &token,
    };
    match asking.get::<serde_json::Value>("me").await {
        Ok(_) => {}
        Err(relay::Refused::SignedOut) => return Ok(false),
        Err(other) => return Err(other.into()),
    }
    link.keys.put(&format!("site {site}"), &token)?;
    link.change(|kept| kept.site = Some(site))?;
    *link.asked.lock().unwrap() = None;
    Ok(true)
}

#[tauri::command]
pub async fn link_sign_out(link: State<'_, Link>) -> Result<(), String> {
    if let Ok((site, token)) = link.site() {
        let _ = Site {
            origin: &site,
            token: &token,
        }
        .post("leave", &serde_json::json!({}))
        .await;
        link.keys.forget(&format!("site {site}"));
    }
    link.open.lock().unwrap().clear();
    Ok(())
}

/// What the page makes the six words from (packages/link/src/words.ts), base64url.
#[derive(Serialize)]
pub struct Words {
    name: String,
    machine_key: String,
    app_key: String,
    binding: String,
}

const GONE: &str = "The machine left. Run throne join there again.";
/// How long the two people may take to compare the words.
const ANSWER: Duration = Duration::from_secs(10 * 60);

/// Meets the machine that shows this code, and proves each to the other with it.
#[tauri::command]
pub async fn link_pair(
    app: AppHandle,
    link: State<'_, Link>,
    typed: String,
) -> Result<Words, String> {
    let code = code::read(&typed).ok_or("wrong-code")?;
    let (room, psk) = code::parts(&code);
    let (site, token) = link.site()?;
    let there = Site {
        origin: &site,
        token: &token,
    };
    let mut socket = match there.dial(&format!("pair?room={room}")).await {
        Ok(socket) => socket,
        // Nobody is in that room, or the site opens nothing just now and says why.
        Err(relay::Refused::Offline) => {
            return Err(there.why().await.unwrap_or("wrong-code".into()))
        }
        Err(other) => return Err(other.into()),
    };
    let secret = noise::new_key()?;
    let mut handshake = Handshake::pairing(&secret, &psk)?;
    relay::say(&mut socket, handshake.write(&[])?).await?;
    let reply = tokio::time::timeout(Duration::from_secs(20), relay::next(&mut socket))
        .await
        .ok()
        .flatten()
        .ok_or("wrong-code")?;
    #[derive(Deserialize)]
    struct Offer {
        machine: String,
        name: String,
        opening: String,
    }
    let offer: Offer = serde_json::from_slice(&handshake.read(&reply)?)
        .map_err(|_| "The machine said something this app does not know.")?;
    let machine_key = handshake.remote()?;
    // The code is the machine's own word on its key. A relay that had learned the code could
    // still not put another key in its place.
    let opening = from_base64url(&offer.opening).unwrap_or_default();
    if !code::commits(&code, &machine_key, &opening) {
        return Err("This is not the machine that showed the code. Nothing was connected.".into());
    }
    // Before anything is kept, and before the machine is told who this is.
    let name = place(
        &link.kept.lock().unwrap(),
        &offer.machine,
        &base64url(&machine_key),
        &offer.name,
    )?;
    let named = serde_json::json!({ "name": own_name() }).to_string();
    relay::say(&mut socket, handshake.write(named.as_bytes())?).await?;
    let (mut channel, binding) = handshake.finish()?;

    let (answer, mut answered) = oneshot::channel::<bool>();
    let (finish, done) = oneshot::channel();
    let machine = Machine {
        id: offer.machine,
        name,
        key: base64url(&machine_key),
    };
    let words = Words {
        name: machine.name.clone(),
        machine_key: machine.key.clone(),
        app_key: base64url(&noise::public_of(&secret)),
        binding: base64url(&binding),
    };
    tauri::async_runtime::spawn(async move {
        let run = async {
            #[derive(Deserialize)]
            struct Said {
                t: String,
                #[serde(rename = "tokenHash")]
                token_hash: Option<String>,
            }
            let said = async |socket: &mut relay::Socket, channel: &mut noise::Channel| {
                let sealed = relay::next(socket).await.ok_or(GONE)?;
                serde_json::from_slice::<Said>(&channel.open(&sealed)?)
                    .map_err(|_| GONE.to_string())
            };
            let yes = tokio::select! {
                yes = &mut answered => yes.unwrap_or(false),
                // The machine speaks first only to say no.
                _ = said(&mut socket, &mut channel) => return Err(GONE.to_string()),
            };
            let word = if yes {
                r#"{"t":"same"}"#
            } else {
                r#"{"t":"differ"}"#
            };
            relay::say(&mut socket, channel.seal(word.as_bytes())?).await?;
            if !yes {
                return Err("differ".into());
            }
            let agreed = said(&mut socket, &mut channel).await?;
            let token_hash = match (agreed.t.as_str(), agreed.token_hash) {
                ("agreed", Some(hash)) => hash,
                _ => return Err("The person at the machine said no.".into()),
            };
            Site {
                origin: &site,
                token: &token,
            }
            .post(
                "machines",
                &serde_json::json!({
                    "id": machine.id, "name": machine.name, "tokenHash": token_hash,
                }),
            )
            .await?;
            // Kept here before the machine is told to: it would let in a key nobody has.
            let link = app.state::<Link>();
            // Asked again: another pairing may have ended while the words were compared.
            place(
                &link.kept.lock().unwrap(),
                &machine.id,
                &machine.key,
                &machine.name,
            )?;
            let slot = format!("machine {}", machine.id);
            let before = link.keys.get(&slot);
            link.keys.put(&slot, &base64url(&secret))?;
            let last = async {
                relay::say(&mut socket, channel.seal(br#"{"t":"kept"}"#)?).await?;
                said(&mut socket, &mut channel).await
            }
            .await;
            if !last.is_ok_and(|last| last.t == "done") {
                match before {
                    Some(before) => link.keys.put(&slot, &before)?,
                    None => link.keys.forget(&slot),
                }
                return Err(GONE.into());
            }
            link.change(|kept| {
                kept.machines.retain(|one| one.id != machine.id);
                kept.machines.push(machine.clone());
            })?;
            Ok(machine.clone())
        };
        let ended = tokio::time::timeout(ANSWER, run)
            .await
            .unwrap_or_else(|_| Err(GONE.into()));
        let _ = finish.send(ended);
    });
    *link.meeting.lock().unwrap() = Some(Meeting {
        answer: Some(answer),
        done: Some(done),
    });
    Ok(words)
}

/// The person's word on the six words.
#[tauri::command]
pub fn link_pair_answer(link: State<Link>, same: bool) {
    let answer = link
        .meeting
        .lock()
        .unwrap()
        .as_mut()
        .and_then(|meeting| meeting.answer.take());
    if let Some(answer) = answer {
        let _ = answer.send(same);
    }
}

/// How the pairing ended, once it has: with the machine, or with why not.
#[tauri::command]
pub async fn link_pair_end(link: State<'_, Link>) -> Result<Machine, String> {
    let done = link
        .meeting
        .lock()
        .unwrap()
        .as_mut()
        .and_then(|meeting| meeting.done.take())
        .ok_or("No machine is being connected.")?;
    done.await.unwrap_or_else(|_| Err(GONE.into()))
}

/// Which machines are connected now, by the site's word.
#[tauri::command]
pub async fn link_seen(link: State<'_, Link>) -> Result<Vec<Seen>, String> {
    let (site, token) = link.site()?;
    let asking = Site {
        origin: &site,
        token: &token,
    };
    Ok(asking.get("machines").await?)
}

/// Takes a machine off this app's list. The machine still knows this app's key, which is gone.
#[tauri::command]
pub fn link_forget(link: State<Link>, id: String) -> Result<(), String> {
    link.keys.forget(&format!("machine {id}"));
    link.change(|kept| kept.machines.retain(|one| one.id != id))
}

/// Opens a session with a machine: what comes on it goes to the page as bytes, and its end as
/// JSON. Answers the number the page sends with.
#[tauri::command]
pub async fn link_open(
    app: AppHandle,
    link: State<'_, Link>,
    id: String,
    heard: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    let (machine, ours, theirs) = link.machine(&id)?;
    let (site, token) = link.site()?;
    let mut socket = Site {
        origin: &site,
        token: &token,
    }
    .dial(&format!("connect?machine={id}"))
    .await?;
    let mut handshake = Handshake::session(&ours, &theirs, &machine.id)?;
    relay::say(&mut socket, handshake.write(&[])?).await?;
    let reply = tokio::time::timeout(Duration::from_secs(20), relay::next(&mut socket))
        .await
        .ok()
        .flatten()
        .ok_or("offline")?;
    handshake.read(&reply)?;
    relay::say(&mut socket, handshake.write(&[])?).await?;
    let (mut channel, _) = handshake.finish()?;

    let number = link.next.fetch_add(1, Ordering::Relaxed);
    let (say, mut said) = mpsc::unbounded_channel::<Vec<u8>>();
    link.open.lock().unwrap().insert(number, say);
    tauri::async_runtime::spawn(async move {
        let (mut out, mut coming) = socket.split();
        let mut beat = tokio::time::interval(relay::PING);
        let mut last = tokio::time::Instant::now();
        loop {
            tokio::select! {
                plain = said.recv() => {
                    // The page let it go.
                    let Some(plain) = plain else { break };
                    let Ok(sealed) = channel.seal(&plain) else { break };
                    if out.send(Message::Binary(sealed.into())).await.is_err() { break }
                }
                message = coming.next() => {
                    last = tokio::time::Instant::now();
                    match message {
                        Some(Ok(Message::Binary(sealed))) => {
                            // Changed, left out, repeated or out of order: it is over.
                            let Ok(plain) = channel.open(&sealed) else { break };
                            if heard.send(InvokeResponseBody::Raw(plain)).is_err() { break }
                        }
                        None | Some(Err(_) | Ok(Message::Close(_))) => break,
                        Some(Ok(_)) => {}
                    }
                }
                _ = beat.tick() => {
                    if last.elapsed() > relay::DEAD { break }
                    if out.send(Message::Text("ping".into())).await.is_err() { break }
                }
            }
        }
        let _ = out.close().await;
        app.state::<Link>().open.lock().unwrap().remove(&number);
        let _ = heard.send(InvokeResponseBody::Json(r#"{"over":true}"#.into()));
    });
    Ok(number)
}

/// What the page says on a session: messages, each behind its length in four bytes. The page
/// has one of these under way at a time, so they stay in order.
#[tauri::command]
pub fn link_send(link: State<Link>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("bytes only".into());
    };
    let number = request
        .headers()
        .get("link")
        .and_then(|value| value.to_str().ok()?.parse::<u32>().ok())
        .ok_or("no session")?;
    let open = link.open.lock().unwrap();
    let say = open.get(&number).ok_or("over")?;
    let mut rest = bytes.as_slice();
    while !rest.is_empty() {
        let (length, after) = rest.split_first_chunk::<4>().ok_or("cut short")?;
        let length = u32::from_be_bytes(*length) as usize;
        if length > noise::PLAIN || length > after.len() {
            return Err("too long".into());
        }
        let (plain, after) = after.split_at(length);
        say.send(plain.to_vec()).map_err(|_| "over")?;
        rest = after;
    }
    Ok(())
}

#[tauri::command]
pub fn link_shut(link: State<Link>, number: u32) {
    link.open.lock().unwrap().remove(&number);
}

/// The window for machines behind a site: the app's own page, which goes nowhere else.
pub fn window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        window.show()?;
        return window.set_focus();
    }
    let opener = app.clone();
    tauri::WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("linked/index.html".into()))
        .title("Throne")
        .inner_size(1280.0, 820.0)
        .min_inner_size(420.0, 480.0)
        .on_navigation(is_bundled)
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "http" | "https" | "mailto") {
                let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

/// The one document this window shows, at the app's own address on this system: no other page of
/// the app's, and nothing a machine, an agent or a site could name.
fn is_bundled(url: &url::Url) -> bool {
    is_entry(url, cfg!(any(windows, target_os = "android")))
}

fn is_entry(url: &url::Url, over_http: bool) -> bool {
    let (scheme, host) = if over_http {
        ("http", "tauri.localhost")
    } else {
        ("tauri", "localhost")
    };
    url.scheme() == scheme
        && url.host_str() == Some(host)
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/linked/index.html"
}

#[tauri::command]
pub fn open_linked(app: AppHandle) -> Result<(), String> {
    window(&app).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_goes_nowhere_but_its_own_page() {
        let entry = |url: &str, http: bool| is_entry(&url::Url::parse(url).unwrap(), http);
        assert!(entry("tauri://localhost/linked/index.html#/now", false));
        assert!(entry("http://tauri.localhost/linked/index.html#/now", true));
        // Each system has one address for the app's own pages; the other's is somebody else's.
        assert!(!entry("tauri://localhost/linked/index.html", true));
        assert!(!entry("http://tauri.localhost/linked/index.html", false));
        for other in [
            "tauri://localhost/index.html",
            "tauri://localhost/linked/",
            "tauri://localhost/linked/assets/other.html",
            "tauri://localhost/linked/../index.html",
            "tauri://localhost:8080/linked/index.html",
            "tauri://me@localhost/linked/index.html",
            "tauri://elsewhere/linked/index.html",
            "http://tauri.localhost:8080/linked/index.html",
            "https://tauri.localhost/linked/index.html",
            "http://tauri.localhost/index.html?pick",
            "http://localhost:5173/linked/index.html",
            "https://throne.example.com/linked/index.html",
            "https://tauri.localhost.example.com/linked/index.html",
            "file:///linked/index.html",
            "data:text/html,hi",
        ] {
            assert!(!entry(other, false) && !entry(other, true), "{other}");
        }
    }

    fn machine(id: &str, name: &str, key: &str) -> Machine {
        Machine {
            id: id.into(),
            name: name.into(),
            key: key.into(),
        }
    }

    #[test]
    fn a_machine_takes_no_other_machines_place() {
        let (ours, new) = ("m_AAAAAAAAAAAAAAAA", "m_BBBBBBBBBBBBBBBB");
        let mut kept = Kept {
            site: None,
            hold_updates: false,
            machines: vec![machine(ours, "home", "key-1")],
        };
        // Another key under a kept id, whatever it calls itself.
        assert!(place(&kept, ours, "key-2", "home")
            .unwrap_err()
            .contains("This is not home"));
        // The same machine again is itself, by the name it has here.
        assert_eq!(place(&kept, ours, "key-1", "bank").unwrap(), "home");
        assert_eq!(place(&kept, new, "key-2", "cabin").unwrap(), "cabin");
        // One that borrows a name is told apart from it.
        assert_eq!(
            place(&kept, new, "key-2", "HOME").unwrap(),
            "HOME (another, 2)"
        );
        kept.machines
            .push(machine("m_CCCCCCCCCCCCCCCC", "Home (another, 2)", "key-3"));
        assert_eq!(
            place(&kept, new, "key-2", "home").unwrap(),
            "home (another, 3)"
        );
        for bad in [
            "",
            "m_",
            "m_short",
            "x_AAAAAAAAAAAAAAAA",
            "m_AAAAAAAA&room=AAA",
            "m_AAAAAAAAAAAAAAAAA",
        ] {
            assert!(place(&kept, bad, "key", "x").is_err(), "{bad}");
        }
    }

    #[test]
    fn updates_are_held_when_the_person_says_or_what_they_said_cannot_be_read() {
        let folder = std::env::temp_dir().join(format!("throne-holds-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("link.json");
        let holds = || Link::load(folder.clone()).holds_updates();
        assert!(!holds());
        // One that opens a machine is updated as any other, and so is one from before this was kept.
        std::fs::write(
            &file,
            r#"{"site":null,"machines":[{"id":"a","name":"b","key":"c"}]}"#,
        )
        .unwrap();
        assert!(!holds());
        for hold in [true, false, true] {
            Link::load(folder.clone())
                .change(|kept| kept.hold_updates = hold)
                .unwrap();
            assert_eq!(holds(), hold);
        }
        for text in ["{", ""] {
            std::fs::write(&file, text).unwrap();
            assert!(holds(), "{text}");
        }
        let link = Link::load(folder.clone());
        assert!(link.change(|kept| kept.machines.clear()).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"");
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_site_is_https_or_on_this_computer() {
        assert_eq!(
            site_of("throne.example.com/x").unwrap(),
            "https://throne.example.com"
        );
        assert_eq!(
            site_of("http://localhost:5173").unwrap(),
            "http://localhost:5173"
        );
        assert!(site_of("http://100.64.0.10:5173").is_err());
        assert!(site_of("http://throne.example.com").is_err());
    }

    #[test]
    fn a_name_is_a_line_of_text() {
        assert_eq!(plain_name("home\u{1b}[31m\n<b>"), "home31mb");
        assert_eq!(plain_name(&"x".repeat(99)).len(), 60);
    }

    #[test]
    fn what_is_remembered_is_replaced_whole() {
        let folder = std::env::temp_dir().join(format!("throne-link-{}", std::process::id()));
        let file = folder.join("link.json");
        replace(&file, b"before").unwrap();
        // Another name for the file that was there: writing in place would change it too.
        let kept = folder.join("kept");
        std::fs::hard_link(&file, &kept).unwrap();
        replace(&file, b"after").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"after");
        assert_eq!(std::fs::read(&kept).unwrap(), b"before");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 2);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn the_page_may_ask_for_what_it_uses_and_no_more() {
        let file: serde_json::Value =
            serde_json::from_str(include_str!("../../capabilities/linked.json")).unwrap();
        assert_eq!(file["windows"], serde_json::json!(["linked"]));
        assert!(file.get("remote").is_none());
        for one in file["permissions"].as_array().unwrap() {
            let name = one.as_str().unwrap();
            assert!(
                !name.ends_with(":default"),
                "{name} is a bundle of permissions"
            );
        }
    }

    /// Both ends here are snow; the journeys have the app meet the machine's own implementation.
    #[test]
    fn a_session_opens_only_with_the_pinned_machine() {
        let (app, machine, other) = (
            noise::new_key().unwrap(),
            noise::new_key().unwrap(),
            noise::new_key().unwrap(),
        );
        let responder = |secret: &Key| {
            snow::Builder::new("Noise_XK_25519_ChaChaPoly_BLAKE2s".parse().unwrap())
                .local_private_key(secret)
                .unwrap()
                .prologue(&code::fields(&[b"throne session v1", b"m_1"]))
                .unwrap()
                .build_responder()
                .unwrap()
        };
        let mut out = vec![0; 65_535];
        let hello = || {
            Handshake::session(&app, &noise::public_of(&machine), "m_1")
                .unwrap()
                .write(&[])
                .unwrap()
        };
        assert!(responder(&machine).read_message(&hello(), &mut out).is_ok());
        assert!(responder(&other).read_message(&hello(), &mut out).is_err());
    }
}
