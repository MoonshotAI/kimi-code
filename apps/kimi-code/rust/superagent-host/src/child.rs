use std::collections::HashMap;
use std::io;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

use crate::transport::{read_bounded_line, trim_frame, LineRead};

const MAX_CHILD_FRAME_BYTES: usize = 4 * 1024 * 1024;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

pub struct ChildHost {
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    next_id: AtomicU64,
    pending: Pending,
}

impl ChildHost {
    pub fn spawn(command: &str, args: &[String], cwd: &str) -> io::Result<Self> {
        let mut cmd = Command::new(command);
        cmd.args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn()?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "the child has no stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "the child has no stdout"))?;
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let reader_pending = pending.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut line: Vec<u8> = Vec::new();
            loop {
                match read_bounded_line(&mut reader, MAX_CHILD_FRAME_BYTES, &mut line).await {
                    Ok(LineRead::Line) => {}
                    Ok(LineRead::Eof) | Ok(LineRead::TooLong) | Err(_) => break,
                }
                let trimmed = trim_frame(&line);
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(frame) = serde_json::from_slice::<Value>(trimmed) else {
                    continue;
                };
                let Some(id) = frame.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                let sender = reader_pending.lock().await.remove(&id);
                if let Some(sender) = sender {
                    let _ = sender.send(frame);
                }
            }
            reader_pending.lock().await.clear();
        });
        Ok(Self {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            next_id: AtomicU64::new(1),
            pending,
        })
    }

    pub async fn pid(&self) -> Option<u32> {
        self.child.lock().await.id()
    }

    pub async fn has_exited(&self) -> bool {
        match self.child.lock().await.try_wait() {
            Ok(Some(_)) | Err(_) => true,
            Ok(None) => false,
        }
    }

    pub async fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().await.insert(id, sender);
        let line = serde_json::to_string(&json!({ "id": id, "method": method, "params": params }))
            .map_err(|error| error.to_string())?;
        {
            let mut stdin = self.stdin.lock().await;
            stdin
                .write_all(format!("{line}\n").as_bytes())
                .await
                .map_err(|error| error.to_string())?;
            stdin.flush().await.map_err(|error| error.to_string())?;
        }
        let frame = match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(frame)) => frame,
            Ok(Err(_)) => return Err("the engine host closed the connection".to_string()),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                return Err("the engine host did not answer in time".to_string());
            }
        };
        if frame.get("ok").and_then(Value::as_bool) == Some(true) {
            return Ok(frame.get("data").cloned().unwrap_or(Value::Null));
        }
        let message = frame
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("the engine host reported an error");
        Err(message.to_string())
    }

    pub async fn shutdown(&self) {
        let _ = self
            .request("host.shutdown", json!({}), Duration::from_millis(1_500))
            .await;
        let mut child = self.child.lock().await;
        let _ = tokio::time::timeout(Duration::from_millis(2_000), child.wait()).await;
        let _ = child.start_kill();
    }
}
