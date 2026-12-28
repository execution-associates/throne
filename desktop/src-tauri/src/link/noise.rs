//! The app's half of the encrypted channel, by `snow`. The machine's half is another
//! implementation (packages/link/src/noise.ts), so what one gets wrong the other refuses.

use snow::{Builder, HandshakeState, TransportState};

use super::code;

const PAIRING: &str = "Noise_XXpsk0_25519_ChaChaPoly_BLAKE2s";
const SESSION: &str = "Noise_XK_25519_ChaChaPoly_BLAKE2s";
/// Most of one Noise message, and of what is sealed in one.
pub const PAYLOAD: usize = 65_535;
pub const PLAIN: usize = PAYLOAD - 16;

pub type Key = [u8; 32];

fn failed<E>(_: E) -> String {
    "The machine did not answer as itself.".into()
}

/// A new secret key, for one machine.
pub fn new_key() -> Result<Key, String> {
    let pair = Builder::new(SESSION.parse().map_err(failed)?)
        .generate_keypair()
        .map_err(failed)?;
    pair.private.try_into().map_err(failed)
}

pub struct Handshake(HandshakeState);

/// How a handshake begins, whichever it is.
struct Start<'a> {
    pattern: &'a str,
    prologue: Vec<u8>,
    secret: &'a Key,
    /// The code's key, when pairing.
    psk: Option<&'a Key>,
    /// The machine's key, once it is pinned.
    remote: Option<&'a Key>,
}

impl<'a> Start<'a> {
    fn pairing(secret: &'a Key, psk: &'a Key) -> Self {
        Start {
            pattern: PAIRING,
            prologue: code::fields(&[b"throne pairing v1"]),
            secret,
            psk: Some(psk),
            remote: None,
        }
    }

    fn session(secret: &'a Key, machine_key: &'a Key, machine: &str) -> Self {
        Start {
            pattern: SESSION,
            prologue: code::fields(&[b"throne session v1", machine.as_bytes()]),
            secret,
            psk: None,
            remote: Some(machine_key),
        }
    }

    fn builder(&self) -> Result<Builder<'_>, String> {
        let mut builder = Builder::new(self.pattern.parse().map_err(failed)?)
            .local_private_key(self.secret)
            .and_then(|b| b.prologue(&self.prologue))
            .map_err(failed)?;
        if let Some(psk) = self.psk {
            builder = builder.psk(0, psk).map_err(failed)?;
        }
        if let Some(remote) = self.remote {
            builder = builder.remote_public_key(remote).map_err(failed)?;
        }
        Ok(builder)
    }
}

impl Handshake {
    pub fn pairing(secret: &Key, psk: &Key) -> Result<Self, String> {
        let start = Start::pairing(secret, psk);
        let state = start.builder()?.build_initiator().map_err(failed)?;
        Ok(Handshake(state))
    }

    /// To the machine whose key was pinned at pairing, and to no other.
    pub fn session(secret: &Key, machine_key: &Key, machine: &str) -> Result<Self, String> {
        let start = Start::session(secret, machine_key, machine);
        let state = start.builder()?.build_initiator().map_err(failed)?;
        Ok(Handshake(state))
    }

    pub fn write(&mut self, message: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = vec![0; PAYLOAD];
        let length = self.0.write_message(message, &mut out).map_err(failed)?;
        out.truncate(length);
        Ok(out)
    }

    pub fn read(&mut self, message: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = vec![0; PAYLOAD];
        let length = self.0.read_message(message, &mut out).map_err(failed)?;
        out.truncate(length);
        Ok(out)
    }

    /// The machine's key, once it has shown it.
    pub fn remote(&self) -> Result<Key, String> {
        self.0
            .get_remote_static()
            .and_then(|key| key.try_into().ok())
            .ok_or_else(|| failed(()))
    }

    /// The channel, and its name: what the six words are made from.
    pub fn finish(self) -> Result<(Channel, Vec<u8>), String> {
        let binding = self.0.get_handshake_hash().to_vec();
        Ok((
            Channel(self.0.into_transport_mode().map_err(failed)?),
            binding,
        ))
    }
}

