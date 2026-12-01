use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

pub fn generate_key() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let mut bytes: Vec<u8> = Vec::with_capacity(32);
    while bytes.len() < 32 {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(COUNTER.fetch_add(1, Ordering::Relaxed));
        hasher.write_u128(nanos);
        hasher.write_u32(std::process::id());
        bytes.extend_from_slice(&hasher.finish().to_le_bytes());
    }
    bytes.truncate(32);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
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
