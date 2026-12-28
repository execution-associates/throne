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

impl Handshake {
    pub fn pairing(secret: &Key, psk: &Key) -> Result<Self, String> {
        let prologue = code::fields(&[b"throne pairing v1"]);
        Builder::new(PAIRING.parse().map_err(failed)?)
            .local_private_key(secret)
            .and_then(|b| b.psk(0, psk))
            .and_then(|b| b.prologue(&prologue))
            .and_then(|b| b.build_initiator())
            .map(Handshake)
            .map_err(failed)
    }

    /// To the machine whose key was pinned at pairing, and to no other.
    pub fn session(secret: &Key, machine_key: &Key, machine: &str) -> Result<Self, String> {
        let prologue = code::fields(&[b"throne session v1", machine.as_bytes()]);
        Builder::new(SESSION.parse().map_err(failed)?)
            .local_private_key(secret)
            .and_then(|b| b.remote_public_key(machine_key))
            .and_then(|b| b.prologue(&prologue))
            .and_then(|b| b.build_initiator())
            .map(Handshake)
            .map_err(failed)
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
