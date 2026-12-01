use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncWrite};

pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}

impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

pub enum LineRead {
    Line,
    Eof,
    TooLong,
}

pub async fn read_bounded_line<R>(
    reader: &mut R,
    limit: usize,
    out: &mut Vec<u8>,
) -> std::io::Result<LineRead>
where
    R: AsyncBufRead + Unpin,
{
    out.clear();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return Ok(LineRead::Eof);
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let take = newline.map_or(available.len(), |index| index + 1);
        if out.len() + take > limit {
            return Ok(LineRead::TooLong);
        }
        out.extend_from_slice(&available[..take]);
        let complete = newline.is_some();
        reader.consume(take);
        if complete {
            return Ok(LineRead::Line);
        }
    }
}

pub fn trim_frame(bytes: &[u8]) -> &[u8] {
    let mut start = 0;
    let mut end = bytes.len();
    while start < end && bytes[start].is_ascii_whitespace() {
        start += 1;
    }
    while end > start && bytes[end - 1].is_ascii_whitespace() {
        end -= 1;
    }
    &bytes[start..end]
}

#[cfg(unix)]
pub mod imp {
    use super::Stream;
    use std::io;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use tokio::net::{UnixListener, UnixStream};

    pub struct Listener {
        inner: UnixListener,
        path: String,
    }

    pub async fn bind(endpoint: &str) -> io::Result<Listener> {
        if Path::new(endpoint).exists() {
            if UnixStream::connect(endpoint).await.is_ok() {
                return Err(io::Error::new(
                    io::ErrorKind::AddrInUse,
                    "another host already serves this endpoint",
                ));
            }
            let _ = std::fs::remove_file(endpoint);
        }
        let inner = UnixListener::bind(endpoint)?;
        std::fs::set_permissions(endpoint, std::fs::Permissions::from_mode(0o600))?;
        Ok(Listener {
            inner,
            path: endpoint.to_string(),
        })
    }

    impl Listener {
        pub async fn accept(&mut self) -> io::Result<Box<dyn Stream>> {
            let (stream, _) = self.inner.accept().await?;
            Ok(Box::new(stream))
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

#[cfg(windows)]
pub mod imp {
    use super::Stream;
    use std::io;
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

    pub struct Listener {
        path: String,
        pending: Option<NamedPipeServer>,
    }

    pub async fn bind(endpoint: &str) -> io::Result<Listener> {
        let first = ServerOptions::new()
            .first_pipe_instance(true)
            .create(endpoint)?;
        Ok(Listener {
            path: endpoint.to_string(),
            pending: Some(first),
        })
    }

    impl Listener {
        pub async fn accept(&mut self) -> io::Result<Box<dyn Stream>> {
            if self.pending.is_none() {
                self.pending = ServerOptions::new()
                    .first_pipe_instance(false)
                    .create(&self.path)
                    .ok();
            }
            let server = match self.pending.take() {
                Some(server) => server,
                None => {
                    return Err(io::Error::new(
                        io::ErrorKind::Other,
                        "the listener is closed",
                    ))
                }
            };
            server.connect().await?;
            self.pending = ServerOptions::new()
                .first_pipe_instance(false)
                .create(&self.path)
                .ok();
            Ok(Box::new(server))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::BufReader;

    #[tokio::test]
    async fn reads_a_line_within_the_limit() {
        let mut reader = BufReader::new(&b"one\ntwo\n"[..]);
        let mut out = Vec::new();
        let first = read_bounded_line(&mut reader, 8, &mut out).await.expect("reads");
        assert!(matches!(first, LineRead::Line));
        assert_eq!(out, b"one\n");
        let second = read_bounded_line(&mut reader, 8, &mut out).await.expect("reads");
        assert!(matches!(second, LineRead::Line));
        assert_eq!(out, b"two\n");
    }

    #[tokio::test]
    async fn refuses_an_overlong_line_and_reports_eof() {
        let mut reader = BufReader::new(&b"abcdef\n"[..]);
        let mut out = Vec::new();
        let over = read_bounded_line(&mut reader, 3, &mut out).await.expect("reads");
        assert!(matches!(over, LineRead::TooLong));
        assert!(out.len() <= 3);

        let mut empty = BufReader::new(&b""[..]);
        let eof = read_bounded_line(&mut empty, 8, &mut out).await.expect("reads");
        assert!(matches!(eof, LineRead::Eof));
    }

    #[test]
    fn trims_a_frame() {
        assert_eq!(trim_frame(b"  {\"id\":1}\r\n"), b"{\"id\":1}");
        assert_eq!(trim_frame(b"\n"), b"");
    }
}
