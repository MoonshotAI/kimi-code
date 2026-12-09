# S1 — remote NDJSON audit notes (draft)

Scope: `src/remote/protocol/codec.ts`, `channel.ts`, `server/stdioHost.ts`, `client/connection.ts`.

Checklist dimensions: D1 empty/undefined, D2 large input, D3 partial/duplicate/out-of-order frames, D4 cancel/close, D5 retry/idempotency, D6 concurrency, D7 error mapping, D8 resource limits, D9 trust boundary.

## Findings to verify with tests

1. **D2/D7 — `decodeBase64` is lenient.** `Buffer.from(data, "base64")` ignores invalid characters and accepts malformed padding, so a corrupted frame decodes to empty or truncated bytes without a protocol error. The encoder emits standard padded base64. Candidate fix: validate `% 4 === 0` and the base64 alphabet before decoding; throw `ProtocolViolationError`. Test: `decodeBase64("!!!!")` and `decodeBase64("ab")` must throw; valid payloads round-trip.
2. **D2 — oversized complete line vs partial line.** `push` caps only the trailing partial (`pendingBytes`), while `decodeLine` caps a complete line. A single chunk with a complete line > `MAX_MESSAGE_BYTES` is rejected at decode; confirm the error is `ProtocolViolationError`, not OOM, and that the decoder does not retain the oversized line.
3. **D3 — CRLF and empty frames.** `decodeLine` strips one trailing `\r`; empty lines are skipped. Test: a frame split mid-UTF-8 across chunks decodes correctly; `\r\n` works; a lone `\r` inside JSON is invalid JSON.
4. **D6 — pending call timers on close.** `RemoteExecConnection` must clear every `PendingCall.timer` and reject pending calls once on close; a late response after close must not resolve. Read the close/handle path and add a test with a fake timer host.
5. **D8 — outbound writer error path.** `OutboundWriter.pump` is started with `void this.pump()`; if `output.write` errors while awaiting `drain`, the rejection may be unobserved. The host must surface a close and stop accepting frames; verify with a fake writable that emits `error`.
6. **D7 — encode failures.** `encodeFrame` lets `JSON.stringify` throw a raw `TypeError` for BigInt/circular values instead of a protocol error. Decide whether callers only pass JSON-safe params; if not, map to `ProtocolViolationError`.

## Existing strengths

- Fatal UTF-8 decoding, JSON parse errors, CR stripping, 64MB frame cap, pending-byte cap, lane priority, watermark pause, in-flight call caps.
- `stdioHost` separates control and data lanes and caps pending bytes; the connection has request timeouts and liveness checks.

Tests and fixes will be added after the full-suite baseline finishes, so the baseline is not modified mid-run.
