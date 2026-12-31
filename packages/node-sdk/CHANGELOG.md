# @moonshot-ai/kimi-code-sdk

## 0.28.0

### Minor Changes

- [#6908](https://github.com/MoonshotAI/kimi-code/pull/6908) [`de9c1c0`](https://github.com/MoonshotAI/kimi-code/commit/de9c1c0a9ba3b12ac467cea7b4d662dbe41204ce) Thanks [@sailist](https://github.com/sailist)! - Add cooperative session takeover negotiation with blocker reasons, optional background-task shutdown, and structured takeover results instead of forced lock eviction.

### Patch Changes

- [#6949](https://github.com/MoonshotAI/kimi-code/pull/6949) [`06ec49c`](https://github.com/MoonshotAI/kimi-code/commit/06ec49c9516ae162d5246cadb246c3825204d707) Thanks [@liruifengv](https://github.com/liruifengv)! - Move post-login model configuration and recovery into the harness while sharing the existing OAuth grant and device identity.

- [#6958](https://github.com/MoonshotAI/kimi-code/pull/6958) [`a405ba7`](https://github.com/MoonshotAI/kimi-code/commit/a405ba7895238502526935c0b6d1fdc37e8a7288) Thanks [@liruifengv](https://github.com/liruifengv)! - Move managed model discovery, registry updates, provider credentials and alias merging from account to the harness provider catalog.

- [#6964](https://github.com/MoonshotAI/kimi-code/pull/6964) [`0b940fa`](https://github.com/MoonshotAI/kimi-code/commit/0b940fae04ba8a6c7e8db824388ccd34ebfac269) Thanks [@liruifengv](https://github.com/liruifengv)! - Centralize service region selection, local inference, endpoint profiles and region cache handling in the harness for shared use across hosts.

- [#6949](https://github.com/MoonshotAI/kimi-code/pull/6949) [`06ec49c`](https://github.com/MoonshotAI/kimi-code/commit/06ec49c9516ae162d5246cadb246c3825204d707) Thanks [@liruifengv](https://github.com/liruifengv)! - Move workspace model updates and sign-out cleanup into the harness while keeping credential changes and guarded writes in the same queue.

- [#7011](https://github.com/MoonshotAI/kimi-code/pull/7011) [`b13492f`](https://github.com/MoonshotAI/kimi-code/commit/b13492fa6b2657d071689b391a25fa94dc8a1f00) Thanks [@RealKai42](https://github.com/RealKai42)! - Accept a UTF-8 byte order mark when reading and updating config files.

- [#7416](https://github.com/MoonshotAI/kimi-code/pull/7416) [`507981a`](https://github.com/MoonshotAI/kimi-code/commit/507981a18d89a346a4f2f24942d9041738528f90) Thanks [@liruifengv](https://github.com/liruifengv)! - Add optional `fold` to model aliases and include `fold` (default `false`) in model catalog items.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Throw `KimiError` with its error code when a request that changes the goal, model, mode, or context of a session is refused, instead of the internal error type.

- [#6216](https://github.com/MoonshotAI/kimi-code/pull/6216) [`424c7f7`](https://github.com/MoonshotAI/kimi-code/commit/424c7f78a62013223852d304081a4524f7953430) Thanks [@KevinWang15](https://github.com/KevinWang15)! - Include the OpenAI decoder fix that prevents duplicate reasoning text when providers return multiple reasoning fields.

- [#7360](https://github.com/MoonshotAI/kimi-code/pull/7360) [`fb475a2`](https://github.com/MoonshotAI/kimi-code/commit/fb475a228d6f83b333fd29678214f2ecd5136bb2) Thanks [@sailist](https://github.com/sailist)! - Pass through native core finish reasons on legacy step completion events and read turn outcome helpers from the wire layer, keeping published SDK event structures compatible.

- [#6909](https://github.com/MoonshotAI/kimi-code/pull/6909) [`ee50c0f`](https://github.com/MoonshotAI/kimi-code/commit/ee50c0ff920dc1a23916f9290bac5241eb5baac0) Thanks [@sailist](https://github.com/sailist)! - Introduce fold-based state reminders with `registerState`, step-boundary hook `order` and `StepStartingEvent.append` for in-step reminder delivery, and `turn.ending` / `Loop.setTools` primitives. Deliver available subagent types through the fold-driven `subagent_roles` `<system-reminder>` instead of the frozen `Agent` tool description, omit per-role tool listings, and retire the `subagents_change` delta notifier while keeping persisted snapshots replayable.

- [#7152](https://github.com/MoonshotAI/kimi-code/pull/7152) [`f4766fb`](https://github.com/MoonshotAI/kimi-code/commit/f4766fbc9585b6fb0117f126ee38796d5ea10211) Thanks [@RealKai42](https://github.com/RealKai42)! - Store inline `data:` images and videos passed to `Session.prompt`, `Session.steer`, `Session.swarm`, and `Session.promptWithSkills` as session media attachments so session journals record `kimi-file://` references instead of base64 payloads. Add `Session.readAttachment(fileId)` to read back stored attachment bytes and metadata, and re-export `mediaExtensionForMime` from the lite entry.

- [#6951](https://github.com/MoonshotAI/kimi-code/pull/6951) [`60e0daf`](https://github.com/MoonshotAI/kimi-code/commit/60e0daf1a29a7a47c5af131db907b5dcda6a5f87) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopen a session after a takeover request closes its read-only copy, so later calls no longer fail with `session.not_found`.

- [#6910](https://github.com/MoonshotAI/kimi-code/pull/6910) [`1ce1359`](https://github.com/MoonshotAI/kimi-code/commit/1ce1359e963be06bd8e2e2f4c8264fffeaf3c7c8) Thanks [@liruifengv](https://github.com/liruifengv)! - Rename `KimiAuthFacade.getTelemetryIdentity` to `resolveIdentity` and return `KimiTokenIdentity | null`.

- [#7152](https://github.com/MoonshotAI/kimi-code/pull/7152) [`f4766fb`](https://github.com/MoonshotAI/kimi-code/commit/f4766fbc9585b6fb0117f126ee38796d5ea10211) Thanks [@RealKai42](https://github.com/RealKai42)! - Read full session journals incrementally during unbounded replay so journals larger than the maximum string length no longer fail to load.

- [#6995](https://github.com/MoonshotAI/kimi-code/pull/6995) [`338f503`](https://github.com/MoonshotAI/kimi-code/commit/338f503b2ac7b41114f2e1f663775d4c0460c668) Thanks [@RealKai42](https://github.com/RealKai42)! - Report the directories that belong only to a session as `sessionAdditionalDirs`, warn with `additional-dirs-missing` about saved ones that no longer exist, and return only project directories from the workspace additional directory query.

- [#6844](https://github.com/MoonshotAI/kimi-code/pull/6844) [`147e744`](https://github.com/MoonshotAI/kimi-code/commit/147e744c0c5d471303087dfcbbc47cb427f68cf3) Thanks [@sailist](https://github.com/sailist)! - `/init` now submits the AGENTS.md generation prompt directly to the main agent as a regular user turn instead of spawning a session-init subagent. The full prompt is echoed as a normal user message (live, on replay, and across session views) and can be undone like a typed prompt. `session.init()` resolves once the prompt is admitted; generation progress and completion are reported on the main agent's turn event stream, and cancelling the session cancels the `/init` turn through the normal turn cancellation path.

- [#7035](https://github.com/MoonshotAI/kimi-code/pull/7035) [`2a5b027`](https://github.com/MoonshotAI/kimi-code/commit/2a5b02784e0e8629d36b47ffbc0682e413797a90) Thanks [@liruifengv](https://github.com/liruifengv)! - Add one engine shutdown sequence and use it from the server, the ACP server and the SDK. The SDK now also waits for pending session metadata writes and releases held session locks on close, and the ACP server waits for MCP OAuth flows to stop before the engine is disposed.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Add `configureDiagnosticLogs` so that a host can turn on the diagnostic log file.

- [#7417](https://github.com/MoonshotAI/kimi-code/pull/7417) [`c2b1be2`](https://github.com/MoonshotAI/kimi-code/commit/c2b1be22914fd048968825fda0b0be2ba06328e2) Thanks [@liruifengv](https://github.com/liruifengv)! - Include separate project and session path lists in warnings about unavailable additional directories.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Start a new session with the agent named in `agentProfile`, and accept `agentFiles` when creating the harness. The per-session `agentFiles` option, which was never applied, is removed.

- [#7328](https://github.com/MoonshotAI/kimi-code/pull/7328) [`41809c2`](https://github.com/MoonshotAI/kimi-code/commit/41809c288684c0936d03cdaeea44fd64834c76ab) Thanks [@RealKai42](https://github.com/RealKai42)! - In VS Code, picking a chat that is already open from History shows the whole conversation. It used to fail with "Session history is unavailable" or leave out the latest turns. A chat that is still answering can be opened in another panel once the answer is complete.

## 0.27.0

### Minor Changes

- [#5739](https://github.com/MoonshotAI/kimi-code/pull/5739) [`661fa2e`](https://github.com/MoonshotAI/kimi-code/commit/661fa2ec4cddc09d287d0a84f2208a6b2de2a744) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add optional `continueIfPaused` and `continueIfBlocked` options to session goal resume so callers can let the runtime start a goal continuation when idle or adopt the running turn.

- [#6455](https://github.com/MoonshotAI/kimi-code/pull/6455) [`716027a`](https://github.com/MoonshotAI/kimi-code/commit/716027a41e8dde6463f6b8bfa42a9769b65dc07f) Thanks [@sailist](https://github.com/sailist)! - Resolve prompt submissions once the prompt is admitted instead of after turn launch. Skill prompt and activation submissions now resolve with a submission receipt carrying `promptId`, `createdAt`, `state`, and `steered` rather than `turnId`, steering receipts likewise omit `turnId`, and skill activation accepts an optional `promptId` option. Because a subagent prompt is admitted without waiting for its turn to start, the parent's `subagent.spawned` / `subagent.started` and task `tool.updated` events now arrive before the subagent's own `turn.prompt` / `turn.started` / `turn.step.started` events.

- [#6472](https://github.com/MoonshotAI/kimi-code/pull/6472) [`5787b63`](https://github.com/MoonshotAI/kimi-code/commit/5787b638d9485ecf2197556c7a46902c934d95aa) Thanks [@liruifengv](https://github.com/liruifengv)! - Expose `providerRegistries` in the config shape and `registry` on providers, and drop a provider registry when `removeProvider` removes its last provider.

- [#5490](https://github.com/MoonshotAI/kimi-code/pull/5490) [`b3866ec`](https://github.com/MoonshotAI/kimi-code/commit/b3866ec20cdc033807ba73f9537c823489c96a24) Thanks [@7Sageer](https://github.com/7Sageer)! - Support `followMain`, `providers`, `rule`, per-model `{ description, effort }` entries, and merge-patch `null` deletion in `SecondaryModelConfig`.

### Patch Changes

- [#6060](https://github.com/MoonshotAI/kimi-code/pull/6060) [`dba7ce9`](https://github.com/MoonshotAI/kimi-code/commit/dba7ce9f40e5fa8217d41b8d89666afc8c5b64be) Thanks [@7Sageer](https://github.com/7Sageer)! - Add opt-in Auto Review for Bash and MCP tool calls that Always Ask would prompt for, with session- and agent-scoped review services, ancestry authorization and call-decision snapshots, fallback to native permission handling when the reviewer is unavailable, and optional `approval_detail` fields and `auto_review.*` events across KAP, SDK, and ACP.

- [#6456](https://github.com/MoonshotAI/kimi-code/pull/6456) [`306a79b`](https://github.com/MoonshotAI/kimi-code/commit/306a79b7c4888244dcbf723a1d36153c2c95fa6f) Thanks [@sailist](https://github.com/sailist)! - Clearing the session context during a running turn now waits for that turn to end, clears the context, and then lets queued prompts run, instead of clearing history under the running turn.

- [#6661](https://github.com/MoonshotAI/kimi-code/pull/6661) [`25bb7ed`](https://github.com/MoonshotAI/kimi-code/commit/25bb7ed9a53562fe45cf722b91e65fb97603a55d) Thanks [@RealKai42](https://github.com/RealKai42)! - Report unknown MCP tool outcomes to the model when replies are lost and preserve automatic recovery for connections closed before a call.

- [#6651](https://github.com/MoonshotAI/kimi-code/pull/6651) [`f7bd4ca`](https://github.com/MoonshotAI/kimi-code/commit/f7bd4cabd7a893093968c4e62e181231d6d7d743) Thanks [@RealKai42](https://github.com/RealKai42)! - Treat MCP response validation errors as protocol failures and stop retrying tool calls that returned malformed results.

- [#6689](https://github.com/MoonshotAI/kimi-code/pull/6689) [`03e730f`](https://github.com/MoonshotAI/kimi-code/commit/03e730fa4d1a8f0760e8eb39e3e07d5699194cd1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add the `git` plugin source kind to plugin summaries.

- [#6743](https://github.com/MoonshotAI/kimi-code/pull/6743) [`393b5fa`](https://github.com/MoonshotAI/kimi-code/commit/393b5fafdccf5789a749674ed7dbc47c9db6f3d0) Thanks [@liruifengv](https://github.com/liruifengv)! - Suppress session-start refreshes for every plugin skill source change batch belonging to one plugin mutation, and only emit the no-active-session-starts reminder when the session previously rendered plugin session-start guidance.

- [#6743](https://github.com/MoonshotAI/kimi-code/pull/6743) [`393b5fa`](https://github.com/MoonshotAI/kimi-code/commit/393b5fafdccf5789a749674ed7dbc47c9db6f3d0) Thanks [@liruifengv](https://github.com/liruifengv)! - Report installation of an already-installed plugin as an update rather than a fresh install, and do not emit plugin-change reminders for plugin updates.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Report a reason when a model provider answers an HTTP error without a usable message. A body that is not JSON now yields the HTML page title or up to 300 characters of its plain text, and an error payload whose message would be empty names the HTTP status, for example `HTTP 502 Bad Gateway`. Google GenAI errors no longer carry whole HTML pages.

- [#6474](https://github.com/MoonshotAI/kimi-code/pull/6474) [`3de2880`](https://github.com/MoonshotAI/kimi-code/commit/3de2880460f989d40fc886e4fe1328a850f96e3b) Thanks [@liruifengv](https://github.com/liruifengv)! - Record a provider removed by `removeProvider` in its provider registry's `exclude` list so refreshes do not bring it back.

- [#6625](https://github.com/MoonshotAI/kimi-code/pull/6625) [`fba05fe`](https://github.com/MoonshotAI/kimi-code/commit/fba05fe11870560d3235453eb4bd5e4d0d66ae06) Thanks [@RealKai42](https://github.com/RealKai42)! - Restore empty tool arguments from older sessions as an empty object when the original argument bytes are absent.

- [#6660](https://github.com/MoonshotAI/kimi-code/pull/6660) [`a053884`](https://github.com/MoonshotAI/kimi-code/commit/a0538842bb5e87affd06fd429de4d79723aff810) Thanks [@RealKai42](https://github.com/RealKai42)! - Settle buffered tool results and follow-up messages before applying a compaction record during session recovery.

- [#6635](https://github.com/MoonshotAI/kimi-code/pull/6635) [`cf2de54`](https://github.com/MoonshotAI/kimi-code/commit/cf2de54873a193d1714114e14b32782d9abb0053) Thanks [@RealKai42](https://github.com/RealKai42)! - Refresh stale sessions before edits, report conflicts with an active writer, and wait for edits to reach storage before confirming them.

- [#6752](https://github.com/MoonshotAI/kimi-code/pull/6752) [`f36086c`](https://github.com/MoonshotAI/kimi-code/commit/f36086cd81b196f75c5afcbee90434342a6716a4) Thanks [@RealKai42](https://github.com/RealKai42)! - Carry the provider's error message, code, and status into the failure of a subagent whose model request is rejected or runs out of retries, so tool results, background task notifications, and `subagent.failed` events no longer contain `[object Object]`. Such foreground subagents now report `stop_reason: provider_error`, and a status-less stream error whose message describes a rate limit requeues its swarm member.

- [#6454](https://github.com/MoonshotAI/kimi-code/pull/6454) [`34f7a9f`](https://github.com/MoonshotAI/kimi-code/commit/34f7a9fd26e1a245bae9da2d07047451fdd0eaf4) Thanks [@sailist](https://github.com/sailist)! - Open a step only for each model-and-tool cycle while appending input messages at turn level inside a single turn lifecycle, record prompts blocked at turn start as payload-only appends so their text never enters the model context or the session log, carry authoritative origin, prompt ids, and converged outcomes on turn start and end events, and run post-turn scheduling outside the durable commit critical section. A prompt blocked by a hook now ends with a paired `turn.started` / `turn.ended` whose outcome is `blocked`, whose error carries the hook reason, and whose `promptIds` name the blocked prompts; KAP turns expose the same ids as an optional `prompt_ids`.

## 0.26.2

### Patch Changes

- [#6697](https://github.com/MoonshotAI/kimi-code/pull/6697) [`70f7d1a`](https://github.com/MoonshotAI/kimi-code/commit/70f7d1a9ae0c83b2eb538b88c39ec7363c1e8931) Thanks [@sailist](https://github.com/sailist)! - Bind the default main-agent profile during agent creation, warm up the startup barrier as soon as the agent scope is assembled, and await agent readiness before admitting prompts so a prompt accepted as a turn is never exposed in the queue while MCP connects.

## 0.26.1

### Patch Changes

- [#6270](https://github.com/MoonshotAI/kimi-code/pull/6270) [`fa8797a`](https://github.com/MoonshotAI/kimi-code/commit/fa8797a2febca0fde56b35b611a60b7e612ba318) Thanks [@sailist](https://github.com/sailist)! - Centralize KAP REST and WebSocket DTO zod schemas into the pure `@moonshot-ai/kap-server/contract` entry point with no Fastify, Node, or engine runtime imports, and derive app-core wire types plus klient and SDK contract parity from that single source without changing the public API contract.

- [#6087](https://github.com/MoonshotAI/kimi-code/pull/6087) [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81) Thanks [@sailist](https://github.com/sailist)! - Stop emitting legacy token-counting events on context clear and import, relying on settled assistant usage for context size reporting.

- [#5854](https://github.com/MoonshotAI/kimi-code/pull/5854) [`7713b03`](https://github.com/MoonshotAI/kimi-code/commit/7713b0319a650553731826f73b997201d68511e9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Bundle the 32 MiB stdio MCP message cap and incremental chunk framing, configurable via `mcp.max_stdio_message_bytes` or `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES`.

- [#6333](https://github.com/MoonshotAI/kimi-code/pull/6333) [`e960295`](https://github.com/MoonshotAI/kimi-code/commit/e960295e7677c4a5d687d2b268a17cd4aa2ccf18) Thanks [@liruifengv](https://github.com/liruifengv)! - Rename the internal workspace package `@moonshot-ai/kimi-code-oauth` (`packages/oauth`) to `@moonshot-ai/kimi-code-account` (`packages/account`) and update workspace dependencies, imports, and bundling references. Exported APIs, subpath exports, and runtime behavior remain unchanged.

- [#6165](https://github.com/MoonshotAI/kimi-code/pull/6165) [`ff9b25f`](https://github.com/MoonshotAI/kimi-code/commit/ff9b25f5c1dd5ddc6a4e639929006139fd2236de) Thanks [@7Sageer](https://github.com/7Sageer)! - Reuse the engine's `[image]` config schema, expose the live `[image]` limit readers on harnesses backed by the in-process engine, export the compression caption prefix from the lite entry, and drop the standalone environment-only image limits class.

- [#6304](https://github.com/MoonshotAI/kimi-code/pull/6304) [`7746f84`](https://github.com/MoonshotAI/kimi-code/commit/7746f84066c5d6bf53b9c0115d4ff1bb1dc916ec) Thanks [@sailist](https://github.com/sailist)! - Add `suggestFilesStream` to stream preview and final file suggestion events, with optional `additionalDirs` for session-less multi-root completion.

- [#6042](https://github.com/MoonshotAI/kimi-code/pull/6042) [`2c38574`](https://github.com/MoonshotAI/kimi-code/commit/2c38574823fff9a42ff54fd27cf0b622f5246818) Thanks [@sailist](https://github.com/sailist)! - Schedule manual compactions at the current turn boundary when the agent is busy instead of rejecting, return the compaction prompt id and whether it started immediately or was scheduled, publish compaction schedule changes on the SDK event stream, and allow cancelling a scheduled compaction through the existing cancellation entry points.

- [#6415](https://github.com/MoonshotAI/kimi-code/pull/6415) [`8480a91`](https://github.com/MoonshotAI/kimi-code/commit/8480a91027e96d0190b00277c9ddf22103897e75) Thanks [@7Sageer](https://github.com/7Sageer)! - Attach the active managed business workspace ID as the `business_id` envelope context field on telemetry events recorded while authenticated to a business workspace. The workspace is resolved from the access token's workspace-scoped `user_id` claim through a local cache of business IDs keyed by that user ID, filled when switching workspaces or by a single workspace lookup on a cache miss; stored OAuth credentials are unchanged.

- [#6416](https://github.com/MoonshotAI/kimi-code/pull/6416) [`b8303b0`](https://github.com/MoonshotAI/kimi-code/commit/b8303b0c02e4855c57e02a8cf348d0aecb800cbe) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the access token's workspace-scoped `user_id` claim as the telemetry payload `user_id` for events recorded while authenticated, falling back to the device-derived ID when logged out; buffered events keep the user ID they were recorded under and are sent in one request per user ID.

- [#6336](https://github.com/MoonshotAI/kimi-code/pull/6336) [`d280977`](https://github.com/MoonshotAI/kimi-code/commit/d280977bbc8442a219a99431624fb9d2432457a0) Thanks [@7Sageer](https://github.com/7Sageer)! - Store lossless original images from every session entry point (media reads including native-resolution `region` crops, pasted and attached prompt images, MCP tool results, localized remote images, and hydrated blobs) and perform all image fitting—including inline `data:` image fallbacks and resends—at request time per delivery channel; `?budget=original` opts `full_resolution` reads out of fitting while enforcing `max(provider inline ceiling, read_byte_budget)` at request time instead of failing the tool call (legacy `?budget=read` and bare `kimi-file://` references use the default per-channel fitting), undecodable or non-recodable images skip compression and fall back to the provider inline byte ceiling regardless of `read_byte_budget`, KAP `/prompts` returns image attachments as `session_media` references without an added compression-caption part, `/skills/{name}:activate` stores attachment originals in session media while keeping its existing response shape, and the separate `media-originals` cache and its internal SDK lite re-exports are removed.

## 0.26.0

### Minor Changes

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Support `session.cancel({ promptId })` to cancel only the named prompt: its running turn when already started, or the prompt before its turn runs. Cancelling a named prompt leaves `/init` running and rejects with `prompt.not_found` once the prompt is unknown or already settled; calling `session.cancel()` without options behaves as before.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Forward `prompt.submitted` and `prompt.aborted` on the SDK session event stream. Both types were already part of the public `Event` union; hosts can now observe when the engine accepts a prompt to follow up an early stop, and settle a prompt cancelled before its turn started.

### Patch Changes

- [#6172](https://github.com/MoonshotAI/kimi-code/pull/6172) [`22052ec`](https://github.com/MoonshotAI/kimi-code/commit/22052ecdc7a4309cc17615c964196e6c69b6b504) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fall back to the default model context window in status events for subagents and side chats whose configured model or provider was removed, while continuing to surface other model configuration errors.

- [#5809](https://github.com/MoonshotAI/kimi-code/pull/5809) [`38b3655`](https://github.com/MoonshotAI/kimi-code/commit/38b3655b6e81b0733357cfa01f0bda170b413a2d) Thanks [@liruifengv](https://github.com/liruifengv)! - Notify the engine after managed login, logout, and workspace switches so identity-bound runtime state refreshes from the current account.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Bundle MCP reconnect backoff that only starts over after a connection has stayed up for 60 seconds.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Bundle stdio MCP cleanup that terminates a disconnected server's process group before a replacement is started.

- [#5922](https://github.com/MoonshotAI/kimi-code/pull/5922) [`8f88a8c`](https://github.com/MoonshotAI/kimi-code/commit/8f88a8c5e407f583bb3ba845416f78ec03eca15d) Thanks [@RealKai42](https://github.com/RealKai42)! - Add `dangerousCommandGuard` to the permission config types: reading config.toml now returns `[permission] dangerous_command_guard`, setting it through the harness config persists across restarts, and a non-boolean value now makes the permission section invalid, as it already was for the engine.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Project legacy SDK and client turn, step, and streaming events from core loop events at the client boundary, retire in-memory turn event translation in the engine, and keep live agent running state accurate when subscribing mid-turn.

- [#5939](https://github.com/MoonshotAI/kimi-code/pull/5939) [`e471088`](https://github.com/MoonshotAI/kimi-code/commit/e471088c15e32792dfa95b73dccc934ba5f81feb) Thanks [@RealKai42](https://github.com/RealKai42)! - Sign-in, sign-out and workspace switching through the harness now read and write config.toml through the engine's config service instead of the SDK's own config schema, so configs the engine accepts no longer make them fail, and sign-out keeps unrelated `[services.*]` entries. They only write the sections the operation changed, and like other engine writes they leave fields bound to environment variables such as `KIMI_WEB_SEARCH_BASE_URL` as they are in the file. The auth facade takes an optional config store; without one it keeps reading and writing the file directly, and it only re-reads config.toml after an operation when a config update callback is set.

- [#5933](https://github.com/MoonshotAI/kimi-code/pull/5933) [`8fffd0e`](https://github.com/MoonshotAI/kimi-code/commit/8fffd0ed92fddbaa511c39d1f27f818c1f2ef7e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Read and write hooks, model `protocol` and `loop_control` in config.toml with the engine's definitions: hooks on the `UserPromptQueued`, `TurnStarted`, `SessionHeartbeat` and `TaskStarted` events and models with `protocol = "google-genai"` are now accepted and listed in plugin info, `loopControl.maxRetriesPerStep` is replaced by `maxAttemptsPerStep`, and the deprecated `max_retries_per_step` and `max_steps_per_run` keys are no longer read as live values or copied to `max_steps_per_turn` when the file is written back.

- [#5955](https://github.com/MoonshotAI/kimi-code/pull/5955) [`e5a18df`](https://github.com/MoonshotAI/kimi-code/commit/e5a18dfbab7d7548e7e05c243ba4300a87d7c9c6) Thanks [@RealKai42](https://github.com/RealKai42)! - Add a workspace-only `@moonshot-ai/kimi-code-sdk/lite` entry that loads without the agent engine. It exports everything the main entry does except the in-process engine harness, the configuration RPC client, the Kimi for Coding provider and the deprecated exports. The main entry re-exports it, so its exports are unchanged.

- [#5917](https://github.com/MoonshotAI/kimi-code/pull/5917) [`20f6d82`](https://github.com/MoonshotAI/kimi-code/commit/20f6d829a009435e8c92382e3d14810b438f992e) Thanks [@RealKai42](https://github.com/RealKai42)! - Define the permission rule schema once in the engine, in a module that does not register a config section on import, and validate config.toml permission rules in the SDK with it instead of a local copy. Accepted values, defaults and validation messages are unchanged.

- [#5906](https://github.com/MoonshotAI/kimi-code/pull/5906) [`7e32763`](https://github.com/MoonshotAI/kimi-code/commit/7e327639985ad4033beabfea0b56c2f4e7738ea2) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop using the `void` operator on values that are not calls: unused bindings take a leading underscore, and reads kept for their effect are assigned to an unused local. No behavior change.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - On Windows, atomic writes rename the new file over the old one instead of deleting the old one first, so a concurrent reader no longer finds the file missing. If a reader keeps the file open for more than about a second, the write falls back to deleting the old file first, as before. The file-system utilities also export the replace step on its own, in a variant that reports the error and leaves the old file in place when the retries run out.

## 0.25.0

### Minor Changes

- [#5657](https://github.com/MoonshotAI/kimi-code/pull/5657) [`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864) Thanks [@RealKai42](https://github.com/RealKai42)! - Add a harness subscription that reports the current config warnings whenever they change, for example after config.toml is edited and reloaded.

- [#5333](https://github.com/MoonshotAI/kimi-code/pull/5333) [`a731006`](https://github.com/MoonshotAI/kimi-code/commit/a731006e0204ffb2aafd5eb5b4f24996fbaaa3d8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Replace single-tier experimental flag defaults with per-surface `experimental` / `beta` / `ga` stages, profile-isolated `[experimental.cli]` / `[experimental.desktop]` config buckets, effect-timing metadata, `getExperimentalBetaState()`, and one-time `KIMI_CODE_EXPERIMENTAL_FLAG=1` startup migration for `tower`; `WaitFor` is no longer enabled by default unless configured via `[experimental.cli] wait_for = true` or `KIMI_CODE_EXPERIMENTAL_WAIT_FOR=1`.

- [#5562](https://github.com/MoonshotAI/kimi-code/pull/5562) [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546) Thanks [@Grapedge](https://github.com/Grapedge)! - Add workspace listing, profile lookup, and silent workspace switching for Kimi Code OAuth accounts.

- [#5617](https://github.com/MoonshotAI/kimi-code/pull/5617) [`5f7f90a`](https://github.com/MoonshotAI/kimi-code/commit/5f7f90a98fe2e5d9ce21f1eabcb96699f26c7b93) Thanks [@RealKai42](https://github.com/RealKai42)! - Resume replay records gain a `turn_ended` variant with the turn id, the end reason and the error of a failed turn, in full replay and in replay limited by `replayTurnLimit`. The replay record type now takes every record that resume passes through unchanged from the engine's definition, so the declared type matches what resume returns; only `message` and `config_updated` keep SDK-specific shapes. Code that handles every replay record type needs a case for `turn_ended`.

- [#5204](https://github.com/MoonshotAI/kimi-code/pull/5204) [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d) Thanks [@Grapedge](https://github.com/Grapedge)! - Answer directory queries as a session started in that directory would see them, and add `resolveSessionPlacement`.

- [#5460](https://github.com/MoonshotAI/kimi-code/pull/5460) [`46beafd`](https://github.com/MoonshotAI/kimi-code/commit/46beafd3da53441749d6d0ceadebad7f75b320e8) Thanks [@RealKai42](https://github.com/RealKai42)! - Add the `turn.step.stream_reset` event to the public event type so clients can discard what a retried model request had already streamed for that step. Clients already received this event at runtime; exhaustive switches over session events now need a case for it.

- [#5292](https://github.com/MoonshotAI/kimi-code/pull/5292) [`8286e8f`](https://github.com/MoonshotAI/kimi-code/commit/8286e8f626bf56d5d56adec1e76f8a1cfb698b73) Thanks [@Grapedge](https://github.com/Grapedge)! - Add Git worktree APIs, project-scoped session listing, and the project directory on session summaries.

- [#5646](https://github.com/MoonshotAI/kimi-code/pull/5646) [`9304e3b`](https://github.com/MoonshotAI/kimi-code/commit/9304e3b26dc67cecbcdccc5c6af584f26713cf4c) Thanks [@Grapedge](https://github.com/Grapedge)! - Add session relocation support on the harness and session client to move an existing local session to another working directory in the same project.

### Patch Changes

- [#5785](https://github.com/MoonshotAI/kimi-code/pull/5785) [`83fa756`](https://github.com/MoonshotAI/kimi-code/commit/83fa7566e55579a8b2978390fcbbe86aa62bbcac) Thanks [@sailist](https://github.com/sailist)! - Write config.toml updates through format-preserving local edits during login and logout instead of re-serializing the entire file.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Bundle the 30-second FetchURL execution timeout across provider fallback and response body handling.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Bundle guarded direct HTTPS FetchURL connections that tolerate unreachable dual-stack candidates without process crashes.

- [#5599](https://github.com/MoonshotAI/kimi-code/pull/5599) [`a271189`](https://github.com/MoonshotAI/kimi-code/commit/a27118918d9d170bf7b003d5a5dc058a0518d5e8) Thanks [@sailist](https://github.com/sailist)! - Keep withdrawn prompts out of turn-input matching and pair legacy steered follow-ups with their original messages before normalization for restoration, replay, and turn-based forks.

- [#5762](https://github.com/MoonshotAI/kimi-code/pull/5762) [`8b154cb`](https://github.com/MoonshotAI/kimi-code/commit/8b154cb6b06f007eb41cf072f0e6c853db3d6858) Thanks [@sailist](https://github.com/sailist)! - Include organization-managed policy fallback notices in session warnings after resuming a session.

- [#5555](https://github.com/MoonshotAI/kimi-code/pull/5555) [`25b3431`](https://github.com/MoonshotAI/kimi-code/commit/25b343109e15acaadcbc3df2457f6071ad2a3264) Thanks [@sailist](https://github.com/sailist)! - Bundle the session-scoped MCP source management with per-source toggles, partial project disable overrides, and ref-counted shared connections across sessions in the same project, and keep unpersisted `addSessionMcpServer` and explicit-config `reconnectMcpServer` upserts scoped to their own session instead of leaking into sibling sessions of the same directory.

- [#5433](https://github.com/MoonshotAI/kimi-code/pull/5433) [`357a311`](https://github.com/MoonshotAI/kimi-code/commit/357a3118c5cebea4991fa4c6beb4d6db251499e5) Thanks [@sailist](https://github.com/sailist)! - Bundle deferred-by-default MCP tools, the configurable 2000ms initial MCP discovery wait budget (`[mcp] startup_wait_ms`) that keeps slow-starting stdio processes alive up to their 30000ms startup timeout, and manual-only recovery for failed initial stdio startups.

- [#5206](https://github.com/MoonshotAI/kimi-code/pull/5206) [`c6dec96`](https://github.com/MoonshotAI/kimi-code/commit/c6dec96ae1713925ba8d02b09f1ecdb21c9d2cab) Thanks [@Grapedge](https://github.com/Grapedge)! - Rename the Workspace concept in code to Project; on-disk formats, KAP fields and behavior are unchanged.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Provider config now includes an optional `displayName`, read from and written to `display_name` in config.toml.

- [#5649](https://github.com/MoonshotAI/kimi-code/pull/5649) [`da8bdbb`](https://github.com/MoonshotAI/kimi-code/commit/da8bdbb8a5ed87ec011ecac1e36803477a92a2da) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the Auto Review event types, approval review detail types and title formatter, and denial details in ACP approval prompts.

- [#5709](https://github.com/MoonshotAI/kimi-code/pull/5709) [`6173962`](https://github.com/MoonshotAI/kimi-code/commit/617396220423ccb1a3ef538567725f47be7075da) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Include `experimental_beta` on `session_started` telemetry across engine and harness session openers to record whether the host profile's Beta master switch is active.

- [#5638](https://github.com/MoonshotAI/kimi-code/pull/5638) [`1f2f714`](https://github.com/MoonshotAI/kimi-code/commit/1f2f71446afd323119650e99b5466aaa29bc0ebb) Thanks [@sailist](https://github.com/sailist)! - Bundle the frozen session tool baseline so MCP tools discovered after startup are announced in reminders only and no longer invalidate the prompt cache prefix for models without dynamic tool loading.

## 0.24.0

### Minor Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the experimental `fork` parameter that let `Agent` and `AgentSwarm` start subagents with the caller's conversation history.

### Patch Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Start MCP servers only for sessions and MCP listings, not for other workspace queries.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Retry when a provider returns an invalid tool call.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically reclaim session locks recorded under a different hostname. Shared state directories no longer protect live holders across machines or containers.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the `model` parameter static in subagent tool schemas, deliver available subagent models via `<system-reminder>` messages instead of tool descriptions, and reject invalid or resume-time `model` arguments with explicit errors.

## 0.23.2

### Patch Changes

- [#4982](https://github.com/MoonshotAI/kimi-code/pull/4982) [`9d7f9af`](https://github.com/MoonshotAI/kimi-code/commit/9d7f9af9fba7d1282873a31ec8486f9ea956c591) Thanks [@sailist](https://github.com/sailist)! - 修复了若干已知的问题。

## 0.23.1

### Patch Changes

- [#4427](https://github.com/MoonshotAI/kimi-code/pull/4427) [`1c259c8`](https://github.com/MoonshotAI/kimi-code/commit/1c259c8d35ff648ce8aa3f77169d9887e2a16384) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Allow `primary` as an ordinary `[secondary_model]` model alias and remove the reserved `PRIMARY_SUBAGENT_MODEL_CHOICE` SDK export; Tower reviewers now use the pool default instead of the primary model and no longer accept the special `model: "primary"` escape hatch, so primary-model reviews require explicitly selecting a pool alias for the primary model or setting it as `default_model` for all spawns.

## 0.23.0

### Minor Changes

- [#4525](https://github.com/MoonshotAI/kimi-code/pull/4525) [`8019337`](https://github.com/MoonshotAI/kimi-code/commit/80193374ebb47973a97d21d0b4ce4c27128eee82) Thanks [@liruifengv](https://github.com/liruifengv)! - Add structured plugin marketplace installs and marketplace helpers to the SDK.

## 0.22.0

### Minor Changes

- [#4347](https://github.com/MoonshotAI/kimi-code/pull/4347) [`b3c6e0a`](https://github.com/MoonshotAI/kimi-code/commit/b3c6e0a75a3b1716a360a75eed7194be9b97c176) Thanks [@Grapedge](https://github.com/Grapedge)! - Expose agent IDs in approval and question requests.

## 0.21.1

### Patch Changes

- [#4242](https://github.com/MoonshotAI/kimi-code/pull/4242) [`c1459a6`](https://github.com/MoonshotAI/kimi-code/commit/c1459a61845056832b85a0a220ee11a2bc5132f8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Run hooks such as `PreToolUse` and `Stop` in the session's project directory, as documented, instead of the directory the server was started from.

## 0.21.0

### Minor Changes

- [#4184](https://github.com/MoonshotAI/kimi-code/pull/4184) [`cbd7540`](https://github.com/MoonshotAI/kimi-code/commit/cbd754049a114ee36d1b27675c82819e4963c692) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the `kaos` / `persistenceKaos` session options and the `createSessionWithKaos` / `resumeSessionWithKaos` client methods, which were already ignored at runtime.

- [#4156](https://github.com/MoonshotAI/kimi-code/pull/4156) [`e5b4b88`](https://github.com/MoonshotAI/kimi-code/commit/e5b4b88ba93d5a27aa9a36cf847eed4f1aa39c48) Thanks [@Grapedge](https://github.com/Grapedge)! - Add cumulative main-agent user-turn counts to session recovery snapshots.

## 0.20.0

### Minor Changes

- [#3453](https://github.com/MoonshotAI/kimi-code/pull/3453) [`411572e`](https://github.com/MoonshotAI/kimi-code/commit/411572e166edee8581ba9c5a7f1bbf6c8b405606) Thanks [@Grapedge](https://github.com/Grapedge)! - Add `suggestFiles(workDir, { query, limit })` to `KimiHarness`: session-less fuzzy file suggestions from the agent-core-v2 workspace fs service, `undefined` on the v1 engine.

## 0.19.2

### Patch Changes

- [#3098](https://github.com/MoonshotAI/kimi-code/pull/3098) [`75550c5`](https://github.com/MoonshotAI/kimi-code/commit/75550c5686cb867c0cb34bc515997d5e6305fc94) Thanks [@LCZcn96](https://github.com/LCZcn96)! - Restore live context-window usage updates after switching to the v2 engine.

- [#3002](https://github.com/MoonshotAI/kimi-code/pull/3002) [`d723cc4`](https://github.com/MoonshotAI/kimi-code/commit/d723cc47ee43e5ca3c3c4ec2473f205d44acede2) Thanks [@7Sageer](https://github.com/7Sageer)! - Add an optional `cwd` parameter to the global MCP management methods; `verify: false` on the global MCP authorization-status listing now returns a fully offline classification instead of behaving like an omitted `verify`.

## 0.19.1

### Patch Changes

- [#2862](https://github.com/MoonshotAI/kimi-code/pull/2862) [`3d77620`](https://github.com/MoonshotAI/kimi-code/commit/3d7762003a4a35cbeb8571d471c6898a006152e6) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an optional region parameter to the auth login API for selecting the OAuth login endpoint (.com or .ai deployment).

## 0.19.0

### Minor Changes

- [#2593](https://github.com/MoonshotAI/kimi-code/pull/2593) [`d833a1a`](https://github.com/MoonshotAI/kimi-code/commit/d833a1a893c4d69d96af542f40557442992085e0) Thanks [@7Sageer](https://github.com/7Sageer)! - Daemon file references no longer persist a materialization path; the display path is derived from the session media store at read time.

- [#2934](https://github.com/MoonshotAI/kimi-code/pull/2934) [`61591bc`](https://github.com/MoonshotAI/kimi-code/commit/61591bce09f4467aa1664cb8ecb6aa6904b7accd) Thanks [@chengluyu](https://github.com/chengluyu)! - Add `session.promptWithSkills(input, skills)` to submit one prompt with multiple skill activations in a single turn (v2 engine only).

- [#2593](https://github.com/MoonshotAI/kimi-code/pull/2593) [`d833a1a`](https://github.com/MoonshotAI/kimi-code/commit/d833a1a893c4d69d96af542f40557442992085e0) Thanks [@7Sageer](https://github.com/7Sageer)! - Add `uploadFile` for uploading media and referencing it from prompts, and an optional `promptId` on prompt submissions. Both require the v2 harness.

- [#3026](https://github.com/MoonshotAI/kimi-code/pull/3026) [`13857f3`](https://github.com/MoonshotAI/kimi-code/commit/13857f383200881aa77dc972a8963ba421eeb2b6) Thanks [@bj456736](https://github.com/bj456736)! - Unify the MCP management surface behind a source-tagged registry, covering plugin-declared servers in `listMcpServers` and adding `getMcpServer`, `testMcpServerConfig`, runtime `addMcpServer`, `inspectAppMcpServers`, and an `oauth-expired` auth state.

## 0.18.0

### Minor Changes

- [#2351](https://github.com/MoonshotAI/kimi-code/pull/2351) [`6be2697`](https://github.com/MoonshotAI/kimi-code/commit/6be26978b123bacf1c5ebce52bbeb6f7b7ff0629) Thanks [@7Sageer](https://github.com/7Sageer)! - Add `generateSessionTitle` (v2 engine) for managed AI session titles: optional `force` regeneration over generated/custom titles and selectable conversation excerpts (`user_prompts` / `first_turn` / `digest`). Gated by the experimental `auto_session_title` flag and a managed OAuth login.

### Patch Changes

- [#2916](https://github.com/MoonshotAI/kimi-code/pull/2916) [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797) Thanks [@Grapedge](https://github.com/Grapedge)! - Cascade turn cancellation to the session-level /init run in the v2-backed client.

- [#2916](https://github.com/MoonshotAI/kimi-code/pull/2916) [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797) Thanks [@Grapedge](https://github.com/Grapedge)! - Implement session deletion in the v2-backed client.

- [#2916](https://github.com/MoonshotAI/kimi-code/pull/2916) [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797) Thanks [@Grapedge](https://github.com/Grapedge)! - Support forking a session from a specific turn in the v2-backed client, and reject forking a live session while its turn is running.

## 0.17.0

### Minor Changes

- [#2700](https://github.com/MoonshotAI/kimi-code/pull/2700) [`c9bfe8b`](https://github.com/MoonshotAI/kimi-code/commit/c9bfe8b2c8314ba4ef8806fb3b92ac654c1d1860) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the secondary-model session API `Session.applyPersistedSecondaryModel`; subagent model selection is configured via `[secondary_model]` in config.toml instead. The `SECONDARY_DERIVED_MODEL_ALIAS` export stays (the v1 engine still synthesizes the entry at runtime, so hosts keep filtering it out of model pickers), and the SDK now also exports `PRIMARY_SUBAGENT_MODEL_CHOICE`, the v2 subagent model pool's reserved `primary` key.

### Patch Changes

- [#2843](https://github.com/MoonshotAI/kimi-code/pull/2843) [`c212ae9`](https://github.com/MoonshotAI/kimi-code/commit/c212ae9715371c0d7939c15e664acbe0d7cf7fc3) Thanks [@sailist](https://github.com/sailist)! - Show project MCP launch targets in the workspace trust prompt, default to declining trust, and resolve fd and stty binaries to absolute paths so untrusted workspaces cannot plant bare-name executables before confirmation.

  `@moonshot-ai/kimi-code-sdk` contract change: `WorkspaceTrustInfo.gatedMcpServers` now carries structured `WorkspaceTrustMcpServerInfo` records (`name`, `transport`, and `command`/`args`/`cwd` or `url`) instead of plain strings, so SDK consumers rendering a trust prompt can show the full launch target.

## 0.16.0

### Minor Changes

- [#2826](https://github.com/MoonshotAI/kimi-code/pull/2826) [`3c9e3b2`](https://github.com/MoonshotAI/kimi-code/commit/3c9e3b297cf5286c761159c1b4d642c478fd394d) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `listSessionsPage` for keyset-paged session listing (`limit` / `before`, returns `nextCursor`). The v2 engine pages through the session index; the v1 engine keeps answering with a single full page.

### Patch Changes

- [#2731](https://github.com/MoonshotAI/kimi-code/pull/2731) [`437a1b8`](https://github.com/MoonshotAI/kimi-code/commit/437a1b8ba1b7e0f6662bdadc669564fdc58c3f5a) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Detect MCP servers that require OAuth without needing `auth: "oauth"` in the config.

- [#2706](https://github.com/MoonshotAI/kimi-code/pull/2706) [`0b2e803`](https://github.com/MoonshotAI/kimi-code/commit/0b2e803d5e71afaab45212bb2ee6117ecbf8bbc9) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Expose persisted MCP authorization status without starting an OAuth flow.

## 0.15.3

### Patch Changes

- [#2666](https://github.com/MoonshotAI/kimi-code/pull/2666) [`335588e`](https://github.com/MoonshotAI/kimi-code/commit/335588e2594a61a767ce258b34b4049a32b18fe5) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Session listings keep how the last turn ended (completed, cancelled, or failed) across server restarts, so clients can mark previously failed sessions before they are opened.

- [#2679](https://github.com/MoonshotAI/kimi-code/pull/2679) [`7b2784b`](https://github.com/MoonshotAI/kimi-code/commit/7b2784b9b7bf4749058da48923ecbbc8019eb7af) Thanks [@liruifengv](https://github.com/liruifengv)! - Subagent lifecycle events and background task info now carry the subagent's bound model and thinking effort.

## 0.15.2

### Patch Changes

- [#2601](https://github.com/MoonshotAI/kimi-code/pull/2601) [`75fe068`](https://github.com/MoonshotAI/kimi-code/commit/75fe068a01261ff6b34f176530b338ec6a24918e) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix built-in capability availability and installed status in `/plugins`, preserve legacy WebBridge skills as backups during updates, and prevent Computer Use updates from duplicating or disconnecting MCP servers.

## 0.15.1

### Patch Changes

- [#2567](https://github.com/MoonshotAI/kimi-code/pull/2567) [`98ef0f0`](https://github.com/MoonshotAI/kimi-code/commit/98ef0f0b2ffaef84903b9c116ada0eeb4c8e9a6c) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix v1 replay ignoring v2 `profile.bind` records, which made sessions resumed from CLI-created wires lose their tool allowlist and send requests without `tools`.

## 0.15.0

### Minor Changes

- [#2382](https://github.com/MoonshotAI/kimi-code/pull/2382) [`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Rename `userAgentProduct` to `productName` and require `platform` in the host identity options exposed by the SDK.

## 0.14.0

### Minor Changes

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Add global tool gating to constrain which tools agents may use, with a per-session override (v2 engine only).

### Patch Changes

- [#2030](https://github.com/MoonshotAI/kimi-code/pull/2030) [`ec88d35`](https://github.com/MoonshotAI/kimi-code/commit/ec88d352e8f4dc5e8ffd1212f016138458f69893) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix catalog-imported Claude models being wrongly locked into always-on thinking, and stop offering a misleading thinking Off option for models that cannot truly disable reasoning (such as Gemini 3). Also normalizes configured thinking effort values and unifies context-usage reporting.

- [#2015](https://github.com/MoonshotAI/kimi-code/pull/2015) [`b5efba7`](https://github.com/MoonshotAI/kimi-code/commit/b5efba7abcaf4041f81ec520097a61e6546e8c50) Thanks [@RealKai42](https://github.com/RealKai42)! - Import many more providers from the models.dev catalog: vendor SDKs like xai and openrouter now import instead of being refused (with a "guessed" note), deprecated and alpha models are filtered out, per-model gateway protocol and endpoint overrides are honored, and context limits are correct (input limit for compaction, total window for completion). Imports lacking a usable endpoint now ask for one via `--base-url` or a prompt.

- [#1976](https://github.com/MoonshotAI/kimi-code/pull/1976) [`e458323`](https://github.com/MoonshotAI/kimi-code/commit/e45832398d0d9cad98dbad1cbf1e5b103a20aace) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve TUI performance and resume speed for long-running sessions.

## 0.13.4

### Patch Changes

- [#1769](https://github.com/MoonshotAI/kimi-code/pull/1769) [`d1ca65e`](https://github.com/MoonshotAI/kimi-code/commit/d1ca65e1de189617e9edbc54010e62d472a1de3d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support in-process editor hosts with session lifecycle, context, MCP configuration, and cross-platform session storage APIs.

## 0.13.3

### Patch Changes

- [#1488](https://github.com/MoonshotAI/kimi-code/pull/1488) [`7bd29ab`](https://github.com/MoonshotAI/kimi-code/commit/7bd29ab0117a1c15691404f411fd67f511bbb897) Thanks [@starquakee](https://github.com/starquakee)! - Rename the dynamic tool loading model capability from `select_tools` to `dynamically_loaded_tools`.

## 0.13.2

### Patch Changes

- [#1501](https://github.com/MoonshotAI/kimi-code/pull/1501) [`b91099e`](https://github.com/MoonshotAI/kimi-code/commit/b91099ed7a2590d1afa4d6e3675671da52b7661c) Thanks [@liruifengv](https://github.com/liruifengv)! - Display Extra Usage (fuel pack) balance in `/usage` and `/status` commands.

## 0.13.1

### Patch Changes

- [#1460](https://github.com/MoonshotAI/kimi-code/pull/1460) [`474ce28`](https://github.com/MoonshotAI/kimi-code/commit/474ce289dd39aa42d1a77a9a2e15531aee49aa15) Thanks [@RealKai42](https://github.com/RealKai42)! - Raise the image downscale cap from 2000px to 3000px, and fix swapped width/height for EXIF-rotated (portrait) photos in compression captions and media read notes so region readback coordinates map correctly.

## 0.13.0

### Minor Changes

- [#1369](https://github.com/MoonshotAI/kimi-code/pull/1369) [`f0896a5`](https://github.com/MoonshotAI/kimi-code/commit/f0896a53b01f7e5b9bf5b8f93d2cd7387d765f07) Thanks [@starquakee](https://github.com/starquakee)! - Add experimental progressive tool disclosure (`select_tools`). When the `tool-select` experimental flag is on and the active model declares the `select_tools` capability, MCP tool schemas stay out of the request's top-level `tools[]` (preserving the provider prompt cache); the model loads tools on demand by exact name via the new built-in `select_tools` tool, guided by `<tools_added>/<tools_removed>` announcements. Off by default and inert on models without the capability — behavior is unchanged until a supporting model is catalogued. The SDK additionally maps the `select_tools` capability when building model aliases from a catalog and reports the new flag through `getExperimentalFeatures()`.

## 0.12.1

### Patch Changes

- [#1349](https://github.com/MoonshotAI/kimi-code/pull/1349) [`e9db9ca`](https://github.com/MoonshotAI/kimi-code/commit/e9db9cafcf7a0d26122b2cac247d866d7724fd7a) - Record model response ids in session wire logs to make individual model requests easier to trace.

## 0.12.0

### Minor Changes

- [#1243](https://github.com/MoonshotAI/kimi-code/pull/1243) [`ace7901`](https://github.com/MoonshotAI/kimi-code/commit/ace79010669d19ad175bc25443b6efb41ca2e2ac) - Automatically compress oversized images before they reach the model. Whatever the source — pasted into the CLI, uploaded from the web/desktop client, sent over ACP, read via `ReadMediaFile`, or returned by an MCP tool — images are downsampled (longest edge ≤ 2000px) and re-encoded to fit a per-image byte budget, cutting vision-token cost and avoiding provider image-size errors. Screenshots stay lossless PNG and only degrade to JPEG when the byte budget cannot otherwise be met. Compression runs as an input-stage step at each ingestion point (while the content part is built), and guards against decompression bombs by skipping absurdly large pixel/byte payloads before decoding. Best-effort: if it fails for any reason the original image is sent unchanged.

## 0.11.0

### Minor Changes

- [#1132](https://github.com/MoonshotAI/kimi-code/pull/1132) [`108299b`](https://github.com/MoonshotAI/kimi-code/commit/108299be3cdffc31a23f64efd3ff5ba50976b412) - Refactor the thinking effort system

## 0.10.1

### Patch Changes

- [#1120](https://github.com/MoonshotAI/kimi-code/pull/1120) [`e736349`](https://github.com/MoonshotAI/kimi-code/commit/e736349a7c8ff55b73e05cc0192dfaf0114745fa) - Add optional feedback attachments for diagnostic logs and codebase context.

## 0.10.0

### Minor Changes

- [#812](https://github.com/MoonshotAI/kimi-code/pull/812) [`c0eeca2`](https://github.com/MoonshotAI/kimi-code/commit/c0eeca24692edd736eecd3c2541d7566bac9f80f) - Added the ability to add extra workspace directories:

  - Use the `/add-dir <path>` command to add extra working directories to the current session, or remember them for the project.
  - Use `kimi --add-dir <path>` to add them on startup.
  - Project-level local config is now managed in `.kimi-code/local.toml`; we recommend adding it to your `.gitignore`.

### Patch Changes

- [#821](https://github.com/MoonshotAI/kimi-code/pull/821) [`ba64072`](https://github.com/MoonshotAI/kimi-code/commit/ba64072559c1e9bb3447ede39991ac2e8bdb7645) - Allow long-running foreground commands and subagents to be moved into background tasks with Ctrl+B, and inspect them via the `/tasks` panel.

## 0.9.4

### Patch Changes

- [#838](https://github.com/MoonshotAI/kimi-code/pull/838) [`843a731`](https://github.com/MoonshotAI/kimi-code/commit/843a731097fc18b2e41ab0405b5fbcb6149ba55c) - Show the underlying connection error when OAuth token refresh fails after internal retries, instead of prompting for login. Token refresh failures are no longer re-retried at the agent loop level.

- [#625](https://github.com/MoonshotAI/kimi-code/pull/625) [`9a8fea5`](https://github.com/MoonshotAI/kimi-code/commit/9a8fea5c85177cd887896108c05ba9e174f28250) - Add host-side config helpers `loadRuntimeConfigSafe` and `resolveConfigPath` for inspecting config without spinning up a full KimiCore.

## 0.9.3

### Patch Changes

- [#689](https://github.com/MoonshotAI/kimi-code/pull/689) [`8d251f8`](https://github.com/MoonshotAI/kimi-code/commit/8d251f8ab44ead65f6c1bb264980ee7d075142ad) - Drop invalid config.toml sections with a warning instead of failing to start.

## 0.9.2

### Patch Changes

- [#648](https://github.com/MoonshotAI/kimi-code/pull/648) [`54302ad`](https://github.com/MoonshotAI/kimi-code/commit/54302ad612294056a47ada74b76737f2284861b5) - Prevent overlapping interactive agent requests from using the wrong active agent.

## 0.9.1

### Patch Changes

- [#591](https://github.com/MoonshotAI/kimi-code/pull/591) [`e48234a`](https://github.com/MoonshotAI/kimi-code/commit/e48234af576e41e630736450c66b690226707bc3) - Fix Windows builds and development launches that could fail when package binaries resolve to command shims.

## 0.9.0

### Minor Changes

- [#487](https://github.com/MoonshotAI/kimi-code/pull/487) [`4d11394`](https://github.com/MoonshotAI/kimi-code/commit/4d113949c8e906c20c7188817926f44786653923) - Honor the standard `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` environment variables, including SOCKS proxies, for all outbound traffic.

- [#424](https://github.com/MoonshotAI/kimi-code/pull/424) [`72c4b0a`](https://github.com/MoonshotAI/kimi-code/commit/72c4b0adaa6ae0466875cd8e4066c42456195f21) - Add the `/swarm` command for running agent swarms with live progress and rate-limit-aware retries.

### Patch Changes

- [#395](https://github.com/MoonshotAI/kimi-code/pull/395) [`879a7ee`](https://github.com/MoonshotAI/kimi-code/commit/879a7eeb33a8bedf18779d74a00d78369dae3db5) - Fix ACP slash skill routing, bootstrap context reads, file and permission edge cases, subagent event handling, and stale-file edit messaging.

- [#552](https://github.com/MoonshotAI/kimi-code/pull/552) [`db82e33`](https://github.com/MoonshotAI/kimi-code/commit/db82e33a20fd1ec204672df4ba5bc38800ce8dea) - Fix goal resume behavior by restoring goal state from agent records.

## 0.8.0

### Minor Changes

- [#420](https://github.com/MoonshotAI/kimi-code/pull/420) [`86a42a2`](https://github.com/MoonshotAI/kimi-code/commit/86a42a26a1e01f1748a937031fa76ebeaa1e28a8) - Add persistent experimental feature toggles and a TUI panel that applies confirmed changes by reloading the current session.

- [#383](https://github.com/MoonshotAI/kimi-code/pull/383) [`15d71b5`](https://github.com/MoonshotAI/kimi-code/commit/15d71b5130d949c35d9dc2641e807e08d72dce48) - Add /reload to reload the current session and apply updated config files, plus /reload-tui to reload only TUI preferences.

- [#431](https://github.com/MoonshotAI/kimi-code/pull/431) [`6a4e4c7`](https://github.com/MoonshotAI/kimi-code/commit/6a4e4c75d4bf6db3fefbb5c115d7a7c324bcae16) - Add a doctor command for validating Kimi Code configuration files.

### Patch Changes

- [#399](https://github.com/MoonshotAI/kimi-code/pull/399) [`232ed87`](https://github.com/MoonshotAI/kimi-code/commit/232ed874d41de777e6ff9c539ac22d830d0b5c3a) - Keep managed OAuth credentials scoped to their configured authentication and API endpoints.

- [#430](https://github.com/MoonshotAI/kimi-code/pull/430) [`be0da5f`](https://github.com/MoonshotAI/kimi-code/commit/be0da5ff39641e117d60045a43a7d5d2e0b85b75) - Fail early when Git Bash is missing on Windows before starting CLI sessions.

## 0.7.0

### Minor Changes

- [#338](https://github.com/MoonshotAI/kimi-code/pull/338) [`ba7dd73`](https://github.com/MoonshotAI/kimi-code/commit/ba7dd736a3b295b2a29c229a944208c232d51458) - Add `/btw` for side-channel conversations without steering the active main turn.

- [#339](https://github.com/MoonshotAI/kimi-code/pull/339) [`a6b16ce`](https://github.com/MoonshotAI/kimi-code/commit/a6b16ce6b4bdc20ed33888975c7da7ff1919e22f) - Allow SDK runtime creation to use a separate RPC client while preserving local CLI startup.

## 0.6.0

### Minor Changes

- [#270](https://github.com/MoonshotAI/kimi-code/pull/270) [`ac37d74`](https://github.com/MoonshotAI/kimi-code/commit/ac37d7448458fdb73fbe00e35856dcf44a13f734) - Add experimental goal mode for longer tasks that need more than one turn. Turn it on with `KIMI_CODE_EXPERIMENTAL_GOAL_COMMAND=1` before you start Kimi.

  Use `/goal <objective>` in the TUI when you want Kimi to keep working on one task across turns. For example:

  ```text
  /goal Fix the failing checkout test
  ```

  Kimi shows the goal in the TUI and keeps progress visible while it works. Use `/goal status`, `/goal pause`, `/goal resume`, `/goal cancel`, and `/goal replace <objective>` to manage the goal. This feature is still experimental. Try it and tell us what would make it more useful.

- [#315](https://github.com/MoonshotAI/kimi-code/pull/315) [`191059d`](https://github.com/MoonshotAI/kimi-code/commit/191059d40049d3bfd07661ac03bb961eac1407f7) - Add background structured questions so agents can continue while waiting for user answers.

### Patch Changes

- [#145](https://github.com/MoonshotAI/kimi-code/pull/145) [`d912053`](https://github.com/MoonshotAI/kimi-code/commit/d912053b0d3983f4e67450c347616086cfbd1fe7) - Fix Git Bash path detection on Windows by also searching `usr\bin\bash.exe` locations, which is where bash lives in many Git for Windows installations where `bin\bash.exe` does not exist.

## 0.5.0

### Minor Changes

- [#204](https://github.com/MoonshotAI/kimi-code/pull/204) [`ee69d0a`](https://github.com/MoonshotAI/kimi-code/commit/ee69d0ac29f56bde4957c14767d7ca436697d9cf) - Render scheduled reminders distinctly in the TUI, expose cron fired events to SDK clients, and report cron fire times with local timezone offsets.

## 0.4.0

### Minor Changes

- [#221](https://github.com/MoonshotAI/kimi-code/pull/221) [`bab2da7`](https://github.com/MoonshotAI/kimi-code/commit/bab2da7b1c785d6deba25decb1411f8f5a70de8c) - Install plugins directly from GitHub repository URLs, and surface each install's origin and trust level (kimi-official, curated, third-party) in the plugin manager.

- [#118](https://github.com/MoonshotAI/kimi-code/pull/118) [`8913440`](https://github.com/MoonshotAI/kimi-code/commit/891344054111a05171963cfa524ef749c2855321) - Support querying sessions by sessionId or workDir in listSessions, and show a helpful cd command when resuming a session from a different working directory.

### Patch Changes

- [#221](https://github.com/MoonshotAI/kimi-code/pull/221) [`bab2da7`](https://github.com/MoonshotAI/kimi-code/commit/bab2da7b1c785d6deba25decb1411f8f5a70de8c) - Restrict plugin trust badges to Kimi-hosted plugin CDN URL patterns.

## 0.3.0

### Minor Changes

- [#119](https://github.com/MoonshotAI/kimi-code/pull/119) [`ebf6e81`](https://github.com/MoonshotAI/kimi-code/commit/ebf6e8181ea20a0fcf6a609195ccf5b6cc2a665a) - Add user-global plugin installation, interactive plugin management, plugin-provided skills, and plugin-owned MCP servers.

- [#113](https://github.com/MoonshotAI/kimi-code/pull/113) [`028d069`](https://github.com/MoonshotAI/kimi-code/commit/028d069b12d8377c5c307b94f11f02233d9c0a26) - Add `/export-md` slash command to export the current session as a Markdown file.

### Patch Changes

- [#105](https://github.com/MoonshotAI/kimi-code/pull/105) [`d599183`](https://github.com/MoonshotAI/kimi-code/commit/d599183c8eccea813d7aa5ddd974e72139cbb63c) - Enhance `kimi export` to include more diagnostic information in the manifest.

## 0.2.1

### Patch Changes

- [#70](https://github.com/MoonshotAI/kimi-code/pull/70) [`d95b013`](https://github.com/MoonshotAI/kimi-code/commit/d95b01342a7921f0863ceb37abad7984d0245509) - Preserve catalog-declared interleaved reasoning fields for OpenAI-compatible models configured through `/connect`.

## 0.2.0

### Minor Changes

- [#30](https://github.com/MoonshotAI/kimi-code/pull/30) [`a200a29`](https://github.com/MoonshotAI/kimi-code/commit/a200a297ac8986ec4baa8d2cdc881ef71bc3abfc) - Add a `/connect` command that configures a provider and model from a model catalog.

### Patch Changes

- [#33](https://github.com/MoonshotAI/kimi-code/pull/33) [`ab4bd09`](https://github.com/MoonshotAI/kimi-code/commit/ab4bd090825cffbd7ab656b47840b0060d6cf601) - Report the macOS product version in OAuth device information instead of the Darwin kernel version.

- [#49](https://github.com/MoonshotAI/kimi-code/pull/49) [`cf2227e`](https://github.com/MoonshotAI/kimi-code/commit/cf2227e8a5222ad9bd1167b573b62599d0efd906) - Resume sessions with a newer wire protocol version instead of failing. A warning is now shown in the TUI and records are replayed without migration.
