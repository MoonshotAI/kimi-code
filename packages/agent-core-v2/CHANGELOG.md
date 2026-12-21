# @moonshot-ai/agent-core-v2

## 0.9.1

### Patch Changes

- [#6716](https://github.com/MoonshotAI/kimi-code/pull/6716) [`189b313`](https://github.com/MoonshotAI/kimi-code/commit/189b31389f061d0d3dc3f277abec47117f526411) Thanks [@sailist](https://github.com/sailist)! - Keep Anthropic `redacted_thinking` blocks marked as redacted on think parts and send them back as `redacted_thinking` with their original `data`, instead of as `thinking` blocks carrying the redacted data in `signature`. Parts saved before this fix have no marker and keep the old shape.

- [#6713](https://github.com/MoonshotAI/kimi-code/pull/6713) [`12381f0`](https://github.com/MoonshotAI/kimi-code/commit/12381f0cac98cd005520b390abd4153c9ddf76a2) Thanks [@sailist](https://github.com/sailist)! - Stop reminding the model when a runtime tool changes only its description. The session keeps using the frozen tool definition, and parameter changes keep the existing reload gate or not-applied reminder.

- [#6697](https://github.com/MoonshotAI/kimi-code/pull/6697) [`70f7d1a`](https://github.com/MoonshotAI/kimi-code/commit/70f7d1a9ae0c83b2eb538b88c39ec7363c1e8931) Thanks [@sailist](https://github.com/sailist)! - Bind the default main-agent profile during agent creation, warm up the startup barrier as soon as the agent scope is assembled, and await agent readiness before admitting prompts so a prompt accepted as a turn is never exposed in the queue while MCP connects.

- Updated dependencies [[`189b313`](https://github.com/MoonshotAI/kimi-code/commit/189b31389f061d0d3dc3f277abec47117f526411), [`4470efa`](https://github.com/MoonshotAI/kimi-code/commit/4470efa34c77ec150fcfd1d834684cbe443bd0a6)]:
  - @moonshot-ai/core@0.4.1

## 0.9.0

### Minor Changes

- [#6237](https://github.com/MoonshotAI/kimi-code/pull/6237) [`af390c9`](https://github.com/MoonshotAI/kimi-code/commit/af390c91653e77b1fabffdb08c91470000fc0d37) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an App-scope MCP config editor that lists, reads, validates, probes, saves and toggles servers in the global `mcp.json` and project `.mcp.json` files, editing them in place so only the changed entries are rewritten. Add `probeServer` to the MCP management service and three MCP error codes.

- [#6236](https://github.com/MoonshotAI/kimi-code/pull/6236) [`b2bed32`](https://github.com/MoonshotAI/kimi-code/commit/b2bed32848cd82257ab4142b8225a7ef4f5985e9) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an App-scope skill manager that lists skills with a `source` (custom, plugin, builtin) and a `scope` (global, project), filterable by both and by project, without collapsing same-named skills and with each one's enabled state, and that enables or disables a custom skill by writing a path rule to `[[skills.config]]` in the user config, replacing any earlier rule for the same path.

- [#6042](https://github.com/MoonshotAI/kimi-code/pull/6042) [`2c38574`](https://github.com/MoonshotAI/kimi-code/commit/2c38574823fff9a42ff54fd27cf0b622f5246818) Thanks [@sailist](https://github.com/sailist)! - Decide prompt admission synchronously as an immediate turn, steer, or queued prompt across all submission entries, and schedule manual compactions at the current turn boundary by gating the loop while queued prompts wait, without transient idle states, premature subagent completion, or lost Stop hooks. Scheduled compactions deduplicate bare repeats, accept instruction updates, skip bare requests when an auto-compaction already ran, and block undo, fork, and reload until they settle.

- [#6135](https://github.com/MoonshotAI/kimi-code/pull/6135) [`bf2ea61`](https://github.com/MoonshotAI/kimi-code/commit/bf2ea6114fe3b07fbfef044f690107d50a5711b3) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `[[skills.config]]` entries in `config.toml` to disable skills by name or absolute `SKILL.md` path, with last-match-wins semantics and hot reload.

### Patch Changes

- [#6165](https://github.com/MoonshotAI/kimi-code/pull/6165) [`ff9b25f`](https://github.com/MoonshotAI/kimi-code/commit/ff9b25f5c1dd5ddc6a4e639929006139fd2236de) Thanks [@7Sageer](https://github.com/7Sageer)! - Read `[image]` limits live from configuration on every call, expose the `[image]` schema from a side-effect-free module, and export the compression caption prefix and result-based caption helper.

- [#6178](https://github.com/MoonshotAI/kimi-code/pull/6178) [`b90ad00`](https://github.com/MoonshotAI/kimi-code/commit/b90ad00eafed6f63812dd40219dd69f86c08ff3d) Thanks [@sailist](https://github.com/sailist)! - Attach local Bash child processes directly to the task output.log file descriptor instead of piping output through the parent process. Foreground commands stream live output by tailing the file with contiguous byte offsets, detached tasks read bounded slices from disk, and the 16 MiB pipe-relay kill limit is replaced by a 5 GiB output file size guard.

- [#6223](https://github.com/MoonshotAI/kimi-code/pull/6223) [`9fd6a87`](https://github.com/MoonshotAI/kimi-code/commit/9fd6a8721f7237e6884604433e4ea1a6788e9878) Thanks [@7Sageer](https://github.com/7Sageer)! - Store lossless originals on default media reads and fit them once at request time per delivery channel: inline requests compress to `[image] read_byte_budget` (raised from 256 KB to 500 KB; set `read_byte_budget = 262144` to restore the previous cap) and omit images that still exceed the budget after compression, while file-upload requests are no longer capped by `read_byte_budget` and only downscale images above `[image] max_edge_px`, caching fitted outputs in session-scoped blob storage with cancellation propagation.

- [#6228](https://github.com/MoonshotAI/kimi-code/pull/6228) [`f82e4ba`](https://github.com/MoonshotAI/kimi-code/commit/f82e4ba5080551cb339b132432bf42d4fb325767) Thanks [@sailist](https://github.com/sailist)! - Bound the post-compaction context to the model's compaction trigger threshold with a pluggable retention policy that pins the first user message, keeps tool exchanges whole, marks oversized pending input excerpts explicitly, and persists the retention budget, strategy ID, and in-flight tail boundary so replay rebuilds the same history while keeping pre-strategy records on their original layout.

- [#6280](https://github.com/MoonshotAI/kimi-code/pull/6280) [`9bb6fe6`](https://github.com/MoonshotAI/kimi-code/commit/9bb6fe6a958d67cc88feb738f7b80891a9c29ca2) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Record the start time of the active context compaction task and expose it as the optional `compacting_started_at` field in KAP agent state frames, subscribe snapshots, and session profile responses.

- [#6310](https://github.com/MoonshotAI/kimi-code/pull/6310) [`9a8ca04`](https://github.com/MoonshotAI/kimi-code/commit/9a8ca041f76fafc6b296c730b2cbf48dd3bdc585) Thanks [@sailist](https://github.com/sailist)! - Bound compaction summary requests to the latest usage-anchored assistant message (`[0..k]`), pairing its tool calls with short `[Tool result omitted for compaction]` placeholders instead of sending large trailing tool outputs, while still replacing the trailing tool results in session history. This prevents concurrent large tool results from pushing compaction or overflow-recovery requests past the model context window and clamping the summary completion budget to 1 token, and shrinks the oldest history instead of retrying the same request when a window-squeezed summary stops during thinking without producing text.

- [#6161](https://github.com/MoonshotAI/kimi-code/pull/6161) [`02f06c1`](https://github.com/MoonshotAI/kimi-code/commit/02f06c1a7e9b90c8e92258f8d65fd2ba5e4d8b0d) Thanks [@sailist](https://github.com/sailist)! - Always retain the first user message verbatim at the start of the compacted context regardless of its size or the post-compaction budget, keeping the original request and the leading prompt prefix stable across compactions; later user messages are retained whole within budget or omitted whole for the summary instead of being truncated in place.

- [#6233](https://github.com/MoonshotAI/kimi-code/pull/6233) [`27ab3d6`](https://github.com/MoonshotAI/kimi-code/commit/27ab3d6a967d0d9ce9008aeb573606eb215bfd54) Thanks [@liruifengv](https://github.com/liruifengv)! - Expose a path-based MCP JSON file accessor that serializes read-modify-write cycles and emits a write event, now used by the global MCP config store, and expose the project skill listing (discovery roots, contributions and the disable policy) that the workspace skill route previously assembled itself.

- [#6246](https://github.com/MoonshotAI/kimi-code/pull/6246) [`36de7a7`](https://github.com/MoonshotAI/kimi-code/commit/36de7a7d2ffd3417b46d602b7e61721c90bf1f86) Thanks [@sailist](https://github.com/sailist)! - Move request message structure cleanup, tool-call pairing, interrupted tool-result synthesis, and strict structure recovery into the core LLM policy layer, reporting repairs through core notices without emitting new client-facing events.

- [#6213](https://github.com/MoonshotAI/kimi-code/pull/6213) [`23c7d20`](https://github.com/MoonshotAI/kimi-code/commit/23c7d20173826a4d21b6acbfdc9009143d859ade) Thanks [@sailist](https://github.com/sailist)! - Compose app, session, and agent services through explicit per-domain modules, default features, and built-in tool lists declared at the application root instead of module-level global registries, support passing constructor arguments via SyncDescriptor in scoped and feature registrations, and let session hosts override scoped services per session container.

- [#6247](https://github.com/MoonshotAI/kimi-code/pull/6247) [`95f0232`](https://github.com/MoonshotAI/kimi-code/commit/95f0232e8cba42a46d4ee091753da5d4f74f2289) Thanks [@sailist](https://github.com/sailist)! - Remove the `/api/v1/debug/*` service RPC, snapshot routes, XState inspection WebSocket, and `debugEndpoints` server option from kap-server, drop the unused XState inspection collector from agent-core-v2, and provide shared engine scope resolution and an explicit service route allowlist for the in-process/IPC client transports.

- [#6304](https://github.com/MoonshotAI/kimi-code/pull/6304) [`7746f84`](https://github.com/MoonshotAI/kimi-code/commit/7746f84066c5d6bf53b9c0115d4ff1bb1dc916ec) Thanks [@sailist](https://github.com/sailist)! - Unify file suggestion matching and ranking across fd, ripgrep, and the Node walk, make the ripgrep gitignored supplement case-insensitive, deduplicate overlapping roots deterministically, and emit throttled non-empty previews during slow scans.

- [#6194](https://github.com/MoonshotAI/kimi-code/pull/6194) [`40c9fda`](https://github.com/MoonshotAI/kimi-code/commit/40c9fdad305c7ed85fc41476b896009f0228459e) Thanks [@7Sageer](https://github.com/7Sageer)! - Binary-search JPEG quality at full resolution and flatten transparency onto white before downscaling over-budget images, encode opaque PNG candidates without an alpha channel, apply each provider's declared inline byte budget during default and prompt image compression, propagate abort signals through image compression and cropping, and report the selected JPEG quality in compression telemetry.

- [#6270](https://github.com/MoonshotAI/kimi-code/pull/6270) [`fa8797a`](https://github.com/MoonshotAI/kimi-code/commit/fa8797a2febca0fde56b35b611a60b7e612ba318) Thanks [@sailist](https://github.com/sailist)! - Centralize KAP REST and WebSocket DTO zod schemas into the pure `@moonshot-ai/kap-server/contract` entry point with no Fastify, Node, or engine runtime imports, and derive app-core wire types plus klient and SDK contract parity from that single source without changing the public API contract.

- [#6087](https://github.com/MoonshotAI/kimi-code/pull/6087) [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81) Thanks [@sailist](https://github.com/sailist)! - Replace persisted token-counting anchors with a stateless history projection, and trigger and budget automatic compaction from the latest assistant token usage while summarizing history through that assistant message's closed exchange.

- [#6250](https://github.com/MoonshotAI/kimi-code/pull/6250) [`9e4871f`](https://github.com/MoonshotAI/kimi-code/commit/9e4871fed05c553e9c591cff24a4cf26ec2ec13d) Thanks [@sailist](https://github.com/sailist)! - Apply MCP servers added, updated, enabled, disabled, or removed during a session automatically, announcing tool changes without requiring /reload or /new.

- [#5854](https://github.com/MoonshotAI/kimi-code/pull/5854) [`7713b03`](https://github.com/MoonshotAI/kimi-code/commit/7713b0319a650553731826f73b997201d68511e9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Cap stdio MCP messages at 32 MiB by default, close transports that exceed the cap with a protocol error, and frame newline-delimited messages across chunks in linear time without retaining consumed source buffers. Servers that previously sent single frames larger than 32 MiB are now disconnected unless the limit is raised with `mcp.max_stdio_message_bytes` or `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES`.

- [#6289](https://github.com/MoonshotAI/kimi-code/pull/6289) [`fc646df`](https://github.com/MoonshotAI/kimi-code/commit/fc646dff7b8b6cedcb88584ea57d421268eab165) Thanks [@7Sageer](https://github.com/7Sageer)! - Pin an image to inline delivery after any non-auth upload failure instead of retrying the upload for every historical image on each request.

- [#6258](https://github.com/MoonshotAI/kimi-code/pull/6258) [`ca80a04`](https://github.com/MoonshotAI/kimi-code/commit/ca80a04e68dab0a67f8d5dee2d4ed4a0497fe92f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Match workspace file suggestions and opt-in terminal `@` completion case-insensitively instead of only for all-lowercase queries, and rank exact-case matches first within the same match tier.

- [#6262](https://github.com/MoonshotAI/kimi-code/pull/6262) [`7c2783d`](https://github.com/MoonshotAI/kimi-code/commit/7c2783d2d8de882d01a72720301ca00e316d230d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep VCS metadata directories (`.git`, `.hg`, `.svn`, `.jj`, `.bzr`, `.sl`) and `node_modules` collapsed to single lines without expanding their children, and omit `.DS_Store` files from the working-directory and additional-directory listings injected into the system prompt.

- [#6190](https://github.com/MoonshotAI/kimi-code/pull/6190) [`11369d8`](https://github.com/MoonshotAI/kimi-code/commit/11369d8cbfbd065dfc3fac5b6a395d89706405ab) Thanks [@7Sageer](https://github.com/7Sageer)! - Declare the Kimi image policy (extra accepted formats and the inline byte budget) on the Kimi provider definitions instead of matching the provider name in shared media code; accepted formats and limits are unchanged for every provider.

- [#6272](https://github.com/MoonshotAI/kimi-code/pull/6272) [`271d8a1`](https://github.com/MoonshotAI/kimi-code/commit/271d8a118ba15999732cd3538b7f8e2c24bdf932) Thanks [@sailist](https://github.com/sailist)! - Download remote HTTP(S) image URLs into session media storage with redirect, size, timeout, and magic-byte validation before sending requests to a model, and fall back to a text reference carrying the original URL when the download fails or the model cannot accept images.

- [#6333](https://github.com/MoonshotAI/kimi-code/pull/6333) [`e960295`](https://github.com/MoonshotAI/kimi-code/commit/e960295e7677c4a5d687d2b268a17cd4aa2ccf18) Thanks [@liruifengv](https://github.com/liruifengv)! - Rename the internal workspace package `@moonshot-ai/kimi-code-oauth` (`packages/oauth`) to `@moonshot-ai/kimi-code-account` (`packages/account`) and update workspace dependencies, imports, and bundling references. Exported APIs, subpath exports, and runtime behavior remain unchanged.

- [#6183](https://github.com/MoonshotAI/kimi-code/pull/6183) [`300e0ab`](https://github.com/MoonshotAI/kimi-code/commit/300e0ab0e6b9e3f94dd76f839b10ffc07cd77b05) Thanks [@sailist](https://github.com/sailist)! - Coordinate permission mode broadcasts across the agents of a session at session scope, let features register broadcast exemptions, and resolve the startup default permission mode inside the permission mode domain instead of the agent lifecycle.

- [#6363](https://github.com/MoonshotAI/kimi-code/pull/6363) [`496a058`](https://github.com/MoonshotAI/kimi-code/commit/496a058f28613f62ff1c25c758a59a8222fa87c6) Thanks [@liruifengv](https://github.com/liruifengv)! - Send only added, updated, and removed skill entries after the first skill catalog reminder in a session, falling back to the full listing after compaction or when no prior snapshot exists.

- [#6362](https://github.com/MoonshotAI/kimi-code/pull/6362) [`3a2ae9d`](https://github.com/MoonshotAI/kimi-code/commit/3a2ae9da1df6203f3ba2bf97757b7f82df638786) Thanks [@liruifengv](https://github.com/liruifengv)! - Check the skill catalog against the last injected reminder before each model step instead of injecting on every catalog change event, so transient catalog churn between steps produces no skill reminders.

- [#6296](https://github.com/MoonshotAI/kimi-code/pull/6296) [`9eda9fb`](https://github.com/MoonshotAI/kimi-code/commit/9eda9fbffa598de9fc549602cdebdb0c479a9eba) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Record the provider, model, and request ID of the request that produced each step on its step end wire record, taken from the same per-step request attribution that fills `modelSteps` on the turn end record.

- [#6163](https://github.com/MoonshotAI/kimi-code/pull/6163) [`41c1cc9`](https://github.com/MoonshotAI/kimi-code/commit/41c1cc9400140e95dd065ccf533da44482c3dd7e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Remove the unconditional non-sandbox notice from the default system prompt.

- [#6415](https://github.com/MoonshotAI/kimi-code/pull/6415) [`8480a91`](https://github.com/MoonshotAI/kimi-code/commit/8480a91027e96d0190b00277c9ddf22103897e75) Thanks [@7Sageer](https://github.com/7Sageer)! - Attach the active managed business workspace ID as the `business_id` envelope context field on telemetry events recorded while authenticated to a business workspace. The workspace is resolved from the access token's workspace-scoped `user_id` claim through a local cache of business IDs keyed by that user ID, filled when switching workspaces or by a single workspace lookup on a cache miss; stored OAuth credentials are unchanged.

- [#5974](https://github.com/MoonshotAI/kimi-code/pull/5974) [`3518469`](https://github.com/MoonshotAI/kimi-code/commit/351846906af5e1dbd855d455ee6e1261e9d7cc59) Thanks [@7Sageer](https://github.com/7Sageer)! - Emit a `file_uploaded` telemetry event with the provider file ID and SHA-256 hash of the original file basename when images or videos are uploaded to the model file API.

- [#6416](https://github.com/MoonshotAI/kimi-code/pull/6416) [`b8303b0`](https://github.com/MoonshotAI/kimi-code/commit/b8303b0c02e4855c57e02a8cf348d0aecb800cbe) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the access token's workspace-scoped `user_id` claim as the telemetry payload `user_id` for events recorded while authenticated, falling back to the device-derived ID when logged out; buffered events keep the user ID they were recorded under and are sent in one request per user ID.

- [#6308](https://github.com/MoonshotAI/kimi-code/pull/6308) [`7ceba4f`](https://github.com/MoonshotAI/kimi-code/commit/7ceba4f3bb62f8f81a6c6dee7b329100b6d54f40) Thanks [@Grapedge](https://github.com/Grapedge)! - Add the `tui_dom` experimental flag, an off-by-default TUI Beta feature that selects the new fullscreen renderer and can be forced with `KIMI_CODE_EXPERIMENTAL_TUI_DOM`.

- [#6336](https://github.com/MoonshotAI/kimi-code/pull/6336) [`d280977`](https://github.com/MoonshotAI/kimi-code/commit/d280977bbc8442a219a99431624fb9d2432457a0) Thanks [@7Sageer](https://github.com/7Sageer)! - Store lossless original images from every session entry point (media reads including native-resolution `region` crops, pasted and attached prompt images, MCP tool results, localized remote images, and hydrated blobs) and perform all image fitting—including inline `data:` image fallbacks and resends—at request time per delivery channel; `?budget=original` opts `full_resolution` reads out of fitting while enforcing `max(provider inline ceiling, read_byte_budget)` at request time instead of failing the tool call (legacy `?budget=read` and bare `kimi-file://` references use the default per-channel fitting), undecodable or non-recodable images skip compression and fall back to the provider inline byte ceiling regardless of `read_byte_budget`, KAP `/prompts` returns image attachments as `session_media` references without an added compression-caption part, `/skills/{name}:activate` stores attachment originals in session media while keeping its existing response shape, and the separate `media-originals` cache and its internal SDK lite re-exports are removed.

- [#6212](https://github.com/MoonshotAI/kimi-code/pull/6212) [`e10e02a`](https://github.com/MoonshotAI/kimi-code/commit/e10e02a4c5ca96942ce60087482f47c3237eb849) Thanks [@sailist](https://github.com/sailist)! - Move the fork turn record slicer from the session lifecycle internals into the wire module without a compatibility re-export.

- Updated dependencies [[`b90ad00`](https://github.com/MoonshotAI/kimi-code/commit/b90ad00eafed6f63812dd40219dd69f86c08ff3d), [`36de7a7`](https://github.com/MoonshotAI/kimi-code/commit/36de7a7d2ffd3417b46d602b7e61721c90bf1f86), [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81), [`011b00a`](https://github.com/MoonshotAI/kimi-code/commit/011b00ae58d2f51e298940785f6d73619727c394), [`482a458`](https://github.com/MoonshotAI/kimi-code/commit/482a458e345d28ec10afff46a0b8e17ede4be088), [`a33f335`](https://github.com/MoonshotAI/kimi-code/commit/a33f335924664feb9c9517e3b833d1d05f23cde6), [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81), [`11369d8`](https://github.com/MoonshotAI/kimi-code/commit/11369d8cbfbd065dfc3fac5b6a395d89706405ab), [`e960295`](https://github.com/MoonshotAI/kimi-code/commit/e960295e7677c4a5d687d2b268a17cd4aa2ccf18), [`2c38574`](https://github.com/MoonshotAI/kimi-code/commit/2c38574823fff9a42ff54fd27cf0b622f5246818), [`8480a91`](https://github.com/MoonshotAI/kimi-code/commit/8480a91027e96d0190b00277c9ddf22103897e75)]:
  - @moonshot-ai/core@0.4.0
  - @moonshot-ai/kimi-code-account@0.6.2

## 0.8.0

### Minor Changes

- [#5809](https://github.com/MoonshotAI/kimi-code/pull/5809) [`38b3655`](https://github.com/MoonshotAI/kimi-code/commit/38b3655b6e81b0733357cfa01f0bda170b413a2d) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an OAuth-backed in-memory organization instruction service that persists immutable session snapshots shared by main and child agents.

- [#5722](https://github.com/MoonshotAI/kimi-code/pull/5722) [`dc4014a`](https://github.com/MoonshotAI/kimi-code/commit/dc4014accfbe80c61ed2f0e8a71339878d471843) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Add the TowerExec JavaScript sandbox (`tower.*`) as tower mode's single orchestration tool, replacing the individual Tower tools. Enable it with the `tower` experiment and `/tower on`.

### Patch Changes

- [#6133](https://github.com/MoonshotAI/kimi-code/pull/6133) [`bea2c5d`](https://github.com/MoonshotAI/kimi-code/commit/bea2c5d3f5b6da7313f557428278b91a7583dfdb) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the main wire records written before the first turn, including the model, thinking level and permission mode, when forking a session whose first turn is still running.

- [#6133](https://github.com/MoonshotAI/kimi-code/pull/6133) [`bea2c5d`](https://github.com/MoonshotAI/kimi-code/commit/bea2c5d3f5b6da7313f557428278b91a7583dfdb) Thanks [@RealKai42](https://github.com/RealKai42)! - Compute the main wire records of a forked session in one shared step that normalizes restored steer turns, cuts before pending work and slices at the requested turn, so engine tests fork through the same path as sessions.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Publish enriched core loop events on the agent event bus immediately upon receipt, and share one step identifier between in-memory events and journal records.

- [#6106](https://github.com/MoonshotAI/kimi-code/pull/6106) [`095dafa`](https://github.com/MoonshotAI/kimi-code/commit/095dafaf0ffdbf40abc10ab0b38900964a9876d4) Thanks [@RealKai42](https://github.com/RealKai42)! - Removing a worktree now finishes when git deleted the checkout's contents but could not delete the folder itself, as happens on Windows while another process uses the folder as its working directory: the leftover folder is deleted with bounded retries (about 8 seconds), any remaining git registration is cleared, and the requested branch deletion still runs. Folders git refused to touch, such as locked worktrees, are left as they were.

- [#6085](https://github.com/MoonshotAI/kimi-code/pull/6085) [`fa87436`](https://github.com/MoonshotAI/kimi-code/commit/fa87436e8a1001c39ee2bf026a81b4c157204d4e) Thanks [@sailist](https://github.com/sailist)! - Construct each agent loop once from the restored session snapshot, expose startup as a one-shot readiness barrier with an unordered pre-start barrier for domains to finish startup work before queued prompts run, and move initial tool baseline selection into the tool activation layer.

- [#5880](https://github.com/MoonshotAI/kimi-code/pull/5880) [`c5aa105`](https://github.com/MoonshotAI/kimi-code/commit/c5aa1054156fb9328e1cb90ae08c6cf649f7ada7) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop a Bash command that was still starting when the turn was cancelled before reporting the cancellation, instead of reporting it as never started and killing it afterwards.

- [#5913](https://github.com/MoonshotAI/kimi-code/pull/5913) [`b5169dd`](https://github.com/MoonshotAI/kimi-code/commit/b5169dda6735822e0cd445c3baa8614c4ab17739) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Use recorded token usage to budget full-history compaction requests while retaining the safety margin.

- [#5972](https://github.com/MoonshotAI/kimi-code/pull/5972) [`f11430f`](https://github.com/MoonshotAI/kimi-code/commit/f11430fd3325e8b3f53cf8bdb7fdf4a4ad2b6639) Thanks [@RealKai42](https://github.com/RealKai42)! - Add a subpath entry that registers every built-in config section without loading the rest of the engine, so a config file can be validated against all sections without the engine. The subagent config section now imports the provider catalog service only as a type, so loading it no longer evaluates the provider catalog; the root entry still evaluates its modules and registers config sections in the same order as before.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Add first-class quiescence and history holds, startup scheduling gates, and event-driven quiesce-and-close in the core loop actor, route all inputs into the core mailbox, and allow held loops with only pending reminders to quiesce immediately.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Source ACP streaming deltas, step-end request metadata, and subagent partial output collection directly from core loop events.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Drive compaction and tool-deduplication turn cleanup from core loop events, ignoring gate-blocked and unannounced cancelled turns.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Prune unanswered tool calls from failed or aborted turns when assembling model request history in the core loop.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Report provider-filtered and maximum-step terminations as failed outcomes in the core loop's turn-ended event.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Drive deferred turn-boundary subscribers (token counting, swarm exit, interaction cancellation, goals, tower, and external hooks) from committed core loop events at the durable turn.ended commit boundary.

- [#6034](https://github.com/MoonshotAI/kimi-code/pull/6034) [`d792685`](https://github.com/MoonshotAI/kimi-code/commit/d7926852e25ef411df53c02bef854582e2424552) Thanks [@sailist](https://github.com/sailist)! - Persist loop journal records through the event dispatcher, replay late state and fold subscribers from the in-memory replica in a single batched draft, and remove unused state blob codec and mutable replay branches.

- [#5955](https://github.com/MoonshotAI/kimi-code/pull/5955) [`e5a18df`](https://github.com/MoonshotAI/kimi-code/commit/e5a18dfbab7d7548e7e05c243ba4300a87d7c9c6) Thanks [@RealKai42](https://github.com/RealKai42)! - Define the `experimental` config section's schema and TOML mapping, the beta master switch config key and its environment variable name in a module that registers nothing, so they can be imported without registering the config section or the flag service. The root entry still exports them, and the section and the service register at the same point as before.

- [#6107](https://github.com/MoonshotAI/kimi-code/pull/6107) [`ea66aaf`](https://github.com/MoonshotAI/kimi-code/commit/ea66aaf6523bc5452adf83d3ce1fe18ca8249ef4) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep one start checkpoint per turn when file history is replayed into a single batched draft on resume, so a turn that edited several files no longer reports all but the first as newly added after a restart.

- [#5834](https://github.com/MoonshotAI/kimi-code/pull/5834) [`9f60f3c`](https://github.com/MoonshotAI/kimi-code/commit/9f60f3c566f42d8cc6f4829cfc0ce047c8029527) Thanks [@RealKai42](https://github.com/RealKai42)! - Tracked local processes can now be force-killed synchronously with SIGKILL to their process groups (a process tree kill on Windows), so a host can still stop them while exiting or when a graceful shutdown stalls.

- [#5865](https://github.com/MoonshotAI/kimi-code/pull/5865) [`e11612c`](https://github.com/MoonshotAI/kimi-code/commit/e11612c531b6617cd800f14aa1e2e8b1d3505a4f) Thanks [@RealKai42](https://github.com/RealKai42)! - Read git status, line counts and file diffs without rewriting the repository index: `git status` runs with `GIT_OPTIONAL_LOCKS=0`, and tracked diffs use `git diff-index -M` instead of `git diff`, so a git command the user runs at the same time no longer fails on `index.lock`. Line counts and file diffs no longer follow the user's `diff.renames`, `diff.external`, `diff.noprefix` and `diff.mnemonicPrefix` settings: renames are always paired and diffs always use the standard unified format.

- [#5933](https://github.com/MoonshotAI/kimi-code/pull/5933) [`8fffd0e`](https://github.com/MoonshotAI/kimi-code/commit/8fffd0ed92fddbaa511c39d1f27f818c1f2ef7e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Move the hooks and loop control config schemas and their TOML conversions into modules without import side effects, so the SDK and the legacy migration reuse them without registering the config sections. The package root still exports the hook schema.

- [#5992](https://github.com/MoonshotAI/kimi-code/pull/5992) [`d0a3461`](https://github.com/MoonshotAI/kimi-code/commit/d0a3461cabb80a2b351af65e0d1801e2dc9957eb) Thanks [@sailist](https://github.com/sailist)! - Apply hooks saved to config.toml automatically in running sessions when file watching is enabled, without requiring /plugins reload or /reload.

- [#5986](https://github.com/MoonshotAI/kimi-code/pull/5986) [`30fcc5e`](https://github.com/MoonshotAI/kimi-code/commit/30fcc5ea0b5f26a762b243f74db34b2887ecc714) Thanks [@sailist](https://github.com/sailist)! - Hydrate restored blobref image, video, and audio parts into session media attachments before resolving them for the model, attaching saved local paths when readable and degrading unreadable references to omission placeholders.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Converge step-hook terminal outcomes in the core loop and commit turn-ended records through the loop journal, publishing the core turn-ended event at the in-memory commit boundary before disk flush.

- [#5850](https://github.com/MoonshotAI/kimi-code/pull/5850) [`a707dce`](https://github.com/MoonshotAI/kimi-code/commit/a707dce698e2ce0fcac7c2e175ed44f16809c3a1) Thanks [@RealKai42](https://github.com/RealKai42)! - Tracked local processes that are still running when the host process exits are now force-killed by process group (a process tree kill on Windows), so a host that exits without disposing the engine no longer leaves them orphaned.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Anchor wire step records to logical core step.started events, stop writing synthetic error step closures for retried LLM attempts, and keep reminder messages ordered before assistant content when replaying a step.

- [#5939](https://github.com/MoonshotAI/kimi-code/pull/5939) [`e471088`](https://github.com/MoonshotAI/kimi-code/commit/e471088c15e32792dfa95b73dccc934ba5f81feb) Thanks [@RealKai42](https://github.com/RealKai42)! - Share how the OAuth service reads the user-level providers, models, default model, thinking and services config, so the SDK reads them the same way when signing in and out. The shared reader also returns the default provider.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep doubling the MCP reconnect delay until a connection stays up for 60 seconds instead of resetting it after every successful handshake, so a server that connects and then drops is no longer restarted every few seconds.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Terminate a stdio MCP server's whole process group when its stdout closes or it exits on its own, after giving it one second to exit by itself, and escalate to SIGKILL while any process of the group is still alive, instead of only destroying its pipes. Closing the client now waits for that termination, so a reconnect starts the replacement only after the old group is gone. Previously each automatic reconnect left the old server and its descendants running. Local host processes now report whether their process group is still alive and no longer run `taskkill` for a process that has already exited on Windows.

- [#6083](https://github.com/MoonshotAI/kimi-code/pull/6083) [`43ec981`](https://github.com/MoonshotAI/kimi-code/commit/43ec981b5a0cace18221dfd3e2f460d072f71515) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Accept empty business workspace names from the OAuth workspaces endpoint instead of failing with a malformed-response or schema validation error, and display unnamed business workspaces as "Not set" ("未设置" in Chinese) across the CLI, Desktop, Web, and VS Code workspace menus.

- [#5689](https://github.com/MoonshotAI/kimi-code/pull/5689) [`e9a080e`](https://github.com/MoonshotAI/kimi-code/commit/e9a080e3d2c63d40d2c085b19de3d84bc6fff6cc) Thanks [@luxiaoyu](https://github.com/luxiaoyu)! - Support bootstrapping fd on OpenHarmony arm64 for local and remote environments by downloading the pinned OpenHarmony archive from the regional CDN, verifying its SHA-256, extracting it in pure JavaScript, and embedding an OpenHarmony self-signature block into the ELF binary. Unsigned cached or PATH fd ELF binaries on OpenHarmony are self-signed into the shared bin directory, and in-flight OpenHarmony downloads stay alive in the background across suggestion cancellations while pending suggestions use the existing ripgrep or Node fallback.

- [#5689](https://github.com/MoonshotAI/kimi-code/pull/5689) [`e9a080e`](https://github.com/MoonshotAI/kimi-code/commit/e9a080e3d2c63d40d2c085b19de3d84bc6fff6cc) Thanks [@luxiaoyu](https://github.com/luxiaoyu)! - Support bootstrapping ripgrep on OpenHarmony arm64 for local and remote environments by downloading the pinned OpenHarmony archive from the regional CDN, verifying its SHA-256, and embedding an OpenHarmony self-signature block into the ELF binary. Local unsigned cached or PATH ripgrep ELF binaries on OpenHarmony are self-signed into the shared bin directory so they can execute under kernel code-signing enforcement. Remote OpenHarmony installs fall back to the system chmod path when chmod is missing from PATH, and bootstrap failure guidance points to OpenHarmony ripgrep builds.

- [#5922](https://github.com/MoonshotAI/kimi-code/pull/5922) [`8f88a8c`](https://github.com/MoonshotAI/kimi-code/commit/8f88a8c5e407f583bb3ba845416f78ec03eca15d) Thanks [@RealKai42](https://github.com/RealKai42)! - Move the permission config schema and its TOML conversion into a module without import side effects, so the SDK reads and writes the permission section with the same code as the engine.

- [#5922](https://github.com/MoonshotAI/kimi-code/pull/5922) [`8f88a8c`](https://github.com/MoonshotAI/kimi-code/commit/8f88a8c5e407f583bb3ba845416f78ec03eca15d) Thanks [@RealKai42](https://github.com/RealKai42)! - Persist `[permission] dangerous_command_guard` when the permission section is written through the config API; the new value used to apply only until restart, and the old value in config.toml came back.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Drive todo tracking and file-history turn checkpoints from core loop turn events.

- [#5858](https://github.com/MoonshotAI/kimi-code/pull/5858) [`0b44c23`](https://github.com/MoonshotAI/kimi-code/commit/0b44c231c5ddbfcac529732d97ed7c7fac258e52) Thanks [@RealKai42](https://github.com/RealKai42)! - Report the prompt cache usage of the first turn request after an agent is loaded from its session records, as a prompt cache probe with source `resume` and the gap in milliseconds since that agent's last request before the load.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Settle prompt cancellation from core prompt.canceled events, clear turn-bound prompt bookkeeping so retracted turn ids can be reused, and route skill-activation and interruption-reminder cleanup through turn-cancel dispatch hooks.

- [#6046](https://github.com/MoonshotAI/kimi-code/pull/6046) [`3b7cdc8`](https://github.com/MoonshotAI/kimi-code/commit/3b7cdc89238e22a285b68405d3f38f18a91602e1) Thanks [@7Sageer](https://github.com/7Sageer)! - Limit full-resolution image reads by the 3.75 MB per-image limit, or by `[image] read_byte_budget` when that is configured higher, instead of by the read budget alone (256 KB by default). Default reads still compress to the read budget, and images over the limit still fail with the same error.

- [#5801](https://github.com/MoonshotAI/kimi-code/pull/5801) [`af183cc`](https://github.com/MoonshotAI/kimi-code/commit/af183cca00c5a1b811a61db0d0524424c8995515) Thanks [@7Sageer](https://github.com/7Sageer)! - Add an experimental `read_media_merged` option to read images and videos directly with `Read` instead of a separate `ReadMediaFile` tool in new sessions. Enable it in `/lab`, Settings > Lab, or via `KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED=1`.

- [#5989](https://github.com/MoonshotAI/kimi-code/pull/5989) [`93a518d`](https://github.com/MoonshotAI/kimi-code/commit/93a518d9c492e8fdc5ba708004c8eec11fa1fefc) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove unused wrappers and aliases: the kimi-file URL aliases, `loadAgentsMd`, `collectLoadedDynamicToolNames`, `historyFromContext`, `DI_UNIT_CHANGED_EVENT`, and the provider error helpers `isImageFormatError`, `isToolExchangeAdjacencyError`, `isRecoverableRequestStructureError`, `normalizeAPIStatusError`, `throwIfAbortError` and `translateProviderError`.

- [#5997](https://github.com/MoonshotAI/kimi-code/pull/5997) [`fb96710`](https://github.com/MoonshotAI/kimi-code/commit/fb9671004f15e994f35cdf56de8f55afd506d261) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove unused code that only tests still called: the full-history context transcript reducer (`reduceContextTranscript`, `createContextTranscriptReducer` and their types), the `selectRecentUserMessages` selector it used, the external hook spawn-options helper `buildHookSpawnOptions`, and the `fileOutputStore` re-export.

- [#5963](https://github.com/MoonshotAI/kimi-code/pull/5963) [`ea359e3`](https://github.com/MoonshotAI/kimi-code/commit/ea359e3c490e7ef1cc44fdfbcab5511b514f90eb) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove unused exports: the contribution registry, the keyed resource lease pool, the lifecycle state machine, the console log writer, the console telemetry appender, the media kind lookups by MIME type and by path, and two provider catalog checks for trait-driven thinking and provider definitions.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Project legacy SDK and client turn, step, and streaming events from core loop events at the client boundary, retire in-memory turn event translation in the engine, and keep live agent running state accurate when subscribing mid-turn.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Retract unannounced turns cancelled in the starting window without emitting turn.ended or consuming a turn id, and replace per-prompt promise bookkeeping with event-derived waitPrompt modes.

- [#6013](https://github.com/MoonshotAI/kimi-code/pull/6013) [`94db797`](https://github.com/MoonshotAI/kimi-code/commit/94db7975d1a25341dc4279b404ad4e39120a71e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Build a materialized session's context with the shared session-context factory instead of a hand-written copy of it; the resulting context is unchanged.

- [#6024](https://github.com/MoonshotAI/kimi-code/pull/6024) [`0a67e61`](https://github.com/MoonshotAI/kimi-code/commit/0a67e61421758b88d32fb32387c4f16a8c25a3fd) Thanks [@RealKai42](https://github.com/RealKai42)! - Drain in-flight session index writes during engine shutdown and cancel pending projection lock retries.

- [#6014](https://github.com/MoonshotAI/kimi-code/pull/6014) [`1539f1c`](https://github.com/MoonshotAI/kimi-code/commit/1539f1c34503fce8eae122d09be49977f01ee65e) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop the session index mirror from waking every 100 ms after it gives up on a failing query store, while no index generation is published, or once its queue is empty. It now retries on the next recorded summary or when the index publishes a generation, and waiting for a generation no longer counts toward giving up.

- [#5996](https://github.com/MoonshotAI/kimi-code/pull/5996) [`d1f9473`](https://github.com/MoonshotAI/kimi-code/commit/d1f947383ee359b20c5b43378296f6fce985264c) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop the session index mirror from scheduling more flushes once it is disposed. A summary still queued at shutdown used to keep the mirror reading the closed query store every 100 ms for as long as the process lived.

- [#6158](https://github.com/MoonshotAI/kimi-code/pull/6158) [`6a0e400`](https://github.com/MoonshotAI/kimi-code/commit/6a0e400b5fa0c30d49f4206a3fe3b99a913a283f) Thanks [@sailist](https://github.com/sailist)! - Rename the session index project identifier across its types, checkpoint, and SQLite schema (rebuilding as a new schema-versioned database while leaving older index files untouched), serve a previously published session index immediately at startup without waiting for database write locks or background reconciliation, retry transient I/O errors when opening the database, and add telemetry and logs for session index preparation, fallback reads, reconciliation, slow synchronous calls, lock contention, and corruption quarantine.

- [#6021](https://github.com/MoonshotAI/kimi-code/pull/6021) [`b9dcf32`](https://github.com/MoonshotAI/kimi-code/commit/b9dcf32ba773db544a41921448c47991fb01e7d6) Thanks [@RealKai42](https://github.com/RealKai42)! - A session index rebuild no longer removes sessions that were created while it ran. Before removing a stored session that its scan did not see, the rebuild now checks the session's state file, and removes the session only when the file is gone or unreadable. Before this fix, such a session was missing from session lists and counts until it was next updated, or until the next periodic reconciliation up to a minute later.

- [#5996](https://github.com/MoonshotAI/kimi-code/pull/5996) [`d1f9473`](https://github.com/MoonshotAI/kimi-code/commit/d1f947383ee359b20c5b43378296f6fce985264c) Thanks [@RealKai42](https://github.com/RealKai42)! - Counting sessions, and listing the sessions before or after a given session, no longer go wrong when a queued session update is written to the session index while the read is running. The count could be off by one, and the page past a session that had just been created could come back empty.

- [#5681](https://github.com/MoonshotAI/kimi-code/pull/5681) [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333) Thanks [@sailist](https://github.com/sailist)! - Derive session turn activity and the session outcome mirror directly from core loop turn events.

- [#5917](https://github.com/MoonshotAI/kimi-code/pull/5917) [`20f6d82`](https://github.com/MoonshotAI/kimi-code/commit/20f6d829a009435e8c92382e3d14810b438f992e) Thanks [@RealKai42](https://github.com/RealKai42)! - Define the permission rule schema once in the engine, in a module that does not register a config section on import, and validate config.toml permission rules in the SDK with it instead of a local copy. Accepted values, defaults and validation messages are unchanged.

- [#5928](https://github.com/MoonshotAI/kimi-code/pull/5928) [`572aba6`](https://github.com/MoonshotAI/kimi-code/commit/572aba66a607ae45aa8fe72b96a7b09579c1e314) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the three-level nesting limit on chained model-invoked skills and report all model-invoked skills with the `model-tool` trigger instead of `nested-skill`.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Drive subagent run completion directly from child loop and task events and settle subagent terminal events from a single idempotent path.

- [#6185](https://github.com/MoonshotAI/kimi-code/pull/6185) [`0cc369c`](https://github.com/MoonshotAI/kimi-code/commit/0cc369c0d6f14f0b9a8ccafe270715da8775ce7b) Thanks [@Grapedge](https://github.com/Grapedge)! - Add writing rules to the communication section of the built-in system prompt, for main agents and subagents alike, that ban unrequested statements of what the agent won't do or what stays unchanged, contrastive framing that dismisses alternatives the user did not raise, and preemptive disclaimers.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Route a cancel without a target to the prompt waiting for its turn when no turn is running yet: retract a prompt whose turn is still starting, cancel the first prompt waiting in the loop inbox, and cancel the earliest client prompt still being admitted once it receives its prompt id. Cancelling an active turn still leaves queued prompts untouched, and cancelling while idle still does nothing.

- [#5998](https://github.com/MoonshotAI/kimi-code/pull/5998) [`132c91a`](https://github.com/MoonshotAI/kimi-code/commit/132c91a817675805b5a3fdbdd7da7cba52009331) Thanks [@sailist](https://github.com/sailist)! - Run same-message tool calls in output order behind a global concurrency barrier: edits, writes, and non-read-only shell commands execute exclusively in sequence, while consecutive read-only tools and statically verified read-only shell commands run concurrently.

- [#5868](https://github.com/MoonshotAI/kimi-code/pull/5868) [`1852455`](https://github.com/MoonshotAI/kimi-code/commit/185245529fc138603ee466a2a554f63039ea48e7) Thanks [@RealKai42](https://github.com/RealKai42)! - Rebuild a tool result exactly as it was sent live when a session is restored, a conversation is forked into a side agent, or a restored session compacts. The note now always follows the output as its own last text part, and reading it back strips only that exact part instead of guessing from the end of the output text. Before, a tool result with an empty note, an output ending with a newline and the note, or an output equal to the note was sent differently after one of these operations, which broke the prompt cache prefix from that result on. Live requests do not change.

- [#6058](https://github.com/MoonshotAI/kimi-code/pull/6058) [`fe3f739`](https://github.com/MoonshotAI/kimi-code/commit/fe3f7394389c4bceb2a819073eec740cb81b3fe6) Thanks [@RealKai42](https://github.com/RealKai42)! - Journal a tool result as the tool message the model received. The journaled duration now comes from that message, so a tool that threw, a tool that a stop cut off, and the authenticate result of a deferred MCP server no longer gain a duration their live message never had. A call that a second stop ends before its executor settles is journaled with the interrupted result the model received instead of the executor's pending result. A resumed session showed the model a different tool message in both cases and broke the prompt cache prefix.

- [#6102](https://github.com/MoonshotAI/kimi-code/pull/6102) [`0c20b67`](https://github.com/MoonshotAI/kimi-code/commit/0c20b67dc68562e88033e81b24afc83918768b7b) Thanks [@RealKai42](https://github.com/RealKai42)! - Serialize reclaiming a Tower protocol lock left by a dead process, so two waiters that both find the same dead holder can no longer both take the state or inbox-publication lock and overwrite each other's mission update.

- [#6033](https://github.com/MoonshotAI/kimi-code/pull/6033) [`195d88c`](https://github.com/MoonshotAI/kimi-code/commit/195d88c48424a18e3c8dfa37241bc83b719572f4) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Guard Tower review tip binding and pending background tasks, fix sandbox lock deadlocks, keep live missions single-worker with short branch leases, and retry stalled automatic wakes with unread-inbox liveness checks.

- [#6131](https://github.com/MoonshotAI/kimi-code/pull/6131) [`e6d677d`](https://github.com/MoonshotAI/kimi-code/commit/e6d677de76ef500baa082599e5395080b19d1984) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower worker death wakes, session background task tracking, and slimmer sandbox prompts.

- [#5906](https://github.com/MoonshotAI/kimi-code/pull/5906) [`7e32763`](https://github.com/MoonshotAI/kimi-code/commit/7e327639985ad4033beabfea0b56c2f4e7738ea2) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop using the `void` operator on values that are not calls: unused bindings take a leading underscore, and reads kept for their effect are assigned to an unused local. No behavior change.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - On Windows, MCP management now reports project-layer config paths, and resolves their relative server cwd, in the real letter case instead of all lowercase.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - On Windows, concurrent updates to the project registry no longer fail with `permission denied`: the lock file is created in append mode instead of being replaced before every update.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - A remote executor running on Windows now rejects reading a directory with the `is_directory` error instead of returning empty content.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - On Windows, replacing the tower state file retries for about a second while another reader holds it open, instead of failing the update with `EPERM` at once. The state file is never deleted while it is being replaced.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - File watching no longer throws an uncaught error from a non-persistent watcher: the error now reaches the watcher's error handler on every platform. On Windows, the `EPERM` raised when the directory of a watched file is deleted is ignored once the path can no longer be opened, so the watch ends quietly, as on macOS and Linux.

- [#6034](https://github.com/MoonshotAI/kimi-code/pull/6034) [`d792685`](https://github.com/MoonshotAI/kimi-code/commit/d7926852e25ef411df53c02bef854582e2424552) Thanks [@sailist](https://github.com/sailist)! - Scan each wire log once into a single in-memory replica during cold restore, commit appends to that replica synchronously, and retry failed blob and line writes in order without dropping records.

- [#6022](https://github.com/MoonshotAI/kimi-code/pull/6022) [`695365e`](https://github.com/MoonshotAI/kimi-code/commit/695365e704e1f71d6c2551eeb79aa85fa791ff49) Thanks [@RealKai42](https://github.com/RealKai42)! - Prune the worktree registration when rolling back a failed worktree creation: `git worktree remove` refuses a worktree whose link file was never written, so the entry used to survive the rollback that deleted its directory.

- [#5906](https://github.com/MoonshotAI/kimi-code/pull/5906) [`7e32763`](https://github.com/MoonshotAI/kimi-code/commit/7e327639985ad4033beabfea0b56c2f4e7738ea2) Thanks [@RealKai42](https://github.com/RealKai42)! - Pass custom validation messages to zod through the `error` option instead of the deprecated `message` option. The reported messages are unchanged.

- Updated dependencies [[`2d5b605`](https://github.com/MoonshotAI/kimi-code/commit/2d5b605640d9f395e65ab1cca4cda59fe22239ba), [`38b3655`](https://github.com/MoonshotAI/kimi-code/commit/38b3655b6e81b0733357cfa01f0bda170b413a2d), [`d792685`](https://github.com/MoonshotAI/kimi-code/commit/d7926852e25ef411df53c02bef854582e2424552), [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd), [`fa87436`](https://github.com/MoonshotAI/kimi-code/commit/fa87436e8a1001c39ee2bf026a81b4c157204d4e), [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333), [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333), [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333), [`220db5f`](https://github.com/MoonshotAI/kimi-code/commit/220db5fc1d3c7516b6c485dc2cb7862dafeb2b77), [`d219188`](https://github.com/MoonshotAI/kimi-code/commit/d219188653561c675768f45cab4aa1d0a732d333), [`b8733af`](https://github.com/MoonshotAI/kimi-code/commit/b8733af81bf07eefbbde58f334eec7ded519f1f0), [`43ec981`](https://github.com/MoonshotAI/kimi-code/commit/43ec981b5a0cace18221dfd3e2f460d072f71515), [`93a518d`](https://github.com/MoonshotAI/kimi-code/commit/93a518d9c492e8fdc5ba708004c8eec11fa1fefc), [`93a518d`](https://github.com/MoonshotAI/kimi-code/commit/93a518d9c492e8fdc5ba708004c8eec11fa1fefc), [`fb96710`](https://github.com/MoonshotAI/kimi-code/commit/fb9671004f15e994f35cdf56de8f55afd506d261), [`c629186`](https://github.com/MoonshotAI/kimi-code/commit/c6291862dea986084ffadc6114e7fd0e753563f1), [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd), [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3)]:
  - @moonshot-ai/core@0.3.2
  - @moonshot-ai/kimi-code-oauth@0.6.1

## 0.7.1

### Patch Changes

- [#5871](https://github.com/MoonshotAI/kimi-code/pull/5871) [`b2f47b8`](https://github.com/MoonshotAI/kimi-code/commit/b2f47b810f34881ba036776bfe984ee42565dc5d) Thanks [@sailist](https://github.com/sailist)! - Preserve unknown OpenAI Chat Completions extension fields on assistant content parts and tool calls under a normalized base-URL-and-model passthrough key, replaying them only to the matching endpoint and model across streaming deltas, journal persistence, and session restore while keeping structured tool-call extras unchanged.

- [#6070](https://github.com/MoonshotAI/kimi-code/pull/6070) [`4de5b72`](https://github.com/MoonshotAI/kimi-code/commit/4de5b7224b233e3a7419fabfbbc336c3bed30d39) Thanks [@github-actions](https://github.com/apps/github-actions)! - Return invalid tool call arguments as a failed tool result instead of retrying the model request with a temporary system reminder. Tool call arguments that are not a JSON object (including whitespace-only text) are normalized to an empty object with an `argumentsError` detail that persists across session restore and replay without leaking into outbound provider payloads, and are rejected before any tool hooks run. Schema validation runs after `validating` gates and before tool preparation and execution, includes the received arguments in the error text, and emits the post-`afterExecute` result in `ToolResultEvent.output` so live events match persisted history.

- [#6078](https://github.com/MoonshotAI/kimi-code/pull/6078) [`2d03874`](https://github.com/MoonshotAI/kimi-code/commit/2d03874886918d11d2e08533485e2428a80b8b26) Thanks [@sailist](https://github.com/sailist)! - Normalize tool parameter schemas at registration by adding a missing top-level `type: 'object'` and empty `properties` when absent, so external tools with empty or untyped parameter schemas no longer fail strict provider validation.

- Updated dependencies [[`b2f47b8`](https://github.com/MoonshotAI/kimi-code/commit/b2f47b810f34881ba036776bfe984ee42565dc5d), [`4de5b72`](https://github.com/MoonshotAI/kimi-code/commit/4de5b7224b233e3a7419fabfbbc336c3bed30d39)]:
  - @moonshot-ai/core@0.3.1

## 0.7.0

### Minor Changes

- [#5509](https://github.com/MoonshotAI/kimi-code/pull/5509) [`df01263`](https://github.com/MoonshotAI/kimi-code/commit/df012634965362680ac6169afa315b071d1f4d21) Thanks [@sailist](https://github.com/sailist)! - External hooks parse `hookSpecificOutput.additionalContext`, `updatedInput`, and `updatedToolOutput` from hook stdout with per-field malformed markers and config-order merging. PreToolUse now runs as a native validating-phase tool hook so input rewrites are re-validated and re-prepared before guards and permission checks; PostToolUse awaits hooks and applies output replacement across the native result, prepared result, and truncation. SessionStart additionalContext is delivered to the main agent as a hidden injection-origin reminder through a session-scope stash consumed on agent creation or pushed to an existing agent. The Stop payload gains `response_text` (final assistant text of the ended turn), `transcript_path` (wire journal path after flush), and a truthful `stop_hook_active`.

- [#5495](https://github.com/MoonshotAI/kimi-code/pull/5495) [`b30c31d`](https://github.com/MoonshotAI/kimi-code/commit/b30c31d5efa5f63975eb54bd64f8ed0c86a36905) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add `POST /api/v1/capabilities/{capability_id}:request-permissions` to reopen the macOS Computer Use permission prompt and return refreshed permission status without running capability installation. Explicit requests wait up to 240 seconds for the user, coalesce concurrent calls for the same capability, and treat wait timeouts as unfinished permission state rather than execution errors.

- [#5333](https://github.com/MoonshotAI/kimi-code/pull/5333) [`a731006`](https://github.com/MoonshotAI/kimi-code/commit/a731006e0204ffb2aafd5eb5b4f24996fbaaa3d8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Introduce surface-scoped `experimental` / `beta` / `ga` flag stages and profile-isolated `[experimental.cli]` / `[experimental.desktop]` config buckets (with legacy flat `[experimental]` TOML normalization), register `context_inspector`, `session_mentions`, and `sidebar_multi_tab` alongside canonical `notify_user` for desktop and web surfaces, add non-destructive `beta` master resolution, expose `experimental_beta` (including `profile`) and `experimental_features` on `GET /api/v1/meta`, and add one-time startup migration for existing `KIMI_CODE_EXPERIMENTAL_FLAG=1` `tower` setups; `wait_for` now defaults to disabled unless enabled via `[experimental.cli] wait_for = true` or `KIMI_CODE_EXPERIMENTAL_WAIT_FOR=1`.

- [#5579](https://github.com/MoonshotAI/kimi-code/pull/5579) [`6c6021b`](https://github.com/MoonshotAI/kimi-code/commit/6c6021b89e556277b9456ab92f8c52e85143178a) Thanks [@Grapedge](https://github.com/Grapedge)! - Add managed OAuth workspace listing and switching endpoints, preserve upstream provider error codes on failed turns and OAuth profile responses, reload rotated OAuth refresh tokens in Remote Control tunnels, and clear cached Remote Control device sessions on workspace switches.

- [#5748](https://github.com/MoonshotAI/kimi-code/pull/5748) [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284) Thanks [@sailist](https://github.com/sailist)! - Enforce `policy.toml` model, permission-mode, tool, and permission-rule constraints across runtime switches and session resume/fork, falling back to allowed values with a warning when restored snapshots violate policy.

- [#5748](https://github.com/MoonshotAI/kimi-code/pull/5748) [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284) Thanks [@sailist](https://github.com/sailist)! - Append managed `AGENTS.md` and `rules/*.md` instructions to turn system prompts at request time without persisting them in session snapshots, and run managed `[[hooks]]` ahead of user and plugin hooks.

- [#5748](https://github.com/MoonshotAI/kimi-code/pull/5748) [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284) Thanks [@sailist](https://github.com/sailist)! - Add an OS-managed policy loader that reads administrator-owned `config.toml`, `config.d/*.toml`, `policy.toml`, `AGENTS.md`, and `rules/*.md` from the fixed platform managed root with symlink and write-permission trust checks, and applies managed configuration above user config, environment overlays, and runtime memory settings.

- [#5748](https://github.com/MoonshotAI/kimi-code/pull/5748) [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284) Thanks [@sailist](https://github.com/sailist)! - Register managed `mcp.json` as a read-only highest-priority `managed` MCP source in session source arbitration and enforce `[mcp]` allow/deny constraints before connecting.

- [#5748](https://github.com/MoonshotAI/kimi-code/pull/5748) [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284) Thanks [@sailist](https://github.com/sailist)! - Load organization-managed plugins read-only from `<osManagedRoot>/plugins/<dir>/` with recursive trust checks and fail-closed manifest validation, shadowing same-ID user plugins and blocking user mutations. Deliver managed plugin system prompts as request-time managed instructions, run managed plugin hooks and MCP servers (via the `managed-plugin` source) even under `allow_managed_only`, prioritize managed plugin skills and agents, and enforce `policy.toml [plugins]` constraints.

- [#5617](https://github.com/MoonshotAI/kimi-code/pull/5617) [`5f7f90a`](https://github.com/MoonshotAI/kimi-code/commit/5f7f90a98fe2e5d9ce21f1eabcb96699f26c7b93) Thanks [@RealKai42](https://github.com/RealKai42)! - The wire replay fold emits a `turn_ended` record for each `turn.ended` journal record, with the turn id, the end reason (`completed`, `cancelled`, `failed` or `blocked`), the error payload of a failed turn, and the time of the journal record. The record follows the messages of its turn; when the turn left a tool call without a result, it waits until that call's result is placed. It is dropped with its turn when the turn is undone, and a compaction that finishes after its turn ended still receives its result. Windowed replay reads `turn.ended` records.

- [#5204](https://github.com/MoonshotAI/kimi-code/pull/5204) [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d) Thanks [@Grapedge](https://github.com/Grapedge)! - Group implicit projects by git repository and trust them through their primary directory; a session started elsewhere in the repository keeps its own working directory.

- [#5521](https://github.com/MoonshotAI/kimi-code/pull/5521) [`ccbe111`](https://github.com/MoonshotAI/kimi-code/commit/ccbe111d7203de72eef4128ab478f13f92cec1f1) Thanks [@sailist](https://github.com/sailist)! - Enter swarm mode on the main agent when creating a session while `KIMI_CODE_SWARM` is truthy. Remove the swarm mode enter reminder and the `swarmReminderDelivered` replayable state while keeping legacy reminder history replayable.

- [#5292](https://github.com/MoonshotAI/kimi-code/pull/5292) [`8286e8f`](https://github.com/MoonshotAI/kimi-code/commit/8286e8f626bf56d5d56adec1e76f8a1cfb698b73) Thanks [@Grapedge](https://github.com/Grapedge)! - Add Git worktree creation, inspection, and removal, along with live session occupancy tracking, project-scoped session listing, and missing-directory turn reminders.

- [#5646](https://github.com/MoonshotAI/kimi-code/pull/5646) [`9304e3b`](https://github.com/MoonshotAI/kimi-code/commit/9304e3b26dc67cecbcdccc5c6af584f26713cf4c) Thanks [@Grapedge](https://github.com/Grapedge)! - Support relocating an idle local session to another working directory within the same project while preserving the prompt cache prefix and disclosing working-directory and instruction changes through a turn reminder.

### Patch Changes

- [#5244](https://github.com/MoonshotAI/kimi-code/pull/5244) [`63338e9`](https://github.com/MoonshotAI/kimi-code/commit/63338e9d06ff31ca4a37c0af1dfba195ff66ab63) Thanks [@RealKai42](https://github.com/RealKai42)! - Pass the starting turn's abort signal to prompt-submit hooks and use it for the UserPromptSubmit external hook, so cancelling the turn while the hook runs terminates the hook process and discards its result instead of reminding a block result into the next turn and emitting a hook result event.

- [#5585](https://github.com/MoonshotAI/kimi-code/pull/5585) [`a4bc573`](https://github.com/MoonshotAI/kimi-code/commit/a4bc57319e1ed0840ab5a3217d718b23443fbce8) Thanks [@RealKai42](https://github.com/RealKai42)! - Record a tool's duration in the session journal only when the tool actually ran. A tool that a permission rule denied, or that a stop cut off before it started, was journaled with a duration of 0, so a resumed session showed it to the model with a `Wall time` line it never had live and broke the prompt cache prefix.

- [#5450](https://github.com/MoonshotAI/kimi-code/pull/5450) [`48d7cab`](https://github.com/MoonshotAI/kimi-code/commit/48d7cab2e9c97a22cd9bb985ef17798b7749b578) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Start side-question (`btw`) agents in the permission mode the main agent is using instead of the configured default.

- [#5394](https://github.com/MoonshotAI/kimi-code/pull/5394) [`4d833db`](https://github.com/MoonshotAI/kimi-code/commit/4d833dbe5d75f6ab208d4fb904280051ba6f8696) Thanks [@RealKai42](https://github.com/RealKai42)! - Honor prompt cancellation while a turn is starting and preserve subsequent queued prompts.

- [#5662](https://github.com/MoonshotAI/kimi-code/pull/5662) [`59b372d`](https://github.com/MoonshotAI/kimi-code/commit/59b372df009792c7f7208e58d2fc10bbfc11cd05) Thanks [@RealKai42](https://github.com/RealKai42)! - Store local directories in one form: project roots, the work directory of a new local session and the directory it is pinned to drop trailing separators and use forward slashes on Windows, except Windows device paths starting with `\\?\` or `\\.\`, which are kept as written. Project catalogs, session metadata, session index rows and scan cache entries, and resumed or forked sessions written by older versions are read in the same form. On Windows this also changes the directory that hooks, MCP servers and the model see for managed projects, projects outside a git repository and sessions pinned to a worktree or subdirectory. Project ids are unchanged, and remote sessions keep their paths as given. The first start after upgrading rebuilds the session index once when stored project roots change form.

- [#5538](https://github.com/MoonshotAI/kimi-code/pull/5538) [`2def6b4`](https://github.com/MoonshotAI/kimi-code/commit/2def6b449c0cdf0192c13ec5b544ee04ec9e0efb) Thanks [@7Sageer](https://github.com/7Sageer)! - Compaction no longer trims the oldest messages before its first request when the history fits the context window but leaves less than a full completion budget; it sends the whole history and the completion budget shrinks to the room left. A summary truncated because the window left no room for it shrinks the request the same way a context-overflow rejection does, while any other truncated summary fails the compaction without a retry. Empty or thinking-only summaries are retried with the same request instead of dropping the oldest message. A history larger than the window now relies on the provider's context-overflow error to shrink, so after switching to a model with a much smaller window, compaction can fail once the overflow shrink steps run out.

- [#5478](https://github.com/MoonshotAI/kimi-code/pull/5478) [`e74f142`](https://github.com/MoonshotAI/kimi-code/commit/e74f14284ea59978506fa0bc7f704bc23c79c618) Thanks [@RealKai42](https://github.com/RealKai42)! - Record why a context compaction failed on `full_compaction.cancel` and project it as a failed compaction item with its `error` in KAP conversations.

- [#5639](https://github.com/MoonshotAI/kimi-code/pull/5639) [`c5d039d`](https://github.com/MoonshotAI/kimi-code/commit/c5d039d2ae29430712ecf6e7438e0e6b4f1f93fa) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Estimate the compacted summary size from the retained summary text instead of the provider completion token count whenever thinking is enabled, the compaction reply contains thinking blocks, or the provider omits usage, so discarded reasoning tokens and missing usage no longer skew the post-compaction token count or the rebased token-counting anchor.

- [#5785](https://github.com/MoonshotAI/kimi-code/pull/5785) [`83fa756`](https://github.com/MoonshotAI/kimi-code/commit/83fa7566e55579a8b2978390fcbbe86aa62bbcac) Thanks [@sailist](https://github.com/sailist)! - Plan config.toml writes from TOML AST ranges across quoted keys, dotted keys, dates, inline tables, and comments, and log a warning if full-file serialization is used.

- [#5657](https://github.com/MoonshotAI/kimi-code/pull/5657) [`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864) Thanks [@RealKai42](https://github.com/RealKai42)! - Describe an invalid config section in one line that names the section and each failing key path as written in config.toml, instead of embedding the raw validation error JSON.

- [#5657](https://github.com/MoonshotAI/kimi-code/pull/5657) [`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the warnings for invalid config sections when a reload finds config.toml unchanged, instead of clearing them until the file changes again.

- [#5562](https://github.com/MoonshotAI/kimi-code/pull/5562) [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546) Thanks [@Grapedge](https://github.com/Grapedge)! - Forward upstream provider error codes on LLM status errors and skip 401 token refresh recovery for non-recoverable codes.

- [#5576](https://github.com/MoonshotAI/kimi-code/pull/5576) [`cad77bf`](https://github.com/MoonshotAI/kimi-code/commit/cad77bfb1013efb72114e90f3cafef8a5d047535) Thanks [@RealKai42](https://github.com/RealKai42)! - Check that the system prompt was rendered for the session's working directory by comparing the two as the same directory instead of as identical strings, so a Windows session whose working directory is spelled with forward slashes or a different drive-letter case gets the date reminder and the reminder when the date changes.

- [#5592](https://github.com/MoonshotAI/kimi-code/pull/5592) [`10cbda8`](https://github.com/MoonshotAI/kimi-code/commit/10cbda8cc3f4e39e860caba6f321c26023a4e196) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Render dynamic tool replacements in removal-then-addition order and normalize persisted replacement reminders during request projection.

- [#5454](https://github.com/MoonshotAI/kimi-code/pull/5454) [`5b4fa96`](https://github.com/MoonshotAI/kimi-code/commit/5b4fa96cb8a2ac3bd9398e4d5ffba93b7e631d47) Thanks [@RealKai42](https://github.com/RealKai42)! - Wait for an automatic compaction that is already running before starting the next step, so a `compaction_trigger_ratio` below the blocking threshold compacts at that ratio instead of racing the step and discarding the summary. When a turn waits on a compaction that is discarded because history changed, compact the current history again instead of ending the turn as cancelled.

- [#5452](https://github.com/MoonshotAI/kimi-code/pull/5452) [`90c3ca6`](https://github.com/MoonshotAI/kimi-code/commit/90c3ca6b01d2cd837b1f461eca4e6ecf4f316fe3) Thanks [@RealKai42](https://github.com/RealKai42)! - Pass `--no-require-git` to fd file suggestions so `.gitignore` files apply outside a git repository, as they already do for the ripgrep and filesystem strategies. When fd rejects its arguments, as releases before 8.7 do, fall back to ripgrep or the filesystem walk and stop using that fd for the session instead of returning no suggestions.

- [#5741](https://github.com/MoonshotAI/kimi-code/pull/5741) [`7ed0981`](https://github.com/MoonshotAI/kimi-code/commit/7ed09816db7ae7c7887badbed9206d68592c1650) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Bound feedback storage part uploads to five minutes, raise upload URL and completion timeouts to 30s and 60s with bounded completion retries, support per-request proxy dispatchers, retry transient session export file locks while skipping locked non-core files, and report proxy, retry, and skipped-file counters in upload telemetry.

- [#5665](https://github.com/MoonshotAI/kimi-code/pull/5665) [`5292a6e`](https://github.com/MoonshotAI/kimi-code/commit/5292a6e21f16afdf07269fdcceeb468beed27ccf) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Register the feedback_attachment_upload telemetry event and expose typed HTTP, missing-ETag, and timeout errors for feedback archive part uploads.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Add a 30-second deadline to FetchURL execution across provider fallback, redirects, and response body reads, returning a timeout error while preserving user cancellation.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Connect direct HTTPS FetchURL requests over TCP before starting TLS so failed dual-stack candidates reject as request errors instead of crashing the process.

- [#5182](https://github.com/MoonshotAI/kimi-code/pull/5182) [`859b5f0`](https://github.com/MoonshotAI/kimi-code/commit/859b5f019c2f257821cad01377d687af84f3719c) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Expose environment-provided values during configuration inspection and preserve explicit print-mode overrides that match registered defaults.

- [#5599](https://github.com/MoonshotAI/kimi-code/pull/5599) [`a271189`](https://github.com/MoonshotAI/kimi-code/commit/a27118918d9d170bf7b003d5a5dc058a0518d5e8) Thanks [@sailist](https://github.com/sailist)! - Keep withdrawn prompts out of turn-input matching and pair legacy steered follow-ups with their original messages before normalization for restoration, replay, and turn-based forks.

- [#5779](https://github.com/MoonshotAI/kimi-code/pull/5779) [`3509858`](https://github.com/MoonshotAI/kimi-code/commit/3509858e33f0d3c870fd959965d796b3216a7669) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Allow hosts to override the local URL fetcher used for direct fetching and remote-service fallbacks.

- [#5505](https://github.com/MoonshotAI/kimi-code/pull/5505) [`d98f858`](https://github.com/MoonshotAI/kimi-code/commit/d98f858e15d2a0d45bc5142d1dc79b39feaa2a3d) Thanks [@7Sageer](https://github.com/7Sageer)! - Session locks and session presence markers now detect reused pids on both POSIX (via `ps` process start time) and Windows (via a per-process named pipe recorded in an optional `liveness` field; legacy locks without `liveness` still fall back to the boot-time comparison).

- [#5541](https://github.com/MoonshotAI/kimi-code/pull/5541) [`c9ab894`](https://github.com/MoonshotAI/kimi-code/commit/c9ab8947206a48d3710b7edab03a5a180c617c9b) Thanks [@sailist](https://github.com/sailist)! - Unify model and provider configuration, catalog queries, protocol metadata, and requester creation into a single app-scoped provider catalog service. Run normal turns and side requests such as prompt prediction and compaction through the loop's shared LLM requester, policies, and run observation hooks instead of requester decorators.

- [#5487](https://github.com/MoonshotAI/kimi-code/pull/5487) [`b8f4b35`](https://github.com/MoonshotAI/kimi-code/commit/b8f4b356dd6b000ec61f1f8c44348ced59bef0c9) Thanks [@RealKai42](https://github.com/RealKai42)! - On macOS, emit one root invalidation shortly after a native file watch starts, so changes made while the FSEvents stream is still starting are no longer lost.

- [#5762](https://github.com/MoonshotAI/kimi-code/pull/5762) [`8b154cb`](https://github.com/MoonshotAI/kimi-code/commit/8b154cb6b06f007eb41cf072f0e6c853db3d6858) Thanks [@sailist](https://github.com/sailist)! - Support `hookSpecificOutput.additionalContext` in `UserPromptSubmit` hooks and harden organization-managed policy arbitration, configuration fragment merging, Windows managed directory protection, and resume fallback warnings.

- [#5555](https://github.com/MoonshotAI/kimi-code/pull/5555) [`25b3431`](https://github.com/MoonshotAI/kimi-code/commit/25b343109e15acaadcbc3df2457f6071ad2a3264) Thanks [@sailist](https://github.com/sailist)! - Manage MCP sources per session with priority-ordered registration and per-source enable/disable controls (`disabledMcpSources` on session create/resume), support partial project overrides restricted to `enabled`, `deferred`, `enabledTools`, and `disabledTools`, elect a single winning source per server before connecting with ref-counted shared project connections, and freeze the MCP baseline from startup configs so runtime-registered sources never alter the tool set inherited by fork and btw agents.

- [#5433](https://github.com/MoonshotAI/kimi-code/pull/5433) [`357a311`](https://github.com/MoonshotAI/kimi-code/commit/357a3118c5cebea4991fa4c6beb4d6db251499e5) Thanks [@sailist](https://github.com/sailist)! - Treat MCP server tools as deferred by default (opt out per server with `deferred: false` or globally with `[mcp] default_deferred = false`), add `[mcp] startup_wait_ms` / `KIMI_MCP_STARTUP_WAIT_MS` (default 2000ms, `0` skips waiting) to bound how long loop initialization waits for initial MCP discovery without cancelling pending connections, expose late-connected deferred tools inline for models without dynamic loading, and stop automatic background retries for initial stdio startup failures while keeping retries for remote startup failures and established connection drops.

- [#5342](https://github.com/MoonshotAI/kimi-code/pull/5342) [`4f4dde7`](https://github.com/MoonshotAI/kimi-code/commit/4f4dde7b8f008efa0483bde2ab3fb8111ddb1852) Thanks [@sailist](https://github.com/sailist)! - Refresh available MCP tools when a server announces a tool list change.

- [#5573](https://github.com/MoonshotAI/kimi-code/pull/5573) [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339) Thanks [@RealKai42](https://github.com/RealKai42)! - Relative `extra_skill_dirs` entries now resolve against the project root of the primary directory, the working directory and every shared additional directory, primary first, instead of only the working directory, so their skills and skill roots appear for every directory of a multi-directory workspace; the extra source reloads when the workspace directory set changes while extra dirs are configured, and source changes that arrive together are reloaded and merged once, so listeners see the final catalog on the first change event. Explicit skill dirs keep resolving against the working directory only.

- [#5745](https://github.com/MoonshotAI/kimi-code/pull/5745) [`e3184e1`](https://github.com/MoonshotAI/kimi-code/commit/e3184e1590746e0f4ef853f6ad25947783625e69) Thanks [@7Sageer](https://github.com/7Sageer)! - Allow resuming a session read-only while another process holds its lock even when background tasks have undelivered terminal notifications, and mark read-only sessions stale on subsequent write attempts so callers reload under the lock and reconcile pending task notifications before writing.

- [#5659](https://github.com/MoonshotAI/kimi-code/pull/5659) [`d0a3bbe`](https://github.com/MoonshotAI/kimi-code/commit/d0a3bbe172a048a38228a6f15fb0434481f17cb6) Thanks [@RealKai42](https://github.com/RealKai42)! - Record each tool call's position in the assistant message in the session journal, and restore a step's tool calls and their results in that order. A tool call was journaled when it started or, if it never started, when its result arrived, and a restored step kept that order. So a parallel batch in which a permission rule denied one call came back reordered, and the first request after a restart or `/reload` broke the prompt cache prefix from that step on. Sessions written by older versions are restored as before.

- [#5778](https://github.com/MoonshotAI/kimi-code/pull/5778) [`d9284c0`](https://github.com/MoonshotAI/kimi-code/commit/d9284c04e219b06c94dd627815940672811c23c7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Wait for registered plugin agent profile loaders before completing plugin reload delivery.

- [#5206](https://github.com/MoonshotAI/kimi-code/pull/5206) [`c6dec96`](https://github.com/MoonshotAI/kimi-code/commit/c6dec96ae1713925ba8d02b09f1ecdb21c9d2cab) Thanks [@Grapedge](https://github.com/Grapedge)! - Rename the Workspace concept in code to Project; on-disk formats, KAP fields and behavior are unchanged.

- [#5447](https://github.com/MoonshotAI/kimi-code/pull/5447) [`9c57872`](https://github.com/MoonshotAI/kimi-code/commit/9c57872e91b33a5c0b01bb1458df7a6a675e64d5) Thanks [@RealKai42](https://github.com/RealKai42)! - Allow prompt callers to opt out of queueing and receive a busy error before submission.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Importing a models.dev catalog entry accepts an optional display name: an omitted one keeps the name an existing provider has, and an empty one clears it.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add an optional `display_name` to provider config, and return it as `display_name` on provider catalog items. Re-importing a models.dev catalog entry keeps a display name the user set, and an import now fails instead of overwriting a model alias key that belongs to another provider. Logging in again keeps a display name the user set on the managed provider. A model whose provider is not configured now counts as a missing configured model, and its error carries the model and provider names.

- [#5532](https://github.com/MoonshotAI/kimi-code/pull/5532) [`0235ca0`](https://github.com/MoonshotAI/kimi-code/commit/0235ca0c06d0f80ea8324c3cb557c4fe99ce1403) Thanks [@RealKai42](https://github.com/RealKai42)! - Release the environment lease when a git, gh or ripgrep command fails to start, so removing that environment no longer waits out the lease drain timeout.

- [#5782](https://github.com/MoonshotAI/kimi-code/pull/5782) [`8bf8ba3`](https://github.com/MoonshotAI/kimi-code/commit/8bf8ba3c8d50e4736dcdb9c0242a0d0546c0e50d) Thanks [@7Sageer](https://github.com/7Sageer)! - Add the session mode (`interactive` or `non_interactive`) to Kimi provider request metadata to distinguish non-interactive sessions such as `kimi -p` runs.

- [#5635](https://github.com/MoonshotAI/kimi-code/pull/5635) [`a6ac07d`](https://github.com/MoonshotAI/kimi-code/commit/a6ac07d130dba5d9ab8e80e38d3e6dbd2be39cb0) Thanks [@sailist](https://github.com/sailist)! - Restore an agent's recorded initial tool baseline verbatim from its session journal when resuming instead of recomputing or re-filtering it against the current environment, preserving inherited subagent baselines without duplicate writes for unchanged baselines. Older sessions without a recorded baseline still derive it from their initial tool catalog under their session policy, and disabled tools remain blocked at execution time.

- [#5573](https://github.com/MoonshotAI/kimi-code/pull/5573) [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339) Thanks [@RealKai42](https://github.com/RealKai42)! - A resumed main agent now runs the same change checks as `/reload` at the first step after its state is restored, and again at the first step after an undo: it compares the current skill listing, AGENTS.md files, subagent list and project directories with what it last recorded and sends the matching reminders, so changes made while the session was closed (for example a folder added to a multi-directory project) reach the model. Restoring itself records nothing new, and a session whose recorded skill listing differs only because an older version rendered it in another format receives the current listing once.

- [#5649](https://github.com/MoonshotAI/kimi-code/pull/5649) [`da8bdbb`](https://github.com/MoonshotAI/kimi-code/commit/da8bdbb8a5ed87ec011ecac1e36803477a92a2da) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the experimental Auto Review feature, restore permission policy evaluation without a mode override, and drop the reviewer hook from the permission gate.

- [#5387](https://github.com/MoonshotAI/kimi-code/pull/5387) [`1f5ed30`](https://github.com/MoonshotAI/kimi-code/commit/1f5ed305582cac356ccc514235c730f64c292aaf) Thanks [@liruifengv](https://github.com/liruifengv)! - Allow embedded hosts to select a Windows Bash executable and scope its environment to that process instead of changing the host environment.

- [#5413](https://github.com/MoonshotAI/kimi-code/pull/5413) [`fdd8d24`](https://github.com/MoonshotAI/kimi-code/commit/fdd8d245aca7ec04ee65b53419e415804c6ba648) Thanks [@RealKai42](https://github.com/RealKai42)! - Invalidate shared session scans on deletion and order index writes so removed sessions stay out of list results.

- [#5494](https://github.com/MoonshotAI/kimi-code/pull/5494) [`e30834a`](https://github.com/MoonshotAI/kimi-code/commit/e30834aab1403b0c0ae687621a870fc48b7c7370) Thanks [@RealKai42](https://github.com/RealKai42)! - Include the metadata document a session writes while loading in the pending metadata writes that draining waits for, so a close that starts before loading finishes no longer races that write.

- [#5709](https://github.com/MoonshotAI/kimi-code/pull/5709) [`6173962`](https://github.com/MoonshotAI/kimi-code/commit/617396220423ccb1a3ef538567725f47be7075da) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Include `experimental_beta` on `session_started` telemetry across engine and harness session openers to record whether the host profile's Beta master switch is active.

- [#5620](https://github.com/MoonshotAI/kimi-code/pull/5620) [`2c5ce9a`](https://github.com/MoonshotAI/kimi-code/commit/2c5ce9af4534e34101a5fc0b269f8e7375bce253) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Reuse native filesystem watchers across subscriptions with the same runtime, resolved path and recursive mode.

- [#5618](https://github.com/MoonshotAI/kimi-code/pull/5618) [`26c2240`](https://github.com/MoonshotAI/kimi-code/commit/26c22409910da4366029937ae24255d3ddbcd48c) Thanks [@liruifengv](https://github.com/liruifengv)! - Use slash-command labels for skill-opening and forked prompts when display text is empty or no extra user text is present so session titles and last prompts are always recorded, and include user-invoked slash skills without their expanded instructions in title excerpts so titles can be generated after the first turn.

- [#5460](https://github.com/MoonshotAI/kimi-code/pull/5460) [`46beafd`](https://github.com/MoonshotAI/kimi-code/commit/46beafd3da53441749d6d0ceadebad7f75b320e8) Thanks [@RealKai42](https://github.com/RealKai42)! - Include the `turn.step.stream_reset` event in the public agent event type. The engine already published it whenever a retried model request discarded a partly streamed response.

- [#5638](https://github.com/MoonshotAI/kimi-code/pull/5638) [`1f2f714`](https://github.com/MoonshotAI/kimi-code/commit/1f2f71446afd323119650e99b5466aaa29bc0ebb) Thanks [@sailist](https://github.com/sailist)! - Keep the session's top-level tool list frozen to the startup baseline for models without dynamic tool loading: MCP tools from servers that finish connecting after the startup wait and tools added mid-session are announced in reminders only instead of being appended to the request tool list, so prompt cache prefixes stay valid. Models without dynamic tool loading can no longer call those late-discovered tools in the current session; increase `[mcp] startup_wait_ms` (or `KIMI_MCP_STARTUP_WAIT_MS`) so slow servers join the baseline, or start a new session.

- [#5583](https://github.com/MoonshotAI/kimi-code/pull/5583) [`74475df`](https://github.com/MoonshotAI/kimi-code/commit/74475dfb1a68effddb587ff05c10d843f46ffd77) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop a background subagent cleanly when its session shuts down: the task notification no longer reports "[object Object]" as the stop reason, and stopping its child tasks no longer looks up services on the subagent scope after that scope was disposed.

- [#5749](https://github.com/MoonshotAI/kimi-code/pull/5749) [`dae55c9`](https://github.com/MoonshotAI/kimi-code/commit/dae55c916d9ea10fea5853b1aa2522b2a8a141a3) Thanks [@sailist](https://github.com/sailist)! - Classify runtime tool updates by parameter schema and description instead of the full version signature: ignore disclosure-only or source-only differences, deliver description-only updates as a reminder with the new description without unloading the tool or requiring reselection, and keep the existing reload gate and frozen-baseline reminder for parameter changes.

- [#5640](https://github.com/MoonshotAI/kimi-code/pull/5640) [`2799623`](https://github.com/MoonshotAI/kimi-code/commit/27996233a18748d5644dc5d3fada4b0e98648be1) Thanks [@RealKai42](https://github.com/RealKai42)! - Render a tool result's note the same way after a session is restored as it was sent live. Live, the note follows the output as its own text part; a restored result merged the note into a single-part output with a newline (and turned an empty output into the empty status first), so Write, Edit and other results with a note broke the prompt cache prefix on the first request after a restart or `/reload`.

- [#5730](https://github.com/MoonshotAI/kimi-code/pull/5730) [`d4f14dd`](https://github.com/MoonshotAI/kimi-code/commit/d4f14dda086bdede47bd656386500981e2ba85a5) Thanks [@7Sageer](https://github.com/7Sageer)! - Fold every loadable-tool change recorded since the last announcement into one added/removed delta instead of announcing one change per step. After compaction drops the persisted announcements, the first request now states the whole difference to the current catalog instead of replaying the change log from the start, where tools already disconnected were announced as new. A tool added and removed inside the window is omitted, and a same-name version change keeps its removed and added pair.

- [#5479](https://github.com/MoonshotAI/kimi-code/pull/5479) [`59dda4a`](https://github.com/MoonshotAI/kimi-code/commit/59dda4ada5a5f0b621d156e580fa9b9032b611bf) Thanks [@RealKai42](https://github.com/RealKai42)! - Check whether a Tower state or inbox lock holder is still alive before taking the git-backed stale-lock reaper guard, so callers waiting on a live holder no longer spawn git processes on every stale check.

- [#5481](https://github.com/MoonshotAI/kimi-code/pull/5481) [`b31ad09`](https://github.com/MoonshotAI/kimi-code/commit/b31ad09c4fead200f583f520bdb2a2fe73fb7de0) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Fix Tower mode mutual exclusion with Plan, Swarm, and Goal modes, and remove the NotifyUser tool from Tower worker profiles.

- [#5416](https://github.com/MoonshotAI/kimi-code/pull/5416) [`932e6fe`](https://github.com/MoonshotAI/kimi-code/commit/932e6fe4ffa954d0d9d27b1d10c37a39a836e153) Thanks [@7Sageer](https://github.com/7Sageer)! - Inject the truncated Bash tool result with its saved-output pointer into conversation context for local `!` shell commands instead of the raw output stream, while still returning full stdout to callers.

- [#5626](https://github.com/MoonshotAI/kimi-code/pull/5626) [`18fdf03`](https://github.com/MoonshotAI/kimi-code/commit/18fdf030913e8945702521bead84e69a91433192) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Keep implicit turn-input pairing within compatible origins while preserving explicit message identifiers.

- [#5544](https://github.com/MoonshotAI/kimi-code/pull/5544) [`71b385b`](https://github.com/MoonshotAI/kimi-code/commit/71b385b4473233b0d636b10e6cf50d21497f6821) Thanks [@RealKai42](https://github.com/RealKai42)! - Undo no longer fails with `Wire journal changed while the undo switch triple was appended` when another record is written to the session journal while the undo reads it. The branch switch now reads again until nothing was written or queued during the read, so its three records land on the lines it computed, and the check after writing looks only at those lines, so a record written right after them no longer fails the undo. Before, a failed undo had already written its records: the journal on disk had the turn undone while the running session still showed it.

- [#5708](https://github.com/MoonshotAI/kimi-code/pull/5708) [`c90910b`](https://github.com/MoonshotAI/kimi-code/commit/c90910b77b2a7cfd82d3ed398f82361e4155020f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Expose the `wait_for` experimental flag on the `desktop` and `web` surfaces and normalize legacy flat `[experimental] wait_for` entries into both host profiles.

- [#5754](https://github.com/MoonshotAI/kimi-code/pull/5754) [`e88cccc`](https://github.com/MoonshotAI/kimi-code/commit/e88ccccfd8db7eed5c096b0fb2627e26c6195f99) Thanks [@sailist](https://github.com/sailist)! - Restore background task history and completion notifications from a streamed metadata pass that retains only branch switches and task records, shared across one restore generation, instead of materializing the full wire log three extra times.

- Updated dependencies [[`42dc696`](https://github.com/MoonshotAI/kimi-code/commit/42dc696f084a984c800d08bf1fe889f9d3a7d082), [`4d833db`](https://github.com/MoonshotAI/kimi-code/commit/4d833dbe5d75f6ab208d4fb904280051ba6f8696), [`df01263`](https://github.com/MoonshotAI/kimi-code/commit/df012634965362680ac6169afa315b071d1f4d21), [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546), [`7ed0981`](https://github.com/MoonshotAI/kimi-code/commit/7ed09816db7ae7c7887badbed9206d68592c1650), [`6c6021b`](https://github.com/MoonshotAI/kimi-code/commit/6c6021b89e556277b9456ab92f8c52e85143178a), [`13b273f`](https://github.com/MoonshotAI/kimi-code/commit/13b273f487c2bbab214c77e1274a6846d7c7c8d0), [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546), [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d), [`6214c0a`](https://github.com/MoonshotAI/kimi-code/commit/6214c0afa366225f4b0bf27a60688c7b977b7963), [`63ed5a8`](https://github.com/MoonshotAI/kimi-code/commit/63ed5a898fce429f14a74a36b372c0142c4039f7), [`4d21e4d`](https://github.com/MoonshotAI/kimi-code/commit/4d21e4d4d148c673864c23176a5b5cf544336fc9)]:
  - @moonshot-ai/core@0.3.0
  - @moonshot-ai/kimi-code-oauth@0.6.0

## 0.6.3

### Patch Changes

- [#5516](https://github.com/MoonshotAI/kimi-code/pull/5516) [`0a9c794`](https://github.com/MoonshotAI/kimi-code/commit/0a9c794c0dadf383b9f19955280be8d6c7e26421) Thanks [@sailist](https://github.com/sailist)! - Emit native tool unload messages only for dynamic tools whose schemas were declared by earlier system messages in the same request and have not been unloaded since, without rewriting persisted history.

- Updated dependencies [[`4849d86`](https://github.com/MoonshotAI/kimi-code/commit/4849d86dcf1adddacef67b3fd539a0f22c44c246)]:
  - @moonshot-ai/core@0.2.1

## 0.6.2

### Patch Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Truncate the model-visible foreground output in the Bash tool's background-detach acknowledgement to the standard tool-result cap; the full output remains available through the task output log and TaskOutput.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically approve statically verified read-only Bash commands in Always Ask mode. Add an `ask` permission rule to keep confirming them.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Migrate the existing JSONL storage layer into the core package without changing persistence behavior.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Wait for initial MCP discovery to settle before pinning the agent loop's tool baseline, so tools from slow-starting MCP servers stay visible for the whole session. Loop start is now the single point that waits for MCP readiness; the per-step and per-tool-call waits are removed.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `POST /api/v1/sessions/{session_id}/agents/{agent_id}:close` (advertised via `meta.capabilities.agent_close`) backed by `ISessionBtwService.close`, `IAgentLifecycleService.removeById`, and `ISessionMetadata.unregisterAgent` to abort and remove side-channel (`btw`) agents.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Support unloading removed tool declarations for the Kimi provider.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Delay loop initialization until the first operation for new agents and restore persisted agents immediately.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Start a project's MCP servers only while a session or an MCP listing uses them, and never after their session or project has closed.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Label user media from session metadata at request time, preserve per-attachment labels on provider retries, and save media referenced by direct steering messages.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Recover conversations when an uploaded image or video can no longer be read: after a matching provider 400, the failed upload is confirmed via the file status endpoint, permanently marked to skip re-upload, and resent inline from the local original.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix approved plan reviews being reported as rejected tool calls: an approved plan now exits plan mode through normal tool execution and returns the approved plan as a successful result, instead of an error-marked rejection.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Run the plan-mode tool guard on the native tool-executor hook chain: plan approvals are awaited inline in the starting hook instead of being deferred through the legacy two-phase event emitter.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically reclaim session locks recorded under a different hostname. Shared state directories no longer protect live holders across machines or containers.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Record measured tool durations in tool message attributes, so turn, compaction, and resumed requests carry the same tool result timing.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the experimental context-forking branch from `Agent` and `AgentSwarm` subagent spawning, including its flag, schema parameter, compatibility checks, and telemetry field.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Preserve the raw tool call argument bytes in recorded loop events so resumed sessions rebuild assistant messages identical to the live ones, including malformed or empty arguments.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `GET /api/v1/sessions/{session_id}/context/summary`, `/context/items`, and `/context/items/{item_id}`, which return an unresolved read-only snapshot of the agent's system prompt, baseline tool definitions, and raw messages for context inspection and token estimation.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Mark the session metadata `cwd` field as deprecated in generated schemas, and drop the legacy session wire-field type that no longer has callers.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the `model` parameter static in subagent tool schemas, deliver available subagent models via `<system-reminder>` messages instead of tool descriptions, and reject invalid or resume-time `model` arguments with explicit errors.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Register Tower mode tools as deferred tools when Tower mode is enabled and unload them when it is disabled, so Tower mode can be toggled at any time in a session.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Unify how history is obtained within the agent scope.

- Updated dependencies [[`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7)]:
  - @moonshot-ai/core@0.2.0

## 0.6.1

### Patch Changes

- [#5246](https://github.com/MoonshotAI/kimi-code/pull/5246) [`f81c924`](https://github.com/MoonshotAI/kimi-code/commit/f81c924b1d70f963b0dc094bcb6859e446c37a49) Thanks [@liruifengv](https://github.com/liruifengv)! - Identify built-in MCP authorization calls and report reconnection and timeout states without appending authorization URLs to failed results.

- [#5300](https://github.com/MoonshotAI/kimi-code/pull/5300) [`fce3af9`](https://github.com/MoonshotAI/kimi-code/commit/fce3af9e694a5a572699546ebe8e28ccf004ed88) Thanks [@Grapedge](https://github.com/Grapedge)! - Record model attribution for reply feedback and support cancellable multipart feedback uploads.

- Updated dependencies [[`fce3af9`](https://github.com/MoonshotAI/kimi-code/commit/fce3af9e694a5a572699546ebe8e28ccf004ed88)]:
  - @moonshot-ai/kimi-code-oauth@0.5.1

## 0.6.0

### Minor Changes

- [#4457](https://github.com/MoonshotAI/kimi-code/pull/4457) [`e2ad1dc`](https://github.com/MoonshotAI/kimi-code/commit/e2ad1dcf214337ecfb5ca160fa36d5ef73560ab6) Thanks [@liruifengv](https://github.com/liruifengv)! - Allow file listings to expose symlinked directories and optionally follow symlinks outside the workspace.

### Patch Changes

- [#4527](https://github.com/MoonshotAI/kimi-code/pull/4527) [`1853dae`](https://github.com/MoonshotAI/kimi-code/commit/1853dae4ff54b36da878a08c86a7088bde0114a8) Thanks [@liruifengv](https://github.com/liruifengv)! - Add batched, folder-scoped Git and pull request queries for multi-root workspace panels.

- [#4525](https://github.com/MoonshotAI/kimi-code/pull/4525) [`8019337`](https://github.com/MoonshotAI/kimi-code/commit/80193374ebb47973a97d21d0b4ce4c27128eee82) Thanks [@liruifengv](https://github.com/liruifengv)! - Support digest-verified marketplace plugin installation and preserve OAuth credentials across configuration changes.

## 0.5.1

### Patch Changes

- Updated dependencies [[`9f0693b`](https://github.com/MoonshotAI/kimi-code/commit/9f0693becb63a329cbf764325688448e76f40922)]:
  - @moonshot-ai/kimi-code-oauth@0.5.0

## 0.5.0

### Minor Changes

- [#4058](https://github.com/MoonshotAI/kimi-code/pull/4058) [`5b93669`](https://github.com/MoonshotAI/kimi-code/commit/5b936697670ed15444bcb4720bd91e6ee776a941) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an `allow_ignored_globs` option to the workspace `fs:list` request: matching entries are listed even when gitignored, ignored ancestor directories of a match stay traversable, and dot-path allowances require `show_hidden: true`.

### Patch Changes

- [#4058](https://github.com/MoonshotAI/kimi-code/pull/4058) [`5b93669`](https://github.com/MoonshotAI/kimi-code/commit/5b936697670ed15444bcb4720bd91e6ee776a941) Thanks [@liruifengv](https://github.com/liruifengv)! - Match workspace fs globs (`include_globs`, `exclude_globs`, `allow_ignored_globs`) with the standard picomatch engine: `a/**/b` no longer matches paths like `a/xxb`, and `a/**` now also matches `a` itself.

## 0.4.3

### Patch Changes

- [#3341](https://github.com/MoonshotAI/kimi-code/pull/3341) [`9fa1e77`](https://github.com/MoonshotAI/kimi-code/commit/9fa1e77df5794cebaa3eb09d01bbe174d55e5a28) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the `${now}` variable from the system prompt template variable table.

## 0.4.2

### Patch Changes

- [#3289](https://github.com/MoonshotAI/kimi-code/pull/3289) [`f143130`](https://github.com/MoonshotAI/kimi-code/commit/f143130c072e9dba8d60ef40c49d4305b93ab2fe) Thanks [@liruifengv](https://github.com/liruifengv)! - Carry the orchestrator's prompt on subagent turns: `isDisplayablePromptOrigin` now accepts `system_trigger/subagent`, so live `turn.started` events include the prompt, and cold rebuild folds the opening input (text and attachments) into turns opened by subagent run messages. Other system triggers (goal_continuation, stop_hook, loadable-tools) remain promptless.

## 0.4.1

### Patch Changes

- [#3109](https://github.com/MoonshotAI/kimi-code/pull/3109) [`f1208c8`](https://github.com/MoonshotAI/kimi-code/commit/f1208c8d7241e8ef428d83ff235f5a218911b342) Thanks [@liruifengv](https://github.com/liruifengv)! - Rework the session title excerpts: rebalance the segment budgets toward user prompts (400 chars each, assistant 300), cap each prompt in the `user_prompts` excerpt, and compose the `digest` excerpt from the full conversation arc — every natural-language user prompt in the live window paired with its own turn's final assistant text, interleaved chronologically, within per-segment caps and a 3000-char total budget (middle turns elided).

## 0.4.0

### Minor Changes

- [#2351](https://github.com/MoonshotAI/kimi-code/pull/2351) [`6be2697`](https://github.com/MoonshotAI/kimi-code/commit/6be26978b123bacf1c5ebce52bbeb6f7b7ff0629) Thanks [@7Sageer](https://github.com/7Sageer)! - Add the Session-scoped `ISessionTitleService` for managed AI session titles: composes the excerpt sent to the platform chat_title tool from the main agent's conversation (the first user prompts, the strict `first_turn` pair, or the head+tail `digest` for multi-turn sessions; assistant segments keep only final text), persists the result with a `titleKind` (`replaceable` / `generated` / `custom`) that never overwrites a user-renamed title unless explicitly forced, and rebroadcasts `session.meta.updated`. Gated by the new experimental `auto_session_title` flag and a managed OAuth login.

### Patch Changes

- [#2911](https://github.com/MoonshotAI/kimi-code/pull/2911) [`249d8fa`](https://github.com/MoonshotAI/kimi-code/commit/249d8faa3447427665185a900926d048213d2ac7) Thanks [@7Sageer](https://github.com/7Sageer)! - Normalize provider tool call ids at the LLM ingestion boundary (`ToolCallIdNormalizer` in `llmRequester`): self-hosted endpoints may renumber ids per response, and a repeated id corrupted every downstream keying — dropped tool results in context rebuild, `duplicate_tool_call_dropped` in the strict projector, merged transcript frames, misrouted approvals. The first occurrence passes through unchanged; later ones are rewritten to a readable `<id>__<n>` suffix, kept consistent between streamed deltas and the finalized message, logged for provenance, and rolled back when the attempt fails so projection retries re-stream under the same ids. Interaction ids are additionally minted engine-side (`approval_<uuid>` / `question_<uuid>` / `user_tool_<uuid>`) instead of deriving from the provider toolCallId.

- Updated dependencies [[`6be2697`](https://github.com/MoonshotAI/kimi-code/commit/6be26978b123bacf1c5ebce52bbeb6f7b7ff0629), [`4a93f70`](https://github.com/MoonshotAI/kimi-code/commit/4a93f70aa2cf5f70a88b4f8eeb2e409aab2c8f59)]:
  - @moonshot-ai/kimi-code-oauth@0.4.0

## 0.3.2

### Patch Changes

- [#2815](https://github.com/MoonshotAI/kimi-code/pull/2815) [`43c68f5`](https://github.com/MoonshotAI/kimi-code/commit/43c68f58f578c88d9f503afb72f12d343c2aa5c7) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep session updatedAt stable across metadata management writes: rename and archive/restore no longer bump it, fork inherits the source session's recency, and agent registration is non-touching; add SessionMeta.archivedAt (set on archive, cleared on restore) and surface it as archived_at through the session index and the v1/v2 session routes.

## 0.3.1

### Patch Changes

- [#2562](https://github.com/MoonshotAI/kimi-code/pull/2562) [`071b6a5`](https://github.com/MoonshotAI/kimi-code/commit/071b6a50d9c2ce9c4b45dc4d58dac1101b8c4f52) Thanks [@sailist](https://github.com/sailist)! - Serve v1 message history from the server layer and drop the engine-side legacy message adapter; the /api/v1 message contract is unchanged.

## 0.3.0

### Minor Changes

- [#2382](https://github.com/MoonshotAI/kimi-code/pull/2382) [`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Replace the bootstrap `clientVersion` with a required `clientIdentity` host identity object: the OAuth device-flow endpoints now send the full `X-Msh-*` device headers on every host, telemetry reads the client version from the same source, and the session export manifest gains an optional desktop version field.

### Patch Changes

- Updated dependencies [[`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa)]:
  - @moonshot-ai/kimi-code-oauth@0.3.0

## 0.2.0

### Minor Changes

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Let custom agent files restrict which sub-agent types they may delegate to (v2 engine only).

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Support custom agents defined as Markdown files with frontmatter, usable as the main agent or a sub-agent (v2 engine only).

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Add global tool gating to constrain which tools agents may use, with a per-session override (v2 engine only).

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Support overriding the default main-agent system prompt with a user-level file for every session (v2 engine only).

### Patch Changes

- [#2030](https://github.com/MoonshotAI/kimi-code/pull/2030) [`ec88d35`](https://github.com/MoonshotAI/kimi-code/commit/ec88d352e8f4dc5e8ffd1212f016138458f69893) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix catalog-imported Claude models being wrongly locked into always-on thinking, and stop offering a misleading thinking Off option for models that cannot truly disable reasoning (such as Gemini 3). Also normalizes configured thinking effort values and unifies context-usage reporting.

- [#1993](https://github.com/MoonshotAI/kimi-code/pull/1993) [`37eda4e`](https://github.com/MoonshotAI/kimi-code/commit/37eda4e59aebc8ecafa91be3f43f971ed63963a3) Thanks [@RealKai42](https://github.com/RealKai42)! - Add environment variable overrides for agent loop and background task limits. Set KIMI_LOOP_MAX_STEPS_PER_TURN, KIMI_LOOP_MAX_RETRIES_PER_STEP, or KIMI_CODE_BACKGROUND_MAX_RUNNING_TASKS to take priority over the [loop_control] and [background] config.

- [#1993](https://github.com/MoonshotAI/kimi-code/pull/1993) [`37eda4e`](https://github.com/MoonshotAI/kimi-code/commit/37eda4e59aebc8ecafa91be3f43f971ed63963a3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix config environment overrides (such as KIMI_IMAGE_MAX_EDGE_PX or KIMI_SUBAGENT_TIMEOUT_MS) being persisted into config.toml by config API writes while the env var is set, and keeping the old value after the env var is changed to an invalid value or removed.

- [#1968](https://github.com/MoonshotAI/kimi-code/pull/1968) [`71bcfba`](https://github.com/MoonshotAI/kimi-code/commit/71bcfba54a6836f4b6d4e26babde67576b293a64) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix sessions getting stuck on every turn with a provider "message must not be empty" error after a content-filtered response.

- [#2015](https://github.com/MoonshotAI/kimi-code/pull/2015) [`b5efba7`](https://github.com/MoonshotAI/kimi-code/commit/b5efba7abcaf4041f81ec520097a61e6546e8c50) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix thinking levels being offered for models that do not support them (e.g. phantom levels on Kimi K3): levels now come from each model's declared capabilities. Models that cannot disable reasoning (e.g. gpt-5) no longer offer an Off option, and turning thinking Off on models that support it (e.g. xai grok) now truly disables reasoning.

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Warn when a tool allow/deny list entry can never match any tool, for example a misspelled name (v2 engine only).

- Updated dependencies [[`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6), [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6), [`a3699dd`](https://github.com/MoonshotAI/kimi-code/commit/a3699dd6aa7b41efd3129a117007d195282379fd)]:
  - @moonshot-ai/protocol@0.5.0

## 0.1.2

### Patch Changes

- [#1888](https://github.com/MoonshotAI/kimi-code/pull/1888) [`5ae60fa`](https://github.com/MoonshotAI/kimi-code/commit/5ae60fa6736b63b80bd764ef01d6c0334eb80595) Thanks [@sailist](https://github.com/sailist)! - Add a unified, agent-granular transcript rendering data layer and serve it from the v2 server: clients can fetch turn-paginated transcripts via `GET /sessions/{id}/transcript` and subscribe to per-agent transcript updates over the v1 WebSocket with per-connection granularity control (off / turn / block / delta). All transcript wire types are owned by the transcript package itself. `turn.started` now carries the turn's prompt text so live transcripts render the user input as soon as the turn opens.

## 0.1.1

### Patch Changes

- Updated dependencies [[`44f3341`](https://github.com/MoonshotAI/kimi-code/commit/44f334191989183d21920f6867c405581347c748), [`44f3341`](https://github.com/MoonshotAI/kimi-code/commit/44f334191989183d21920f6867c405581347c748), [`44f3341`](https://github.com/MoonshotAI/kimi-code/commit/44f334191989183d21920f6867c405581347c748), [`44f3341`](https://github.com/MoonshotAI/kimi-code/commit/44f334191989183d21920f6867c405581347c748)]:
  - @moonshot-ai/minidb@0.2.0

## 0.1.0

### Minor Changes

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Track the agent's live phase (idle, running, streaming, tool call, retrying, awaiting approval, interrupted, ended) as a single model field driven by the existing turn events, and carry it on the status update channel for downstream consumers.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Persist v2 wire records natively in the v1 record vocabulary and remove the persist-time rewrite layer: ops now write v1-shaped records directly (todo updates persist as `tools.update_store`, `turn.prompt` carries only `input`/`origin`, `usage.record` drops request context, `plan_mode.enter` carries only the plan id), live-only state (runtime phase, task/cron registries, context size, skill activations, runtime permission rules) is declared `persist: false` instead of being stripped at write time, and the swarm-mode exit reminder removal replays from the `swarm_mode.exit` record itself. This fixes resumed sessions losing the todo list, drifting turn counters after retries, and removed reminders reappearing after resume.

### Patch Changes

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix the v2 AskUserQuestion flow: answers now come back keyed by question text with option labels as values, aborting a turn or stopping a background question dismisses the pending question instead of leaking it, and duplicate question texts or option labels are rejected before the question is shown. The pending-question wire shape no longer carries a synthetic expires_at field.

- [#1638](https://github.com/MoonshotAI/kimi-code/pull/1638) [`7c889f3`](https://github.com/MoonshotAI/kimi-code/commit/7c889f3a960482cc9382203bda55d972b6fb6acd) Thanks [@RealKai42](https://github.com/RealKai42)! - In auto permission mode, plan exits are now marked as auto-approved (not user-reviewed) in both the tool result and the transcript, so the agent no longer treats automatic plan approval as a user signal to start executing.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix the production build by resolving internal module imports directly instead of through directory re-exports.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Reorganize the agent execution environment into separate filesystem, process and tool domains.

- [#1629](https://github.com/MoonshotAI/kimi-code/pull/1629) [`0527ca2`](https://github.com/MoonshotAI/kimi-code/commit/0527ca2267f8cf355d0c158953f3dbfc0c9692ac) Thanks [@sailist](https://github.com/sailist)! - Fix session fork losing everything except the conversation log: forked sessions now carry over media attachments, plan files, background task output, and cron tasks, and a failed fork no longer leaves a broken half-copy behind.

- [#1663](https://github.com/MoonshotAI/kimi-code/pull/1663) [`1294a0e`](https://github.com/MoonshotAI/kimi-code/commit/1294a0e1ad739151573163505f9c58afb2d543e4) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix OAuth login hanging after browser authorization when the provider configuration changes during sign-in.

- [#1632](https://github.com/MoonshotAI/kimi-code/pull/1632) [`a4aae87`](https://github.com/MoonshotAI/kimi-code/commit/a4aae87cd9a240d3567601ed1a9aefaab540b075) Thanks [@sailist](https://github.com/sailist)! - Fix providers without a configured base_url being rejected: anthropic/openai and other protocol providers now fall back to their official default endpoints again, as before.

- [#1629](https://github.com/MoonshotAI/kimi-code/pull/1629) [`0527ca2`](https://github.com/MoonshotAI/kimi-code/commit/0527ca2267f8cf355d0c158953f3dbfc0c9692ac) Thanks [@sailist](https://github.com/sailist)! - Fix the v2 engine never activating tool-call deduplication: identical tool calls issued in the same step no longer execute multiple times, and repeated identical calls across steps receive escalating reminders again.

- [#1636](https://github.com/MoonshotAI/kimi-code/pull/1636) [`8027fe2`](https://github.com/MoonshotAI/kimi-code/commit/8027fe291b03fbfce6dc60aa06f8699ad0976ec5) Thanks [@sailist](https://github.com/sailist)! - Fix caller-supplied MCP servers being silently dropped when creating a session through the v2 engine (experimental).

- [#1636](https://github.com/MoonshotAI/kimi-code/pull/1636) [`8027fe2`](https://github.com/MoonshotAI/kimi-code/commit/8027fe291b03fbfce6dc60aa06f8699ad0976ec5) Thanks [@sailist](https://github.com/sailist)! - Make file tools able to reach skill directories outside the working directory in the v2 engine (experimental), and honor --skillsDir in v2 print mode and the server's skillDirs option.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Reroute the blob store backend from the host filesystem to the pluggable storage layer, so server-only deployments no longer require a local filesystem implementation.

- [#1637](https://github.com/MoonshotAI/kimi-code/pull/1637) [`0e0a6e9`](https://github.com/MoonshotAI/kimi-code/commit/0e0a6e9a5170c28c5e6809c1b2cf6d6f8904de73) Thanks [@sailist](https://github.com/sailist)! - Support caller-supplied MCP server configs on session create in the v2 engine (experimental), merged over the file config and under plugin servers.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Route FetchURL through the managed Kimi fetch service when the Kimi provider is logged in, with automatic fallback to local fetching on failure, and forward the host identity headers with the request.

- [#1634](https://github.com/MoonshotAI/kimi-code/pull/1634) [`96b8328`](https://github.com/MoonshotAI/kimi-code/commit/96b83281b2da3ee479b59e8a8da990708d1d6a30) Thanks [@sailist](https://github.com/sailist)! - Fix v2 managed OAuth login ignoring `KIMI_CODE_BASE_URL` / `KIMI_CODE_OAUTH_HOST`: the login environment is now resolved env-aware (v1 parity), so the credential slot a token is written to always matches the slot the runtime reads — no more "login succeeds but every call 401s" against non-default environments. The provisioned provider entry records the login environment and credential slot explicitly, and logout deletes from the runtime (env-aware) slot.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Hide image-compression captions from user-visible history: captions that prompt ingestion places inside a user message are rerouted through hidden system reminders (and stripped from session titles), while the model still receives the full note. ReadMediaFile is now registered in production whenever the bound model supports image or video input, re-registering on model switches.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Align v2 media reads with v1: the ReadMediaFile summary moves to the tool result's note side channel so raw `<system>` markup never renders in UIs, image dimensions are reported in the decoded EXIF-rotated space so portrait photos get correct coordinate guidance, the downscale cap rises from 2000px to 3000px with a gentler byte-budget fallback, and image compression and crop telemetry is reported for media reads.

- [#1633](https://github.com/MoonshotAI/kimi-code/pull/1633) [`5d1f904`](https://github.com/MoonshotAI/kimi-code/commit/5d1f9049cab84c0f40524a2382b085dfa976c866) Thanks [@sailist](https://github.com/sailist)! - Fix the v2 messages API serving broken history after resume: restored `blobref:` media URLs are rehydrated to inline `data:` URIs from the agent's blob store (matching live emissions), tool results carrying media (e.g. ReadMediaFile) pass their content parts through instead of being flattened to empty text, and `created_at` uses the wire record time instead of a synthesized session-start offset.

- [#1677](https://github.com/MoonshotAI/kimi-code/pull/1677) [`003e583`](https://github.com/MoonshotAI/kimi-code/commit/003e583d865d40ae7dbeb0f1e6b3974a63781950) Thanks [@sailist](https://github.com/sailist)! - Fix the v2 model catalog response omitting support_efforts and default_effort, restoring thinking-effort selection for clients connected to the v2 backend.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix the managed OAuth device-code login getting aborted when an unrelated provider refresh fires during the login flow.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Harden plugin management: degrade sessions gracefully when plugin state fails to load, clean up temp dirs and roll back the managed copy on failed installs, restore managed endpoint env for stdio plugin MCP servers, and make update checks concurrent with per-repo failure isolation.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Forward the host identity headers (User-Agent and device identity) with WebSearch requests, matching v1.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Align v2 engine telemetry with the v1 wire format: rename `tool_call_dedupe_detected` to `tool_call_dedup_detected`, carry mode/protocol tags on turn events, emit `turn_ended` unconditionally with interrupt reasons, add alias/protocol/input token fields to `api_error`, tag `tool_call` with `dup_type`, rename compaction usage fields to `input_tokens`/`output_tokens`, and add `context_projection_repaired`, `session_started`, and `session_load_failed` events.

- [#1602](https://github.com/MoonshotAI/kimi-code/pull/1602) [`09c1c32`](https://github.com/MoonshotAI/kimi-code/commit/09c1c3296059255a5074fa5d4dbb22fef14cdef9) Thanks [@kermanx](https://github.com/kermanx)! - Align the v2 engine with v1 on several parity gaps: the auto permission mode reminder is re-announced after compaction instead of being lost, goal reminders and the background-task reminder now match v1's exact text, and the goal tools are main-agent-only again.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Report `video_upload` telemetry for ReadMediaFile video uploads — outcome, byte size, mime type, duration, and model/protocol tags; a failing telemetry sink never affects the upload.

- Updated dependencies [[`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`0303b82`](https://github.com/MoonshotAI/kimi-code/commit/0303b82c3e691836163ecf906febfb6324c81d74)]:
  - @moonshot-ai/protocol@0.4.0
