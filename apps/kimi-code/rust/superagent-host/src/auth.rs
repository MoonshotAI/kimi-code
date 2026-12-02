use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

pub fn generate_key() -> String {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).expect("OS CSPRNG unavailable");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn constant_time_eq(left: &str, right: &str) -> bool {
    let left_bytes = left.as_bytes();
    let right_bytes = right.as_bytes();
    let max_len = left_bytes.len().max(right_bytes.len());
    let mut diff = left_bytes.len() ^ right_bytes.len();
    for index in 0..max_len {
        let a = left_bytes.get(index).copied().unwrap_or(0);
        let b = right_bytes.get(index).copied().unwrap_or(0);
        diff |= usize::from(a ^ b);
    }
    diff == 0
}

pub fn write_key_file(path: &str, key: &str) -> io::Result<()> {
    if let Some(parent) = Path::new(path).parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let _ = fs::remove_file(path);
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(key.as_bytes())?;
    file.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_a_distinct_hex_key() {
        let key = generate_key();
        assert_eq!(key.len(), 64);
        assert!(key.chars().all(|value| value.is_ascii_hexdigit()));
        assert_ne!(key, generate_key());
    }

    #[test]
    fn compares_keys_in_constant_time() {
        assert!(constant_time_eq("secret-1", "secret-1"));
        assert!(!constant_time_eq("secret-1", "secret-2"));
        assert!(!constant_time_eq("secret-1", "secret-10"));
        assert!(!constant_time_eq("", "a"));
    }

    #[test]
    fn writes_the_key_file() {
        let dir = std::env::temp_dir().join(format!("kimi-superagent-key-{}", std::process::id()));
        let path = dir.join("host.key");
        let target = path.to_string_lossy().into_owned();
        write_key_file(&target, "abc").expect("writes");
        assert_eq!(fs::read_to_string(&path).expect("reads"), "abc");
        write_key_file(&target, "def").expect("overwrites");
        assert_eq!(fs::read_to_string(&path).expect("reads"), "def");
        let _ = fs::remove_dir_all(&dir);
    }
}
