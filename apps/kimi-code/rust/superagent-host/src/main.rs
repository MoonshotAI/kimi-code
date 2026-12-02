mod auth;
mod child;
mod feishu;
mod lease;
mod protocol;
mod transport;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use child::ChildHost;
use lease::LeaseTable;
use protocol::{Request, Response};
use serde_json::{json, Value};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::sync::{Mutex, Notify};
use transport::LineRead;

const MAX_CONTROL_FRAME_BYTES: usize = 4 * 1024 * 1024;

struct Args {
    endpoint: String,
    cwd: String,
    key_file: String,
    child_command: String,
    child_args: Vec<String>,
    lease_ttl: Duration,
    grace: Duration,
    request_timeout: Duration,
}

fn parse_args() -> Args {
    let mut args = Args {
        endpoint: String::new(),
        cwd: ".".to_string(),
        key_file: String::new(),
        child_command: String::new(),
        child_args: Vec::new(),
        lease_ttl: Duration::from_millis(15_000),
        grace: Duration::from_millis(5_000),
        request_timeout: Duration::from_millis(30_000),
    };
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        let mut value = || iter.next().unwrap_or_default();
        match arg.as_str() {
            "--endpoint" => args.endpoint = value(),
            "--cwd" => args.cwd = value(),
            "--key-file" => args.key_file = value(),
            "--child" => args.child_command = value(),
            "--child-arg" => args.child_args.push(value()),
            "--lease-ttl-ms" => {
                args.lease_ttl = Duration::from_millis(value().parse().unwrap_or(15_000));
            }
            "--grace-ms" => {
                args.grace = Duration::from_millis(value().parse().unwrap_or(5_000));
            }
            "--request-timeout-ms" => {
                args.request_timeout = Duration::from_millis(value().parse().unwrap_or(30_000));
            }
            _ => {}
        }
    }
    args
}

type Leases = Arc<Mutex<LeaseTable>>;
type ChildSlot = Arc<Mutex<Option<Arc<ChildHost>>>>;

