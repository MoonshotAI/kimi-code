# @moonshot-ai/core

## 0.3.1

### Patch Changes

- [#5871](https://github.com/MoonshotAI/kimi-code/pull/5871) [`b2f47b8`](https://github.com/MoonshotAI/kimi-code/commit/b2f47b810f34881ba036776bfe984ee42565dc5d) Thanks [@sailist](https://github.com/sailist)! - Preserve unknown OpenAI Chat Completions extension fields on assistant content parts and tool calls under a normalized base-URL-and-model passthrough key, replaying them only to the matching endpoint and model across streaming deltas, journal persistence, and session restore while keeping structured tool-call extras unchanged.

- [#6070](https://github.com/MoonshotAI/kimi-code/pull/6070) [`4de5b72`](https://github.com/MoonshotAI/kimi-code/commit/4de5b7224b233e3a7419fabfbbc336c3bed30d39) Thanks [@github-actions](https://github.com/apps/github-actions)! - Return invalid tool call arguments as a failed tool result instead of retrying the model request with a temporary system reminder. Tool call arguments that are not a JSON object (including whitespace-only text) are normalized to an empty object with an `argumentsError` detail that persists across session restore and replay without leaking into outbound provider payloads, and are rejected before any tool hooks run. Schema validation runs after `validating` gates and before tool preparation and execution, includes the received arguments in the error text, and emits the post-`afterExecute` result in `ToolResultEvent.output` so live events match persisted history.

## 0.3.0

### Minor Changes

- [#5509](https://github.com/MoonshotAI/kimi-code/pull/5509) [`df01263`](https://github.com/MoonshotAI/kimi-code/commit/df012634965362680ac6169afa315b071d1f4d21) Thanks [@sailist](https://github.com/sailist)! - The tool executor's `validating` hook may now return its decision asynchronously; synchronous validating hooks keep the previous fully synchronous lifecycle timing.

- [#5432](https://github.com/MoonshotAI/kimi-code/pull/5432) [`4d21e4d`](https://github.com/MoonshotAI/kimi-code/commit/4d21e4d4d148c673864c23176a5b5cf544336fc9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Replace the `loop.drained`/`loop.idle` lifecycle events with an optional `loopEnd` field on `turn.ended`. When a turn ends and the loop settles with no queued follow-up work, `turn.ended` carries `loopEnd: { outcome: 'drained' | 'idle' }` depending on whether background tasks are still running; turns followed immediately by queued, steered, notified, or continued work omit `loopEnd`.

### Patch Changes

- [#5595](https://github.com/MoonshotAI/kimi-code/pull/5595) [`42dc696`](https://github.com/MoonshotAI/kimi-code/commit/42dc696f084a984c800d08bf1fe889f9d3a7d082) Thanks [@sailist](https://github.com/sailist)! - Fix append-log reads rolling back the known on-disk length when the same process appends records while a read is streaming, which made the next session-lock check falsely report the session as modified by another client. Reads now keep prior staleness visible until streaming finishes, then record the starting length plus bytes appended by the same store during the read without overwriting concurrent rewrites or newer reads, while bytes written externally during a read are still treated as external modifications.

- [#5394](https://github.com/MoonshotAI/kimi-code/pull/5394) [`4d833db`](https://github.com/MoonshotAI/kimi-code/commit/4d833dbe5d75f6ab208d4fb904280051ba6f8696) Thanks [@RealKai42](https://github.com/RealKai42)! - Honor prompt cancellation while a turn is starting and preserve subsequent queued prompts.

- [#5562](https://github.com/MoonshotAI/kimi-code/pull/5562) [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546) Thanks [@Grapedge](https://github.com/Grapedge)! - Forward upstream provider error codes on LLM status errors and skip 401 token refresh recovery for non-recoverable codes.

- [#5761](https://github.com/MoonshotAI/kimi-code/pull/5761) [`13b273f`](https://github.com/MoonshotAI/kimi-code/commit/13b273f487c2bbab214c77e1274a6846d7c7c8d0) Thanks [@sailist](https://github.com/sailist)! - Normalize mixed-type enums, type arrays, parent types beside anyOf/oneOf, conjunctive $ref siblings, anchors, draft-07 tuple items, and circular or unresolvable local $refs when lowering tool schemas for Kimi, while pruning required entries missing from properties and bounding deep definition expansion without mutating shared tool parameters.

- [#5769](https://github.com/MoonshotAI/kimi-code/pull/5769) [`6214c0a`](https://github.com/MoonshotAI/kimi-code/commit/6214c0afa366225f4b0bf27a60688c7b977b7963) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Treat HTTP 404 from Kimi file status lookups as a definitive upload failure in `kimiFiles.hasFailed` so cached `ms://` media references recover from local media, while keeping auth, rate-limit, server, and network errors inconclusive.

- [#5591](https://github.com/MoonshotAI/kimi-code/pull/5591) [`63ed5a8`](https://github.com/MoonshotAI/kimi-code/commit/63ed5a898fce429f14a74a36b372c0142c4039f7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Estimate automatic context usage after request resolution while preserving explicit usage counts and cached usage anchors.

## 0.2.1

### Patch Changes

- [#5515](https://github.com/MoonshotAI/kimi-code/pull/5515) [`4849d86`](https://github.com/MoonshotAI/kimi-code/commit/4849d86dcf1adddacef67b3fd539a0f22c44c246) Thanks [@sailist](https://github.com/sailist)! - Forward request cancellation to the Google GenAI SDK so aborting closes the underlying HTTP connection, and report streamed usage metadata as soon as it arrives instead of waiting for a finish reason.

## 0.2.0

### Minor Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Migrate the existing JSONL storage layer into the core package without changing persistence behavior.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Replace the `loop.drained`/`loop.idle` lifecycle events with an optional `continuation` field on `turn.ended`. When a turn ends, `continuation` reports what follows: `'turn'` when queued, steered, notified, or continued work runs next, `'background'` when no follow-up turn is queued but background tasks are still running, and `'none'` when no work remains.

### Patch Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove blank text and structurally empty messages during request encoding, and classify empty-text provider rejections as request-structure errors.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix argument validation for deferred tools.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Include Gemini thinking tokens in output usage so token accounting matches the tokens generated by thinking models.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Generate media recovery replacements from the current message so repeated file references retain their per-attachment metadata.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Recover conversations when an uploaded image or video can no longer be read: after a matching provider 400, the failed upload is confirmed via the file status endpoint, permanently marked to skip re-upload, and resent inline from the local original.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an optional durationMs to the tool return and result contracts and to tool message attributes, so executors can record measured tool durations and stopping hooks can pass the measured duration when abandoning a call.

## 0.1.1

### Patch Changes

- [#5173](https://github.com/MoonshotAI/kimi-code/pull/5173) [`7b20daf`](https://github.com/MoonshotAI/kimi-code/commit/7b20daf7ce8c734ad6150c5f56a9c107e0ecb44f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Generate UUIDs consistently across browser and Node runtimes.

- [#5168](https://github.com/MoonshotAI/kimi-code/pull/5168) [`129b224`](https://github.com/MoonshotAI/kimi-code/commit/129b2247f53edd6172144e10d8c339156be96548) Thanks [@sailist](https://github.com/sailist)! - Prevent AJV diagnostic logs from polluting the TUI input area.