pub struct Channel(TransportState);

impl Channel {
    pub fn seal(&mut self, plain: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = vec![0; plain.len() + 16];
        let length = self.0.write_message(plain, &mut out).map_err(failed)?;
        out.truncate(length);
        Ok(out)
    }

    pub fn open(&mut self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = vec![0; sealed.len()];
        let length = self.0.read_message(sealed, &mut out).map_err(failed)?;
        out.truncate(length);
        Ok(out)
    }
}

/// The public key of a secret one.
pub fn public_of(secret: &Key) -> Key {
    x25519_dalek::PublicKey::from(&x25519_dalek::StaticSecret::from(*secret)).to_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(hex: &str) -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
            .collect()
    }

    /// The two handshakes as they are used, whole, against the bytes the machine's own
    /// implementation is held to too (packages/link/test/noise.test.ts).
    #[test]
    fn both_production_handshakes_are_the_machines_to_the_byte() {
        let file: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../packages/link/test/production.json"
        ))
        .unwrap();
        let vectors = file["vectors"].as_array().unwrap();
        assert_eq!(vectors.len(), 2);
        for vector in vectors {
            let text = |name: &str| vector[name].as_str().unwrap().to_string();
            let key = |name: &str| -> Key { bytes(&text(name)).try_into().unwrap() };
            let (app, machine, machine_public) = (key("app"), key("machine"), key("machinePublic"));
            assert_eq!(public_of(&app), key("appPublic"));
            let pairing = text("protocol") == PAIRING;
            let psk = if pairing { key("psk") } else { [0; 32] };
            let start = if pairing {
                Start::pairing(&app, &psk)
            } else {
                Start::session(&app, &machine_public, "m_AAAAAAAAAAAAAAAA")
            };
            assert_eq!(start.pattern, text("protocol"));
            assert_eq!(start.prologue, bytes(&text("prologue")));
            let (app_once, machine_once) = (key("appEphemeral"), key("machineEphemeral"));
            let mut ours = Handshake(
                start
                    .builder()
                    .unwrap()
                    .fixed_ephemeral_key_for_testing_only(&app_once)
                    .build_initiator()
                    .unwrap(),
            );
            let there = Start {
                secret: &machine,
                remote: None,
                ..start
            };
            let mut theirs = Handshake(
                there
                    .builder()
                    .unwrap()
                    .fixed_ephemeral_key_for_testing_only(&machine_once)
                    .build_responder()
                    .unwrap(),
            );
            let messages = vector["messages"].as_array().unwrap();
            let (handshake, transport) = messages.split_at(3);
            for message in handshake {
                let (payload, sent) = (
                    bytes(message["payload"].as_str().unwrap()),
                    bytes(message["sent"].as_str().unwrap()),
                );
                let (from, to) = if message["from"] == "app" {
                    (&mut ours, &mut theirs)
                } else {
                    (&mut theirs, &mut ours)
                };
                assert_eq!(from.write(&payload).unwrap(), sent);
                assert_eq!(to.read(&sent).unwrap(), payload);
            }
            assert_eq!(ours.remote().unwrap(), machine_public);
            let (mut ours, binding) = ours.finish().unwrap();
            let (mut theirs, other) = theirs.finish().unwrap();
            assert_eq!(binding, bytes(&text("binding")));
            assert_eq!(other, binding);
            assert_eq!(transport.len(), 5);
            for message in transport {
                let (payload, sent) = (
                    bytes(message["payload"].as_str().unwrap()),
                    bytes(message["sent"].as_str().unwrap()),
                );
                let (from, to) = if message["from"] == "app" {
                    (&mut ours, &mut theirs)
                } else {
                    (&mut theirs, &mut ours)
                };
                assert_eq!(from.seal(&payload).unwrap(), sent);
                assert_eq!(to.open(&sent).unwrap(), payload);
            }
        }
    }
}
