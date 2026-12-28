//! What only this app may know: its key for each machine, and its token at the relay. They are in
//! the system's keystore (the Keychain, Windows' Credential Manager, the Secret Service). Linux
//! without one gets files of the person's own, and the page says so.

use std::path::PathBuf;

const SERVICE: &str = "throne-link";

pub struct Keys {
    folder: PathBuf,
}

impl Keys {
    pub fn new(folder: PathBuf) -> Self {
        Keys { folder }
    }

    fn entry(name: &str) -> keyring::Result<keyring::Entry> {
        keyring::Entry::new(SERVICE, name)
    }

    fn file(&self, name: &str) -> PathBuf {
        let plain: String = name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        self.folder.join(plain)
    }

    /// Whether the system keeps them. Only Linux may go without.
    pub fn in_keystore(&self) -> bool {
        !cfg!(target_os = "linux")
            || Self::entry("check").is_ok_and(|entry| {
                matches!(entry.get_password(), Ok(_) | Err(keyring::Error::NoEntry))
            })
    }

    pub fn put(&self, name: &str, value: &str) -> Result<(), String> {
        if self.in_keystore() {
            return Self::entry(name)
                .and_then(|entry| entry.set_password(value))
                .map_err(|_| "This computer's keystore refused to keep the key.".into());
        }
        self.put_file(name, value)
            .map_err(|_| "The key could not be kept.".into())
    }

    #[cfg(target_os = "linux")]
    fn put_file(&self, name: &str, value: &str) -> std::io::Result<()> {
        use std::io::Write;
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.folder)?;
        let file = self.file(name);
        let _ = std::fs::remove_file(&file);
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(file)?
            .write_all(value.as_bytes())
    }

    #[cfg(not(target_os = "linux"))]
    fn put_file(&self, _name: &str, _value: &str) -> std::io::Result<()> {
        Err(std::io::ErrorKind::Unsupported.into())
    }

    pub fn get(&self, name: &str) -> Option<String> {
        Self::entry(name)
            .and_then(|entry| entry.get_password())
            .ok()
            .or_else(|| {
                cfg!(target_os = "linux")
                    .then(|| std::fs::read_to_string(self.file(name)).ok())
                    .flatten()
            })
    }

    pub fn forget(&self, name: &str) {
        let _ = Self::entry(name).and_then(|entry| entry.delete_credential());
        let _ = std::fs::remove_file(self.file(name));
    }
}
