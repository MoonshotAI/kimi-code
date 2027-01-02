# @moonshot-ai/core

## 0.4.3

### Patch Changes

- [#7361](https://github.com/MoonshotAI/kimi-code/pull/7361) [`0bf4e63`](https://github.com/MoonshotAI/kimi-code/commit/0bf4e6331f8acdba9c664c6e8624448213a46bea) Thanks [@sailist](https://github.com/sailist)! - Align loop history, journal, and prompt projection with slimmer core lifecycle facts: preserve tool result notes and error flags in core attributes, read step timing from `llm.ended`, settle `TurnCancel(active)` before `loop.abort()` without `includeStarting`, and drop the unused `unappendedUserPrompt` helper.

  Keep starting-window cancellation parity via `Loop.cancelStarting(promptId, reason?)`: targeted cancellation withdraws any pending `normal`/`notify` input from an unannounced turn regardless of reason without re-queueing, while turn-level user interruption only withdraws user inputs and returns non-user notifications to `inbox.notify`.

- [#7129](https://github.com/MoonshotAI/kimi-code/pull/7129) [`c21c9e1`](https://github.com/MoonshotAI/kimi-code/commit/c21c9e1878e420082d4b34bcc33671c038d81271) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Exclude inode change time from file journal revisions so metadata-only updates such as extended attributes or permission changes are not treated as external journal writes, and report unflushed record counts by scope prefix.

- [#6791](https://github.com/MoonshotAI/kimi-code/pull/6791) [`92217ae`](https://github.com/MoonshotAI/kimi-code/commit/92217aecd1abaf0af0f78d6faf361f6717addf42) Thanks [@liruifengv](https://github.com/liruifengv)! - Expose aggregate append backlog, encoded byte counts, flush failures and peak flush time without serializing queued records.

- [#7175](https://github.com/MoonshotAI/kimi-code/pull/7175) [`9d5d1e7`](https://github.com/MoonshotAI/kimi-code/commit/9d5d1e7185de917b1a29b07e00f2129a12ddcbfb) Thanks [@RealKai42](https://github.com/RealKai42)! - Free the memory that closed sessions kept after running tools.

- [#6843](https://github.com/MoonshotAI/kimi-code/pull/6843) [`2cd39bb`](https://github.com/MoonshotAI/kimi-code/commit/2cd39bb912f35ffaad6d05f5df523ccb2ab956e5) Thanks [@7Sageer](https://github.com/7Sageer)! - Preserve the latest closed step, tool results, required tool declarations and pending input across compaction while projecting stale signatures and dynamic tool schemas at request time. Exclude the latest step from the summary request when it can be kept verbatim. Count retained reasoning in context estimates and summarize ongoing signed Anthropic tool steps. OpenAI Responses keeps plaintext `reasoning_text` and omits summary-only items without `encrypted_content`.

- [#7214](https://github.com/MoonshotAI/kimi-code/pull/7214) [`6b87d26`](https://github.com/MoonshotAI/kimi-code/commit/6b87d26fae28c3e929d82b5b9521440da9f4228b) Thanks [@RealKai42](https://github.com/RealKai42)! - Wait to append to a log until its size is known, so that a log whose storage was briefly unreachable accepts records again.

- [#7361](https://github.com/MoonshotAI/kimi-code/pull/7361) [`0bf4e63`](https://github.com/MoonshotAI/kimi-code/commit/0bf4e6331f8acdba9c664c6e8624448213a46bea) Thanks [@sailist](https://github.com/sailist)! - Separate queue cancellation from turn interruption: `Loop.cancel(promptId)` now strictly removes queued mailbox entries (dropping the `includeStarting` option), while `Loop.abort` withdraws uncommitted pending inputs on user cancellation—emitting `prompt.canceled` with `startingTurnId` and quietly retracting unannounced turns, or closing announced turns with `turn.ended(aborted)`—while non-user interruptions still restore unconsumed inputs to the inbox. Additionally, `loopProjection()` no longer records the historical fallback `message` echoed on `continue` turns as an unconsumed trigger in `unfinished`, preventing crash recovery from re-queueing an already-consumed user prompt.

- [#7361](https://github.com/MoonshotAI/kimi-code/pull/7361) [`0bf4e63`](https://github.com/MoonshotAI/kimi-code/commit/0bf4e6331f8acdba9c664c6e8624448213a46bea) Thanks [@sailist](https://github.com/sailist)! - Decouple Loop tool lifecycle events from `ToolMessage`: `tool.ended.outcome` now carries `RawToolOutcome` (discriminated `succeeded` / `failed` / `aborted` / `blocked` with `output`, `isError`, `note`, `durationMs`, `stopTurn*`, and `synthetic`), replacing the embedded `message` and parallel `result` (`ToolEventResult` and `toolEventResult` are removed in favor of `rawToolOutcome`). `tool.delta` now emits live tool status, detached flag, open fields, and streamed `{ offset, text }` output once a tool enters execution or settles (retiring the dead `ToolUpdate` type), and `tool.started` includes prepared `description` plus safely parsed `args` on blocked or aborted fallback paths.

- [#7361](https://github.com/MoonshotAI/kimi-code/pull/7361) [`0bf4e63`](https://github.com/MoonshotAI/kimi-code/commit/0bf4e6331f8acdba9c664c6e8624448213a46bea) Thanks [@sailist](https://github.com/sailist)! - Retire `attributes.source: 'salvaged'` and `message.appended` `source: 'partial'`: assistant messages settled from done, failed, or aborted LLM outcomes all carry `attributes.source: 'llm'` and `message.appended` `source: 'llm'`, while interruption and failure facts remain on `llm.ended.outcome`, `step.ended.outcome`, and `turn.ended.outcome`. Loop outcome normalization clears stale `partial` flags from settled salvaged messages so their text stays in subsequent model requests, reserving `attributes.partial` for unsealed exchanges. Response header processing no longer overwrites an existing `requestId` with an empty or missing header value, and `projectMessages` reads partial and tool metadata exclusively from `Message.attributes`.

- [#7361](https://github.com/MoonshotAI/kimi-code/pull/7361) [`0bf4e63`](https://github.com/MoonshotAI/kimi-code/commit/0bf4e6331f8acdba9c664c6e8624448213a46bea) Thanks [@sailist](https://github.com/sailist)! - Settle Loop step facts without payload echoes: Loop `llm.ended` carries `LoopLlmSettlement` (`usage`, `requestId`, `timing`, `finish`, `messageId`, or `error`/`reason`) instead of embedding `message` and `headers`, and is included in `LoopRecord`; `step.ended` drops `timing` and `llmTiming` (`LlmMessageTiming` removed). `step.stopping` / `step.continuing` (`StepEndingInput`) now receive the step's `llm` settlement and `tools` (`{ toolCall, outcome: RawToolOutcome }[]` in model-call order). Dead `llm.queued` / `LlmRequestProjection` types are removed, `llm.retry` drops `message`/`headers`/`finish`/`messageId`/`timing` echoes, and `llm.requested` uses numeric `attempt` and `maxOutputTokens` instead of `turnStep`/`kind`/`modelAlias`/`maxTokens` and unused fields.

- [#6876](https://github.com/MoonshotAI/kimi-code/pull/6876) [`65018d2`](https://github.com/MoonshotAI/kimi-code/commit/65018d20f0bf3ce248628c51a5ed385d559dcf0a) Thanks [@Aries-441](https://github.com/Aries-441)! - Classify structured rate-limit error codes before HTTP status codes so Chat Completions and Responses rate-limit rejections on HTTP 401 and 403 are treated as retryable rate limits instead of authentication errors, preserving the upstream code on non-stream responses.

- [#7361](https://github.com/MoonshotAI/kimi-code/pull/7361) [`0bf4e63`](https://github.com/MoonshotAI/kimi-code/commit/0bf4e6331f8acdba9c664c6e8624448213a46bea) Thanks [@sailist](https://github.com/sailist)! - Keep `ToolMessage.content` limited to the raw tool output: `toolOutcomeMessage` now records `attributes.isError` (including soft errors reported through tool fields) and `attributes.stopTurn` alongside `attributes.note`, without appending `note` into `content`. Model-bound projection (`projectMessages` / `renderToolResultForModel`) renders error status, wall time, and `note` once at the request boundary without suffix-matching heuristics, and crash recovery now honors `stopTurn` when deciding whether an interrupted turn is resumable.

- [#6482](https://github.com/MoonshotAI/kimi-code/pull/6482) [`8155588`](https://github.com/MoonshotAI/kimi-code/commit/815558807ce43b418b83a8a9398395fdd828c9a7) Thanks [@sailist](https://github.com/sailist)! - Add pluggable tool result limiters: executable tools can carry their own limiter, with built-in bounded and unbounded implementations that shape oversized output into a preview plus a pointer to the preserved full output.

- [#7240](https://github.com/MoonshotAI/kimi-code/pull/7240) [`b89d6e1`](https://github.com/MoonshotAI/kimi-code/commit/b89d6e1a32a5ad0ecca6cdf97d6c7c6a6d25ba50) Thanks [@sailist](https://github.com/sailist)! - Populate `tool.ended.result` at the source for every tool exit (with `stopTurn*` mirrored from `ToolCallOutcome` and `note` carried structurally on `ToolResult.note` and `ToolMessage.attributes.note`), and make core the single source of `turn.ended` `durationMs`, `stopReason` (reserved for `prompt_only`, `stop_turn`, and `toolDedupe`), and `requestId` (reports the current step's settled `requestId` or failed request's id without falling back to an earlier step, and clears on aborted or prompt-only turns). Failed `LlmOutcome` top-level `requestId` is now backfilled at the `llm/` source from error responses, and `turn.ended.requestId` passes it through directly.

- [#6771](https://github.com/MoonshotAI/kimi-code/pull/6771) [`53b4a5e`](https://github.com/MoonshotAI/kimi-code/commit/53b4a5e63e8e38d74614fccdc7110f811424f32e) Thanks [@liruifengv](https://github.com/liruifengv)! - Hand off closing file writers through the same write queue and deliver final file bytes to readers whose initial offset arrives after close.

- [#7264](https://github.com/MoonshotAI/kimi-code/pull/7264) [`8f4d726`](https://github.com/MoonshotAI/kimi-code/commit/8f4d726ac78c01d910e80f1f55885bb60ddf4f21) Thanks [@RealKai42](https://github.com/RealKai42)! - Report a Gemini error that ends a streamed reply when its earlier chunks carry an unspecified or empty finish reason.

- [#6939](https://github.com/MoonshotAI/kimi-code/pull/6939) [`c2a35a9`](https://github.com/MoonshotAI/kimi-code/commit/c2a35a9b14525d144267e65125f9715fedcf188d) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the original Gemini error when a reply fails partway, and stop retrying errors that cannot succeed.

- [#7266](https://github.com/MoonshotAI/kimi-code/pull/7266) [`fae88bb`](https://github.com/MoonshotAI/kimi-code/commit/fae88bbaccb7c02c6e429e44a247adf1d556bfea) Thanks [@RealKai42](https://github.com/RealKai42)! - Put tool result images inside the function response for every Gemini 3 and later model name, including minor versions such as `gemini-3.6-flash`.

- [#6853](https://github.com/MoonshotAI/kimi-code/pull/6853) [`2cea30e`](https://github.com/MoonshotAI/kimi-code/commit/2cea30eab1823e3af84c486c295a21218d04de06) Thanks [@Aries-441](https://github.com/Aries-441)! - Fix Gemini requests failing with HTTP 400 when reminders, steering messages, or user prompts follow tool results.

- [#7336](https://github.com/MoonshotAI/kimi-code/pull/7336) [`3e42dd8`](https://github.com/MoonshotAI/kimi-code/commit/3e42dd8a870bae0e373063a54de6d373e8ac1761) Thanks [@RealKai42](https://github.com/RealKai42)! - Allow selective log flushing so an index update waits only for the shared index and the affected session's logs.

- [#6858](https://github.com/MoonshotAI/kimi-code/pull/6858) [`7d09fb2`](https://github.com/MoonshotAI/kimi-code/commit/7d09fb2ce1b30daea2bfe4f9ad3576103afae4e4) Thanks [@RealKai42](https://github.com/RealKai42)! - Send boolean property schemas of tools to Kimi as object schemas, and leave out properties declared as `false`, so that valid MCP tool schemas are no longer rejected.

- [#7269](https://github.com/MoonshotAI/kimi-code/pull/7269) [`2aca894`](https://github.com/MoonshotAI/kimi-code/commit/2aca894ea1d3c18d46806a23a5ce0d0eb6ce679c) Thanks [@RealKai42](https://github.com/RealKai42)! - Classify a Kimi 401 whose message says the model supports only a smaller context as a context overflow instead of an authentication failure.

- [#6838](https://github.com/MoonshotAI/kimi-code/pull/6838) [`c488aac`](https://github.com/MoonshotAI/kimi-code/commit/c488aac573d78d70980a7d0f4005ca8aeecc4e22) Thanks [@RealKai42](https://github.com/RealKai42)! - Classify a Kimi 403 response that reports a used-up usage limit as `quota_exhausted` instead of `auth`. Other 403 responses keep the `auth` kind.

- [#7175](https://github.com/MoonshotAI/kimi-code/pull/7175) [`9d5d1e7`](https://github.com/MoonshotAI/kimi-code/commit/9d5d1e7185de917b1a29b07e00f2129a12ddcbfb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix some MCP tools failing with "schema with key or id already exists" in every session after the first.

- [#7502](https://github.com/MoonshotAI/kimi-code/pull/7502) [`eadbe4f`](https://github.com/MoonshotAI/kimi-code/commit/eadbe4f991b67eecacc124984fed9209da9a98fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Fail a model request at once with an authentication error when the stored Kimi login was rejected or is missing, instead of retrying it with backoff, and log the reason for every retried request. Browse the default plugin marketplace anonymously when the stored login was rejected, as when signed out.

- [#7268](https://github.com/MoonshotAI/kimi-code/pull/7268) [`63754f1`](https://github.com/MoonshotAI/kimi-code/commit/63754f1d4e64ebc9cde2a5cf75f45311122d9271) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the message of an OpenAI-compatible error whose `error` field is a string, and classify the error by that text.

- [#6216](https://github.com/MoonshotAI/kimi-code/pull/6216) [`424c7f7`](https://github.com/MoonshotAI/kimi-code/commit/424c7f78a62013223852d304081a4524f7953430) Thanks [@KevinWang15](https://github.com/KevinWang15)! - Deduplicate OpenAI-compatible reasoning deltas when providers return multiple reasoning text aliases, while honoring the configured reasoning key.

- [#6938](https://github.com/MoonshotAI/kimi-code/pull/6938) [`dd84d41`](https://github.com/MoonshotAI/kimi-code/commit/dd84d419e9cb3ccb99d355c7c2e5ad9db3dcb53d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix negative input token counts from OpenAI-compatible gateways that report cached tokens separately from prompt tokens.

- [#6909](https://github.com/MoonshotAI/kimi-code/pull/6909) [`ee50c0f`](https://github.com/MoonshotAI/kimi-code/commit/ee50c0ff920dc1a23916f9290bac5241eb5baac0) Thanks [@sailist](https://github.com/sailist)! - Introduce fold-based state reminders with `registerState`, step-boundary hook `order` and `StepStartingEvent.append` for in-step reminder delivery, and `turn.ending` / `Loop.setTools` primitives. Deliver available subagent types through the fold-driven `subagent_roles` `<system-reminder>` instead of the frozen `Agent` tool description, omit per-role tool listings, and retire the `subagents_change` delta notifier while keeping persisted snapshots replayable.

- [#6979](https://github.com/MoonshotAI/kimi-code/pull/6979) [`24b03e0`](https://github.com/MoonshotAI/kimi-code/commit/24b03e0ac1faab57b80fa36191e020c696e1411b) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove internal helpers and exports that nothing calls, including second copies of the ripgrep runner, the async event queue, the record diff, and the consecutive-user-message merge. Runtime behavior is unchanged.

- [#6872](https://github.com/MoonshotAI/kimi-code/pull/6872) [`a475013`](https://github.com/MoonshotAI/kimi-code/commit/a4750134c5cbe951be8e55903ad2eb47bd44c2ec) Thanks [@sailist](https://github.com/sailist)! - Decode plaintext `response.reasoning_text.delta` events and `reasoning` item `content` in OpenAI Responses streams and non-streaming replays, and lower reasoning history back to its original `reasoning_text` content or `summary_text` summary field without duplicating text across both.

- [#6883](https://github.com/MoonshotAI/kimi-code/pull/6883) [`c6f9830`](https://github.com/MoonshotAI/kimi-code/commit/c6f9830502ee3245c0241b15ced9044953f62918) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Record the configured provider name and wire protocol in step-end loop events and expose both on turn item `debug`, where `provider` now carries the provider name instead of the protocol.

## 0.4.2

### Patch Changes

- [#6560](https://github.com/MoonshotAI/kimi-code/pull/6560) [`1c8bc08`](https://github.com/MoonshotAI/kimi-code/commit/1c8bc082860df656923bbca73da253ddcb344ba6) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep cache-read usage unknown when summing token usage that never reported it, instead of turning it into a reported 0. An explicit `cacheReported` flag on either side now carries through the sum and stays true only when both sides reported cache usage.

- [#6706](https://github.com/MoonshotAI/kimi-code/pull/6706) [`33e51cc`](https://github.com/MoonshotAI/kimi-code/commit/33e51cc68f9a2ed4e019ea5d4fcd4088dc2abff7) Thanks [@Aries-441](https://github.com/Aries-441)! - Count `prompt_tokens_details.cache_write_tokens` reported by Chat Completions providers as cache writes and subtract it from uncached input, instead of counting cache writes as uncached input.

- [#6456](https://github.com/MoonshotAI/kimi-code/pull/6456) [`306a79b`](https://github.com/MoonshotAI/kimi-code/commit/306a79b7c4888244dcbf723a1d36153c2c95fa6f) Thanks [@sailist](https://github.com/sailist)! - Let a per-call LLM policy reject a completed response with a validation check (only recoveries may retry it, never backoff) and let a recovery ask for a cancellable delay before the next attempt. Compaction now runs its overflow shrinking and retry backoff inside one policy-driven request that keeps a shared attempt budget, instead of looping over separate requests.

- [#6456](https://github.com/MoonshotAI/kimi-code/pull/6456) [`306a79b`](https://github.com/MoonshotAI/kimi-code/commit/306a79b7c4888244dcbf723a1d36153c2c95fa6f) Thanks [@sailist](https://github.com/sailist)! - Share one request-prefix token estimator between core context usage and session token counting.

- [#6705](https://github.com/MoonshotAI/kimi-code/pull/6705) [`beffd1d`](https://github.com/MoonshotAI/kimi-code/commit/beffd1d6b7e3288156a300e20e0b311068f93e2e) Thanks [@Aries-441](https://github.com/Aries-441)! - Encode Google GenAI thinking as a level and send `XHIGH` for efforts `xhigh` and `max` when a model declares the `xhigh` thinking effort, including models whose names the encoder does not recognize.

- [#6676](https://github.com/MoonshotAI/kimi-code/pull/6676) [`1c422be`](https://github.com/MoonshotAI/kimi-code/commit/1c422bef26564c22ca0ee33b10bb4b01cfdf664b) Thanks [@Aries-441](https://github.com/Aries-441)! - Encode Google GenAI thinking levels for `gemini-helium` (including `MINIMAL` for effort `off`) and forward `XHIGH` for Gemini 4 models that support it (`gemini-helium`, `gemini-4-neon`, `gemini-4-hydrogen`).

- [#6456](https://github.com/MoonshotAI/kimi-code/pull/6456) [`306a79b`](https://github.com/MoonshotAI/kimi-code/commit/306a79b7c4888244dcbf723a1d36153c2c95fa6f) Thanks [@sailist](https://github.com/sailist)! - Accept loop history replacement only at an editable boundary for every reason, and carry an optional retained-range start and an open checkpoint field slot on the recorded context replacement. Compaction applies its summary through this replacement only: a background compaction that finishes mid-request now waits for the next step start or an idle loop instead of rewriting history under the running request.

- [#6456](https://github.com/MoonshotAI/kimi-code/pull/6456) [`306a79b`](https://github.com/MoonshotAI/kimi-code/commit/306a79b7c4888244dcbf723a1d36153c2c95fa6f) Thanks [@sailist](https://github.com/sailist)! - Keep every not-yet-appended turn input, including the one being appended, in a single loop-owned cursor that returns to the inbox once when the turn ends, so an input interrupted during its append is no longer lost. Freeze the turn requester and profile when the turn is constructed, route every core abort listener through one disposable listener helper, and stop the Google GenAI transport from leaving abort listeners and unhandled rejections behind.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Classify an HTTP 413 whose body is not JSON by its text, as already happens for a JSON body. An HTML or plain-text "request entity too large" answer now yields the `request_too_large` kind, so media recovery resends the request with fewer images, and one that reports an exceeded context length yields `context_overflow`, so the conversation is compacted and the request resent. Affects the OpenAI, OpenAI Responses, Kimi, and Anthropic protocols.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Report a reason when a model provider answers an HTTP error without a usable message. A body that is not JSON now yields the HTML page title or up to 300 characters of its plain text, and an error payload whose message would be empty names the HTTP status, for example `HTTP 502 Bad Gateway`. Google GenAI errors no longer carry whole HTML pages.

- [#6754](https://github.com/MoonshotAI/kimi-code/pull/6754) [`01ee91b`](https://github.com/MoonshotAI/kimi-code/commit/01ee91b12ed7748544079dfb99a183e9c47e0264) Thanks [@liruifengv](https://github.com/liruifengv)! - Unsubscribe from tool output when execution finishes so retained logs can release the completed call and its context.

- [#6601](https://github.com/MoonshotAI/kimi-code/pull/6601) [`c07c0d8`](https://github.com/MoonshotAI/kimi-code/commit/c07c0d822f89b96b9ae8176c7f568d7094820e2d) Thanks [@Aries-441](https://github.com/Aries-441)! - Count OpenAI Responses cache writes separately from ordinary input while preserving the reported input token total.

- [#6602](https://github.com/MoonshotAI/kimi-code/pull/6602) [`9df3c3f`](https://github.com/MoonshotAI/kimi-code/commit/9df3c3ff76825fac81b7d666f83a87a47e9f3fc8) Thanks [@Aries-441](https://github.com/Aries-441)! - Send reusable system prompts as the first developer message in OpenAI Responses requests for GPT-6.2 Astra, GPT-6.2 Sol, and GPT-6.3 Astra so the prompts are eligible for caching.

- [#6635](https://github.com/MoonshotAI/kimi-code/pull/6635) [`cf2de54`](https://github.com/MoonshotAI/kimi-code/commit/cf2de54873a193d1714114e14b32782d9abb0053) Thanks [@RealKai42](https://github.com/RealKai42)! - Check ownership and file revisions before each guarded journal write, including queued rewrites and final flushes.

- [#6638](https://github.com/MoonshotAI/kimi-code/pull/6638) [`25e791b`](https://github.com/MoonshotAI/kimi-code/commit/25e791b2ab518bee2de025c89c9f256eac7c47f5) Thanks [@RealKai42](https://github.com/RealKai42)! - Let tools supply a final result and append remaining output when the executor stops waiting for cancellation.

- [#6512](https://github.com/MoonshotAI/kimi-code/pull/6512) [`4037599`](https://github.com/MoonshotAI/kimi-code/commit/4037599eba7fde96ff2900fd344ffda581a1e72c) Thanks [@sailist](https://github.com/sailist)! - Attach the normalized tool call id to streamed tool call argument chunks during per-attempt LLM stream normalization, so each attempt naturally resets its stream index bindings on retry and consumers read the tool call id from each chunk instead of maintaining their own stream index maps.

- [#6454](https://github.com/MoonshotAI/kimi-code/pull/6454) [`34f7a9f`](https://github.com/MoonshotAI/kimi-code/commit/34f7a9fd26e1a245bae9da2d07047451fdd0eaf4) Thanks [@sailist](https://github.com/sailist)! - Open a step only for each model-and-tool cycle while appending input messages at turn level inside a single turn lifecycle, record prompts blocked at turn start as payload-only appends so their text never enters the model context or the session log, carry authoritative origin, prompt ids, and converged outcomes on turn start and end events, and run post-turn scheduling outside the durable commit critical section. A prompt blocked by a hook now ends with a paired `turn.started` / `turn.ended` whose outcome is `blocked`, whose error carries the hook reason, and whose `promptIds` name the blocked prompts; KAP turns expose the same ids as an optional `prompt_ids`.

## 0.4.1

### Patch Changes

- [#6716](https://github.com/MoonshotAI/kimi-code/pull/6716) [`189b313`](https://github.com/MoonshotAI/kimi-code/commit/189b31389f061d0d3dc3f277abec47117f526411) Thanks [@sailist](https://github.com/sailist)! - Keep Anthropic `redacted_thinking` blocks marked as redacted on think parts and send them back as `redacted_thinking` with their original `data`, instead of as `thinking` blocks carrying the redacted data in `signature`. Parts saved before this fix have no marker and keep the old shape.

- [#6707](https://github.com/MoonshotAI/kimi-code/pull/6707) [`4470efa`](https://github.com/MoonshotAI/kimi-code/commit/4470efa34c77ec150fcfd1d834684cbe443bd0a6) Thanks [@sailist](https://github.com/sailist)! - Default the Kimi provider's output token limit to the model's context window across OpenAI, OpenAI Responses, and Anthropic protocols instead of clamping it to the client's estimated remaining window, and classify empty or thinking-only responses that stop on length within 1000 tokens of the context window as non-retryable context overflow.

## 0.4.0

### Minor Changes

- [#6087](https://github.com/MoonshotAI/kimi-code/pull/6087) [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81) Thanks [@sailist](https://github.com/sailist)! - Add conservative token estimation for text, envelopes, images, and videos with media metadata extraction, and guarantee non-empty usage with remote, partial, or estimated provenance on completed responses.

- [#6042](https://github.com/MoonshotAI/kimi-code/pull/6042) [`2c38574`](https://github.com/MoonshotAI/kimi-code/commit/2c38574823fff9a42ff54fd27cf0b622f5246818) Thanks [@sailist](https://github.com/sailist)! - Add atomic prompt reordering and queue-change notifications to the agent loop's prompt inbox, keep queued user prompts scheduled after an earlier user prompt is blocked at turn start, and keep blocked background-notification turns held so restored notifications do not retry in a loop.

### Patch Changes

- [#6178](https://github.com/MoonshotAI/kimi-code/pull/6178) [`b90ad00`](https://github.com/MoonshotAI/kimi-code/commit/b90ad00eafed6f63812dd40219dd69f86c08ff3d) Thanks [@sailist](https://github.com/sailist)! - Attach local Bash child processes directly to the task output.log file descriptor instead of piping output through the parent process. Foreground commands stream live output by tailing the file with contiguous byte offsets, detached tasks read bounded slices from disk, and the 16 MiB pipe-relay kill limit is replaced by a 5 GiB output file size guard.

- [#6246](https://github.com/MoonshotAI/kimi-code/pull/6246) [`36de7a7`](https://github.com/MoonshotAI/kimi-code/commit/36de7a7d2ffd3417b46d602b7e61721c90bf1f86) Thanks [@sailist](https://github.com/sailist)! - Move request message structure cleanup, tool-call pairing, interrupted tool-result synthesis, and strict structure recovery into the core LLM policy layer, reporting repairs through core notices without emitting new client-facing events.

- [#6087](https://github.com/MoonshotAI/kimi-code/pull/6087) [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81) Thanks [@sailist](https://github.com/sailist)! - Preserve the original order of tool results and following user text when merging consecutive user turns for Gemini, avoiding unnecessary prompt cache breaks.

- [#6286](https://github.com/MoonshotAI/kimi-code/pull/6286) [`011b00a`](https://github.com/MoonshotAI/kimi-code/commit/011b00ae58d2f51e298940785f6d73619727c394) Thanks [@sailist](https://github.com/sailist)! - Collect Google GenAI HTTP response headers on streaming, non-streaming, and error paths and extract `requestId` from the `x-request-id` header.

- [#6257](https://github.com/MoonshotAI/kimi-code/pull/6257) [`482a458`](https://github.com/MoonshotAI/kimi-code/commit/482a458e345d28ec10afff46a0b8e17ede4be088) Thanks [@sailist](https://github.com/sailist)! - Anchor fallback request token estimation on the latest assistant usage and estimate only the messages after it, so interrupted or partial responses no longer re-estimate the entire conversation history.

- [#6273](https://github.com/MoonshotAI/kimi-code/pull/6273) [`a33f335`](https://github.com/MoonshotAI/kimi-code/commit/a33f335924664feb9c9517e3b833d1d05f23cde6) Thanks [@sailist](https://github.com/sailist)! - Keep the root object type on normalized Kimi tool parameter schemas, convert oneOf unions to anyOf, and keep parent types beside anyOf instead of wrapping union constraints in allOf.

- [#6190](https://github.com/MoonshotAI/kimi-code/pull/6190) [`11369d8`](https://github.com/MoonshotAI/kimi-code/commit/11369d8cbfbd065dfc3fac5b6a395d89706405ab) Thanks [@7Sageer](https://github.com/7Sageer)! - Declare the Kimi image policy (extra accepted formats and the inline byte budget) on the Kimi provider definitions instead of matching the provider name in shared media code; accepted formats and limits are unchanged for every provider.

## 0.3.2

### Patch Changes

- [#5977](https://github.com/MoonshotAI/kimi-code/pull/5977) [`2d5b605`](https://github.com/MoonshotAI/kimi-code/commit/2d5b605640d9f395e65ab1cca4cda59fe22239ba) Thanks [@sailist](https://github.com/sailist)! - Read append-only JSONL logs by scanning newline bytes within each chunk so single-line records of tens of megabytes are decoded once in linear time.

- [#6034](https://github.com/MoonshotAI/kimi-code/pull/6034) [`d792685`](https://github.com/MoonshotAI/kimi-code/commit/d7926852e25ef411df53c02bef854582e2424552) Thanks [@sailist](https://github.com/sailist)! - Add an in-memory append-log replica that derives shared projection views on append and reset, and unify the projection definition used by the store and loop packages.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Add first-class quiescence and history holds, startup scheduling gates, and event-driven quiesce-and-close in the core loop actor, route all inputs into the core mailbox, and allow held loops with only pending reminders to quiesce immediately.

- [#6085](https://github.com/MoonshotAI/kimi-code/pull/6085) [`fa87436`](https://github.com/MoonshotAI/kimi-code/commit/fa87436e8a1001c39ee2bf026a81b4c157204d4e) Thanks [@sailist](https://github.com/sailist)! - Allow seeding the next turn's system prompt and tool baseline silently without emitting events, and let the loop take its initial state directly from a restored snapshot.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Prune unanswered tool calls from failed or aborted turns when assembling model request history in the core loop.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Report provider-filtered and maximum-step terminations as failed outcomes in the core loop's turn-ended event.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Converge step-hook terminal outcomes in the core loop and commit turn-ended records through the loop journal, publishing the core turn-ended event at the in-memory commit boundary before disk flush.

- [#6015](https://github.com/MoonshotAI/kimi-code/pull/6015) [`220db5f`](https://github.com/MoonshotAI/kimi-code/commit/220db5fc1d3c7516b6c485dc2cb7862dafeb2b77) Thanks [@RealKai42](https://github.com/RealKai42)! - Run each LLM request attempt on its own abort signal that follows the caller's signal and detaches when the attempt ends, so finished requests no longer leave abort listeners on the caller's signal. Before this, every streamed Google GenAI request kept its response stream and request parameters in memory until the session ended, and every OpenAI and Anthropic request kept a small SDK listener.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Include turn and step identifiers on emitted loop LLM and tool events, and emit a stable identifier for each step.

- [#6044](https://github.com/MoonshotAI/kimi-code/pull/6044) [`b8733af`](https://github.com/MoonshotAI/kimi-code/commit/b8733af81bf07eefbbde58f334eec7ded519f1f0) Thanks [@sailist](https://github.com/sailist)! - Allow acquiring the loop quiescence hold when only passive notifications are parked on a held idle loop, while still rejecting queued user prompts and unheld notify triggers.

- [#5989](https://github.com/MoonshotAI/kimi-code/pull/5989) [`93a518d`](https://github.com/MoonshotAI/kimi-code/commit/93a518d9c492e8fdc5ba708004c8eec11fa1fefc) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove the unused OpenAI error converter `convertOpenAIError`, the tool exchange verifier `verifyToolExchanges`, and the leftover thinking effort hint helper `appendThinkingEffortConfigHint`.

- [#5997](https://github.com/MoonshotAI/kimi-code/pull/5997) [`fb96710`](https://github.com/MoonshotAI/kimi-code/commit/fb9671004f15e994f35cdf56de8f55afd506d261) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove the unused file-backed tool output store `fileOutputStore`.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Retract unannounced turns cancelled in the starting window without emitting turn.ended or consuming a turn id, and replace per-prompt promise bookkeeping with event-derived waitPrompt modes.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - On Windows, atomic writes rename the new file over the old one instead of deleting the old one first, so a concurrent reader no longer finds the file missing. If a reader keeps the file open for more than about a second, the write falls back to deleting the old file first, as before. The file-system utilities also export the replace step on its own, in a variant that reports the error and leaves the old file in place when the retries run out.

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
