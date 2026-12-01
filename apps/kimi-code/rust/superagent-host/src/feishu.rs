use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::{Mutex, Notify};
use tokio_tungstenite::tungstenite::Message;

use crate::child::ChildHost;

const HEADER_TYPE: &str = "type";
const HEADER_MESSAGE_ID: &str = "message_id";
const HEADER_SUM: &str = "sum";
const HEADER_SEQ: &str = "seq";
const HEADER_BIZ_RT: &str = "biz_rt";
const MESSAGE_TYPE_EVENT: &str = "event";
const MESSAGE_TYPE_PING: &str = "ping";
const MESSAGE_TYPE_PONG: &str = "pong";
const METHOD_CONTROL: i32 = 0;
const METHOD_DATA: i32 = 1;
const FRAGMENT_TTL: Duration = Duration::from_secs(10);
const MAX_FRAGMENT_SUM: usize = 64;
const RECONNECT_DELAY: Duration = Duration::from_secs(5);
const CONFIG_POLL_DELAY: Duration = Duration::from_secs(60);
const EVENT_TIMEOUT: Duration = Duration::from_secs(30);

fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push((value as u8) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn put_tag(out: &mut Vec<u8>, field: u32, wire: u32) {
    put_varint(out, u64::from((field << 3) | wire));
}

fn put_bytes(out: &mut Vec<u8>, field: u32, data: &[u8]) {
    put_tag(out, field, 2);
    put_varint(out, data.len() as u64);
    out.extend_from_slice(data);
}

fn put_string(out: &mut Vec<u8>, field: u32, value: &str) {
    put_bytes(out, field, value.as_bytes());
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Frame {
    pub seq_id: u64,
    pub log_id: u64,
    pub service: i32,
    pub method: i32,
    pub headers: Vec<(String, String)>,
    pub payload_encoding: Option<String>,
    pub payload_type: Option<String>,
    pub payload: Vec<u8>,
    pub log_id_new: Option<String>,
}

impl Frame {
    pub fn header(&self, key: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        put_tag(&mut out, 1, 0);
        put_varint(&mut out, self.seq_id);
        put_tag(&mut out, 2, 0);
        put_varint(&mut out, self.log_id);
        put_tag(&mut out, 3, 0);
        put_varint(&mut out, self.service as u32 as u64);
        put_tag(&mut out, 4, 0);
        put_varint(&mut out, self.method as u32 as u64);
        for (key, value) in &self.headers {
            let mut header = Vec::new();
            put_string(&mut header, 1, key);
            put_string(&mut header, 2, value);
            put_bytes(&mut out, 5, &header);
        }
        if let Some(encoding) = &self.payload_encoding {
            put_string(&mut out, 6, encoding);
        }
        if let Some(payload_type) = &self.payload_type {
            put_string(&mut out, 7, payload_type);
        }
        if !self.payload.is_empty() {
            put_bytes(&mut out, 8, &self.payload);
        }
        if let Some(log_id_new) = &self.log_id_new {
            put_string(&mut out, 9, log_id_new);
        }
        out
    }

    pub fn decode(data: &[u8]) -> Option<Frame> {
        let mut frame = Frame::default();
        let mut pos = 0usize;
        while pos < data.len() {
            let (tag, next) = read_varint(data, pos)?;
            pos = next;
            let field = (tag >> 3) as u32;
            let wire = (tag & 7) as u32;
            match (field, wire) {
                (1, 0) => {
                    let (value, next) = read_varint(data, pos)?;
                    frame.seq_id = value;
                    pos = next;
                }
                (2, 0) => {
                    let (value, next) = read_varint(data, pos)?;
                    frame.log_id = value;
                    pos = next;
                }
                (3, 0) => {
                    let (value, next) = read_varint(data, pos)?;
                    frame.service = value as i32;
                    pos = next;
                }
                (4, 0) => {
                    let (value, next) = read_varint(data, pos)?;
                    frame.method = value as i32;
                    pos = next;
                }
                (5, 2) => {
                    let (slice, next) = read_bytes(data, pos)?;
                    pos = next;
                    frame.headers.push(decode_header(slice)?);
                }
                (6, 2) => {
                    let (slice, next) = read_bytes(data, pos)?;
                    pos = next;
                    frame.payload_encoding = Some(String::from_utf8_lossy(slice).into_owned());
                }
                (7, 2) => {
                    let (slice, next) = read_bytes(data, pos)?;
                    pos = next;
                    frame.payload_type = Some(String::from_utf8_lossy(slice).into_owned());
                }
                (8, 2) => {
                    let (slice, next) = read_bytes(data, pos)?;
                    pos = next;
                    frame.payload = slice.to_vec();
                }
                (9, 2) => {
                    let (slice, next) = read_bytes(data, pos)?;
                    pos = next;
                    frame.log_id_new = Some(String::from_utf8_lossy(slice).into_owned());
                }
                _ => {
                    pos = skip(data, pos, wire)?;
                }
            }
        }
        Some(frame)
    }
}

fn decode_header(data: &[u8]) -> Option<(String, String)> {
    let mut key = String::new();
    let mut value = String::new();
    let mut pos = 0usize;
    while pos < data.len() {
        let (tag, next) = read_varint(data, pos)?;
        pos = next;
        let field = (tag >> 3) as u32;
        let wire = (tag & 7) as u32;
        if wire != 2 {
            pos = skip(data, pos, wire)?;
            continue;
        }
        let (slice, next) = read_bytes(data, pos)?;
        pos = next;
        match field {
            1 => key = String::from_utf8_lossy(slice).into_owned(),
            2 => value = String::from_utf8_lossy(slice).into_owned(),
            _ => {}
        }
    }
    Some((key, value))
}

fn read_varint(data: &[u8], mut pos: usize) -> Option<(u64, usize)> {
    let mut value: u64 = 0;
    let mut shift = 0;
    loop {
        let byte = *data.get(pos)?;
        pos += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some((value, pos));
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
}

fn read_bytes(data: &[u8], pos: usize) -> Option<(&[u8], usize)> {
    let (len, next) = read_varint(data, pos)?;
    let end = next.checked_add(usize::try_from(len).ok()?)?;
    Some((data.get(next..end)?, end))
}

fn skip(data: &[u8], pos: usize, wire: u32) -> Option<usize> {
    match wire {
        0 => read_varint(data, pos).map(|(_, next)| next),
        1 => Some(pos + 8),
        2 => read_bytes(data, pos).map(|(_, next)| next),
        5 => Some(pos + 4),
        _ => None,
    }
}

#[derive(Default)]
struct Fragments {
    parts: HashMap<String, (Vec<Option<Vec<u8>>>, Instant)>,
}

impl Fragments {
    fn merge(&mut self, message_id: &str, sum: usize, seq: usize, data: &[u8]) -> Option<Vec<u8>> {
        let now = Instant::now();
        self.parts
            .retain(|_, (_, created)| now.duration_since(*created) < FRAGMENT_TTL);
        if sum == 0 || sum > MAX_FRAGMENT_SUM || seq >= sum {
            return None;
        }
        if self
            .parts
            .get(message_id)
            .is_some_and(|entry| entry.0.len() != sum)
        {
            self.parts.remove(message_id);
            return None;
        }
        let entry = self
            .parts
            .entry(message_id.to_string())
            .or_insert_with(|| (vec![None; sum], now));
        if entry.0.len() != sum {
            return None;
        }
        entry.0[seq] = Some(data.to_vec());
        if entry.0.iter().any(Option::is_none) {
            return None;
        }
        let mut merged = Vec::new();
        for part in entry.0.iter().flatten() {
            merged.extend_from_slice(part);
        }
        self.parts.remove(message_id);
        Some(merged)
    }
}

fn ack_frame(inbound: &Frame, code: u32, elapsed_ms: i64) -> Frame {
    let mut headers = inbound.headers.clone();
    headers.push((HEADER_BIZ_RT.to_string(), elapsed_ms.to_string()));
    Frame {
        seq_id: inbound.seq_id,
        log_id: inbound.log_id,
        service: inbound.service,
        method: inbound.method,
        headers,
        payload_encoding: inbound.payload_encoding.clone(),
        payload_type: inbound.payload_type.clone(),
        payload: json!({ "code": code }).to_string().into_bytes(),
        log_id_new: inbound.log_id_new.clone(),
    }
}

fn ping_frame(service: i32) -> Frame {
    Frame {
        service,
        method: METHOD_CONTROL,
        headers: vec![(HEADER_TYPE.to_string(), MESSAGE_TYPE_PING.to_string())],
        ..Frame::default()
    }
}

struct Connection {
    url: String,
    service: i32,
    ping_interval: Duration,
}

async fn connect_config(child: &ChildHost) -> Option<Connection> {
    let data = child
        .request("host.feishu_connect", json!({}), Duration::from_secs(20))
        .await
        .ok()?;
    if data.get("enabled").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let url = data.get("url")?.as_str()?.to_string();
    let service = data
        .get("service_id")
        .and_then(Value::as_str)
        .and_then(|value| value.parse::<i32>().ok())
        .unwrap_or(0);
    let ping_interval = Duration::from_secs(
        data.get("ping_interval_sec")
            .and_then(Value::as_u64)
            .unwrap_or(120),
    );
    Some(Connection {
        url,
        service,
        ping_interval,
    })
}

async fn serve_connection(
    child: &ChildHost,
    connection: &Connection,
    shutdown: &Arc<Notify>,
    stopping: &Arc<AtomicBool>,
) {
    let Ok((stream, _)) = tokio_tungstenite::connect_async(connection.url.as_str()).await else {
        return;
    };
    let (mut sink, mut source) = stream.split();
    let mut fragments = Fragments::default();
    let mut ping = tokio::time::interval(connection.ping_interval);
    ping.tick().await;
    loop {
        tokio::select! {
            _ = shutdown.notified() => break,
            _ = ping.tick() => {
                if sink
                    .send(Message::Binary(ping_frame(connection.service).encode()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
            message = source.next() => {
                let Some(Ok(message)) = message else { break };
                let Message::Binary(data) = message else { continue };
                let Some(frame) = Frame::decode(&data) else { continue };
                if frame.method == METHOD_CONTROL {
                    if frame.header(HEADER_TYPE) == Some(MESSAGE_TYPE_PONG) {
                        if let Ok(pong) = serde_json::from_slice::<Value>(&frame.payload) {
                            if let Some(interval) = pong.get("PingInterval").and_then(Value::as_u64) {
                                ping = tokio::time::interval(Duration::from_secs(interval));
                                ping.tick().await;
                            }
                        }
                    }
                    continue;
                }
                if frame.method != METHOD_DATA || frame.header(HEADER_TYPE) != Some(MESSAGE_TYPE_EVENT) {
                    continue;
                }
                let Some(message_id) = frame.header(HEADER_MESSAGE_ID) else { continue };
                let sum = frame
                    .header(HEADER_SUM)
                    .and_then(|value| value.parse::<usize>().ok())
                    .unwrap_or(1);
                let seq = frame
                    .header(HEADER_SEQ)
                    .and_then(|value| value.parse::<usize>().ok())
                    .unwrap_or(0);
                let Some(merged) = fragments.merge(message_id, sum, seq, &frame.payload) else {
                    continue;
                };
                let Ok(event) = serde_json::from_slice::<Value>(&merged) else { continue };
                let started = Instant::now();
                let outcome = child
                    .request(
                        "superagent.intake_feishu_event",
                        json!({ "event": event }),
                        EVENT_TIMEOUT,
                    )
                    .await;
                let code = if outcome.is_ok() { 200 } else { 500 };
                let elapsed = started.elapsed().as_millis() as i64;
                if sink
                    .send(Message::Binary(ack_frame(&frame, code, elapsed).encode()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        }
        if stopping.load(Ordering::SeqCst) {
            break;
        }
    }
}

pub async fn run(
    child: Arc<Mutex<Option<Arc<ChildHost>>>>,
    shutdown: Arc<Notify>,
    stopping: Arc<AtomicBool>,
) {
    loop {
        if stopping.load(Ordering::SeqCst) {
            return;
        }
        let host = {
            let guard = child.lock().await;
            guard.as_ref().cloned()
        };
        let Some(host) = host else {
            tokio::select! {
                _ = shutdown.notified() => return,
                _ = tokio::time::sleep(RECONNECT_DELAY) => {}
            }
            continue;
        };
        match connect_config(&host).await {
            Some(connection) => {
                serve_connection(&host, &connection, &shutdown, &stopping).await;
                tokio::select! {
                    _ = shutdown.notified() => return,
                    _ = tokio::time::sleep(RECONNECT_DELAY) => {}
                }
            }
            None => {
                tokio::select! {
                    _ = shutdown.notified() => return,
                    _ = tokio::time::sleep(CONFIG_POLL_DELAY) => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_a_frame() {
        let frame = Frame {
            seq_id: 7,
            log_id: 9,
            service: 3,
            method: METHOD_DATA,
            headers: vec![
                (HEADER_TYPE.to_string(), MESSAGE_TYPE_EVENT.to_string()),
                (HEADER_MESSAGE_ID.to_string(), "om_1".to_string()),
            ],
            payload_encoding: Some("utf-8".to_string()),
            payload_type: Some("json".to_string()),
            payload: b"{\"a\":1}".to_vec(),
            log_id_new: Some("log".to_string()),
        };
        let decoded = Frame::decode(&frame.encode()).expect("decodes");
        assert_eq!(decoded, frame);
        assert_eq!(decoded.header(HEADER_MESSAGE_ID), Some("om_1"));
    }

    #[test]
    fn merges_fragments_in_order() {
        let mut fragments = Fragments::default();
        assert!(fragments.merge("m", 2, 1, b"world").is_none());
        assert_eq!(fragments.merge("m", 2, 0, b"hello ").as_deref(), Some(&b"hello world"[..]));
        assert!(fragments.merge("bad", 0, 0, b"x").is_none());
        assert!(fragments.merge("bad", 2, 5, b"x").is_none());
    }

    #[test]
    fn refuses_an_oversized_fragment_count() {
        let mut fragments = Fragments::default();
        assert!(fragments.merge("big", MAX_FRAGMENT_SUM + 1, 0, b"x").is_none());
        assert!(fragments.parts.is_empty());
        assert!(fragments.merge("ok", MAX_FRAGMENT_SUM, 0, b"x").is_none());
        assert_eq!(fragments.parts.len(), 1);
    }

    #[test]
    fn drops_an_entry_whose_sum_changes() {
        let mut fragments = Fragments::default();
        assert!(fragments.merge("m", 2, 0, b"a").is_none());
        assert!(fragments.merge("m", 3, 0, b"a").is_none());
        assert!(fragments.parts.is_empty());
        assert_eq!(fragments.merge("m", 1, 0, b"hello ").as_deref(), Some(&b"hello "[..]));
    }

    #[test]
    fn acks_with_the_biz_rt_header() {
        let inbound = Frame {
            headers: vec![(HEADER_TYPE.to_string(), MESSAGE_TYPE_EVENT.to_string())],
            method: METHOD_DATA,
            ..Frame::default()
        };
        let ack = ack_frame(&inbound, 200, -5);
        assert_eq!(ack.header(HEADER_BIZ_RT), Some("-5"));
        assert_eq!(ack.payload, b"{\"code\":200}".to_vec());
    }
}
