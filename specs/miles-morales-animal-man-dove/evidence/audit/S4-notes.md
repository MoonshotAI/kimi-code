# S4 — LLM stream/decode audit notes (draft)

Scope: `packages/core/src/llm/stream.ts`, `builtin/protocol/{openai,anthropic,...}/decode.ts`, `llm/protocol/rules/status.ts`, `packages/kosong/src/errors.ts`. The HTTP/SSE transport is owned by the provider SDKs; the fork's decoder receives parsed events.

## Findings to verify with tests

1. **D1/D7 — Anthropic `content_block_stop` without an index defaults to 0.** `createDecoder` uses `chunk.index ?? 0`; a malformed stop for block 1 without an index ends tool call 0 if it exists. Candidate fix: ignore a stop with no index, or track the open block by the last start index per stream; test a stream where block 0 is a tool call and a stop without an index arrives.
2. **D3 — duplicate/reused content block indexes.** `toolUseIndexes` is a Set; a duplicate `content_block_start` for the same index overwrites the sink's block but `content_block_stop` only fires once. Test duplicate starts and stops; assert the sink sees one end and the later start is handled deterministically.
3. **D3 — OpenAI tool-call deltas with string/out-of-order indexes.** `RawStreamToolCallDelta.index?: number | string`; the buffered decoder must coerce and key consistently. Test numeric-looking strings, `"0"` vs `0`, a delta whose index arrives after a finish chunk, and a tool call id that changes mid-stream.
4. **D8 — unbounded argument accumulation.** The OpenAI decoder buffers `function.arguments` strings per tool call; a provider can stream unbounded bytes. Confirm the request/response byte budget or decoder cap rejects the oversized accumulation; if not, propose a cap mapped to a request error.
5. **D5/D4 — retry/abort partials.** On an abort or transient error after deltas, the policy retries; the decoder sink must not leak a half tool call into the retried attempt. Test with a sink that records resets and a stream that fails after a tool-call start.
6. **D7 — unknown finish reasons and error frames.** `normalizeStopReason` maps unknown to `other`; an error event after deltas must surface as a typed `LlmRemoteErrorMessage`, not a silent finish. Test a `message_delta` with an unknown stop reason and an error chunk after content.

## Existing strengths

- Anthropic `replay` reconstructs a deterministic chunk sequence (message_start, block starts/deltas/stops, message_delta).
- Stop-reason mapping covers completed/truncated/tool_calls/paused/filtered/other; usage maps cache read/creation.
- OpenAI reasoning details are validated and converted to think parts; encrypted summaries preserved.

Tests and fixes will be added after the full-suite baseline finishes, so the baseline is not modified mid-run.