async fn dispatch(
    request: Request,
    leases: &Leases,
    child: &ChildSlot,
    shutdown: &Arc<Notify>,
    stopping: &Arc<AtomicBool>,
    held: &mut Vec<String>,
    request_timeout: Duration,
) -> Response {
    let id = request.id;
    match request.method.as_str() {
        "lease.acquire" => {
            let mut table = leases.lock().await;
            let lease_id = table.acquire(Instant::now());
            let ttl_ms = table.ttl().as_millis() as u64;
            held.push(lease_id.clone());
            Response::ok(
                id,
                json!({ "lease_id": lease_id, "ttl_ms": ttl_ms, "heartbeat_ms": ttl_ms / 3 }),
            )
        }
        "lease.renew" => {
            let lease_id = request
                .params
                .get("lease_id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let mut table = leases.lock().await;
            if table.renew(&lease_id, Instant::now()) {
                Response::ok(id, json!({ "ttl_ms": table.ttl().as_millis() as u64 }))
            } else {
                Response::error(id, "unknown_lease", "the lease is unknown or expired")
            }
        }
        "lease.release" => {
            let lease_id = request
                .params
                .get("lease_id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            held.retain(|entry| entry != &lease_id);
            let mut table = leases.lock().await;
            Response::ok(id, json!({ "released": table.release(&lease_id) }))
        }
        "host.status" => {
            let live = leases.lock().await.live();
            let child_pid = match child.lock().await.as_ref() {
                Some(host) => host.pid().await,
                None => None,
            };
            Response::ok(
                id,
                json!({ "pid": std::process::id(), "child_pid": child_pid, "leases": live }),
            )
        }
        "host.shutdown" => {
            stopping.store(true, Ordering::SeqCst);
            shutdown.notify_waiters();
            Response::ok(id, json!({}))
        }
        method if method.starts_with("superagent.") || method.starts_with("host.") => {
            let guard = child.lock().await;
            match guard.as_ref() {
                Some(host) => match host.request(method, request.params, request_timeout).await {
                    Ok(data) => Response::ok(id, data),
                    Err(message) => Response::error(id, "engine_host_error", &message),
                },
                None => Response::error(id, "engine_host_unavailable", "the engine host is not running"),
            }
        }
        _ => Response::error(id, "unknown_method", "the method is not supported"),
    }
}

async fn serve(
    stream: Box<dyn transport::Stream>,
    leases: Leases,
    child: ChildSlot,
    shutdown: Arc<Notify>,
    stopping: Arc<AtomicBool>,
    request_timeout: Duration,
    key: Arc<String>,
) {
    let (read_half, mut write_half) = tokio::io::split(stream);
    let mut reader = BufReader::new(read_half);
    let mut held: Vec<String> = Vec::new();
    let mut line: Vec<u8> = Vec::new();
    loop {
        match transport::read_bounded_line(&mut reader, MAX_CONTROL_FRAME_BYTES, &mut line).await {
            Ok(LineRead::Line) => {}
            Ok(LineRead::Eof) | Ok(LineRead::TooLong) | Err(_) => break,
        }
        let trimmed = transport::trim_frame(&line);
        if trimmed.is_empty() {
            continue;
        }
        let (response, close) = match serde_json::from_slice::<Request>(trimmed) {
            Ok(request)
                if request
                    .auth
                    .as_deref()
                    .is_some_and(|provided| auth::constant_time_eq(provided, key.as_str())) =>
            (
                dispatch(
                    request,
                    &leases,
                    &child,
                    &shutdown,
                    &stopping,
                    &mut held,
                    request_timeout,
                )
                .await,
                false,
            ),
            Ok(request) => (
                Response::error(
                    request.id,
                    "unauthorized",
                    "the control channel requires the host key",
                ),
                true,
            ),
            Err(_) => (
                Response::error(
                    0,
                    "invalid_request",
                    "the request must be a JSON object with id and method",
                ),
                false,
            ),
        };
        let mut payload = serde_json::to_string(&response).unwrap_or_default();
        payload.push('\n');
        if write_half.write_all(payload.as_bytes()).await.is_err() {
            break;
        }
        if write_half.flush().await.is_err() {
            break;
        }
        if close {
            break;
        }
    }
    let mut table = leases.lock().await;
    for lease_id in held {
        table.release(&lease_id);
    }
}

#[tokio::main]
async fn main() {
    let args = parse_args();
    if args.endpoint.is_empty() || args.child_command.is_empty() || args.key_file.is_empty() {
        eprintln!("usage: kimi-superagent-host --endpoint <path> --key-file <path> --child <command> [--child-arg <arg>]...");
        std::process::exit(2);
    }

    let mut listener = match transport::imp::bind(&args.endpoint).await {
        Ok(listener) => listener,
        Err(_) => std::process::exit(0),
    };

    let key = Arc::new(auth::generate_key());
    if auth::write_key_file(&args.key_file, &key).is_err() {
        eprintln!("superagent host: could not write the control channel key file");
        std::process::exit(1);
    }

    let leases: Leases = Arc::new(Mutex::new(LeaseTable::new(args.lease_ttl)));
    let child: ChildSlot = Arc::new(Mutex::new(None));
    {
        let mut slot = child.lock().await;
        *slot = ChildHost::spawn(&args.child_command, &args.child_args, &args.cwd)
            .ok()
            .map(Arc::new);
    }
    let shutdown = Arc::new(Notify::new());
    let stopping = Arc::new(AtomicBool::new(false));

    {
        let child = child.clone();
        let shutdown = shutdown.clone();
        let stopping = stopping.clone();
        tokio::spawn(feishu::run(child, shutdown, stopping));
    }

    {
        let leases = leases.clone();
        let child = child.clone();
        let shutdown = shutdown.clone();
        let stopping = stopping.clone();
        let command = args.child_command.clone();
        let command_args = args.child_args.clone();
        let cwd = args.cwd.clone();
        let grace = args.grace;
        tokio::spawn(async move {
            let mut empty_since: Option<Instant> = None;
            let mut last_spawn: Option<Instant> = None;
            let mut backoff = Duration::from_millis(250);
            loop {
                tokio::select! {
                    _ = shutdown.notified() => break,
                    _ = tokio::time::sleep(Duration::from_millis(250)) => {}
                }
                if stopping.load(Ordering::SeqCst) {
                    break;
                }
                let live = {
                    let mut table = leases.lock().await;
                    table.expire(Instant::now());
                    table.live()
                };
                if live == 0 {
                    let since = *empty_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= grace {
                        stopping.store(true, Ordering::SeqCst);
                        shutdown.notify_waiters();
                        break;
                    }
                } else {
                    empty_since = None;
                }
                let exited = {
                    let slot = child.lock().await;
                    match slot.as_ref() {
                        Some(host) => host.has_exited().await,
                        None => true,
                    }
                };
                if !exited {
                    continue;
                }
                let quick = last_spawn
                    .map(|at| at.elapsed() < Duration::from_secs(2))
                    .unwrap_or(false);
                if quick {
                    tokio::time::sleep(backoff).await;
                    backoff = (backoff * 2).min(Duration::from_secs(30));
                } else {
                    backoff = Duration::from_millis(250);
                }
                let spawned = ChildHost::spawn(&command, &command_args, &cwd)
                    .ok()
                    .map(Arc::new);
                *child.lock().await = spawned;
                last_spawn = Some(Instant::now());
            }
        });
    }

    loop {
        if stopping.load(Ordering::SeqCst) {
            break;
        }
        tokio::select! {
            _ = shutdown.notified() => break,
            _ = tokio::time::sleep(Duration::from_millis(500)) => {
                if stopping.load(Ordering::SeqCst) {
                    break;
                }
            }
            accepted = listener.accept() => {
                match accepted {
                    Ok(stream) => {
                        tokio::spawn(serve(
                            stream,
                            leases.clone(),
                            child.clone(),
                            shutdown.clone(),
                            stopping.clone(),
                            args.request_timeout,
                            key.clone(),
                        ));
                    }
                    Err(error) => {
                        eprintln!("superagent host: accept failed: {error}");
                        tokio::time::sleep(Duration::from_millis(250)).await;
                    }
                }
            }
        }
    }

    stopping.store(true, Ordering::SeqCst);
    if let Some(host) = child.lock().await.as_ref() {
        host.shutdown().await;
    }
    drop(listener);
}
