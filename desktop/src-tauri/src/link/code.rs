//! The machine's one-use code, read as packages/link/src/code.ts writes it: 128 bits in 26
//! characters of Crockford's Base32, which commit to the machine's key.

use hkdf::Hkdf;
use sha2::{Digest, Sha256};

use super::noise::Key;

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LENGTH: usize = 26;

/// Fields, each behind its length: no two lists of them are the same bytes.
pub fn fields(parts: &[&[u8]]) -> Vec<u8> {
    let mut all = Vec::new();
    for part in parts {
        all.extend_from_slice(&(part.len() as u32).to_be_bytes());
        all.extend_from_slice(part);
    }
    all
}

/// What the person typed, as a code. I and L are read as 1, and O as 0.
pub fn read(typed: &str) -> Option<String> {
    let code: String = typed
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_uppercase() {
            'I' | 'L' => '1',
            'O' => '0',
            other => other,
        })
        .collect();
    let values: Option<Vec<usize>> = code
        .bytes()
        .map(|c| ALPHABET.iter().position(|one| *one == c))
        .collect();
    let values = values?;
    // The last character has two bits to spare, which are zero.
    (values.len() == LENGTH && values[LENGTH - 1].is_multiple_of(4)).then_some(code)
}

fn write(bytes: &[u8]) -> String {
    let mut value = u128::from_be_bytes(bytes[..16].try_into().expect("16 bytes"));
    let mut code = vec![0u8; LENGTH];
    code[LENGTH - 1] = ALPHABET[((value & 7) << 2) as usize];
    value >>= 3;
    for at in (0..LENGTH - 1).rev() {
        code[at] = ALPHABET[(value & 31) as usize];
        value >>= 5;
    }
    String::from_utf8(code).expect("ascii")
}

/// Whether the code is this machine key's word.
pub fn commits(code: &str, machine_key: &Key, opening: &[u8]) -> bool {
    opening.len() == 32
        && write(&Sha256::digest(fields(&[
            b"throne pairing code v1",
            machine_key,
            opening,
        ]))) == code
}

fn derive(secret: &[u8], label: &str) -> Key {
    let mut out = [0; 32];
    Hkdf::<Sha256>::new(None, secret)
        .expand(label.as_bytes(), &mut out)
        .expect("32 bytes");
    out
}

/// Where the two meet at the relay, and the key only they have.
pub fn parts(code: &str) -> (String, Key) {
    let room = derive(code.as_bytes(), "throne pairing room v1");
    (
        super::base64url(&room[..16]),
        derive(code.as_bytes(), "throne pairing key v1"),
    )
}

/// A token as the site keeps it.
pub fn token_hash(token: &str) -> String {
    super::base64url(&Sha256::digest(token.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_is_read_as_the_machine_writes_it() {
        assert_eq!(write(&[0; 16]), "0".repeat(26));
        assert_eq!(write(&[255; 16]), format!("{}W", "Z".repeat(25)));
        let code = write(&[0x5a; 16]);
        assert_eq!(read(&code.to_lowercase()).as_deref(), Some(code.as_str()));
        let twenty = "0".repeat(20);
        assert_eq!(
            read(&format!("{twenty}-OILo I0")),
            Some(format!("{twenty}011010"))
        );
        assert_eq!(read(&code[1..]), None);
        assert_eq!(read(&format!("{}1", "0".repeat(25))), None);
        assert_eq!(read(&format!("{}U", "0".repeat(25))), None);
    }

    /// Made by packages/link: both ends must agree to the letter.
    #[test]
    fn the_two_ends_derive_the_same() {
        let key: Key = core::array::from_fn(|at| at as u8);
        let opening = [7; 32];
        let code = write(&Sha256::digest(fields(&[
            b"throne pairing code v1",
            &key,
            &opening,
        ])));
        assert_eq!(code, include_str!("fixture.txt").lines().next().unwrap());
        assert!(commits(&code, &key, &opening));
        assert!(!commits(&code, &[9; 32], &opening));
        assert!(!commits(&code, &key, &[8; 32]));
        let (room, psk) = parts(&code);
        let mut rest = include_str!("fixture.txt").lines().skip(1);
        assert_eq!(room, rest.next().unwrap());
        assert_eq!(super::super::base64url(&psk), rest.next().unwrap());
    }
}
