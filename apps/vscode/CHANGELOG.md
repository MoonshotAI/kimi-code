# Changelog

## 0.11.4

### Patch Changes

- [#6542](https://github.com/MoonshotAI/kimi-code/pull/6542) [`942eaa9`](https://github.com/MoonshotAI/kimi-code/commit/942eaa9e9930d60f13378b5b8729b08d901d87e2) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix experimental Tool approval review (`auto_review`) falling back to the main model instead of using the default Kimi Code review model when signed in.

- [#5522](https://github.com/MoonshotAI/kimi-code/pull/5522) [`a772738`](https://github.com/MoonshotAI/kimi-code/commit/a7727387bff42b050a7803b973893e75adb19255) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the default Kimi Code review setup for Auto Review when the main model is a Kimi Code model and `[auto_review]` does not set a model.

- [#6536](https://github.com/MoonshotAI/kimi-code/pull/6536) [`a21ce63`](https://github.com/MoonshotAI/kimi-code/commit/a21ce63a655f80e6a0979c0bc8625740d2b1348b) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the default Kimi Code review model for Tool approval review whenever signed in to Kimi Code even if the main model is from another provider, fall back silently when a review times out, and update the Lab description.

- [#6060](https://github.com/MoonshotAI/kimi-code/pull/6060) [`dba7ce9`](https://github.com/MoonshotAI/kimi-code/commit/dba7ce9f40e5fa8217d41b8d89666afc8c5b64be) Thanks [@7Sageer](https://github.com/7Sageer)! - Add experimental tool approval review (`auto_review`), where a separate model reviews Bash and MCP tool calls in Ask When Needed and Never Ask modes, directly blocks clear denials, and escalates ambiguous calls with confirmation reasons in Ask When Needed approval prompts. Enable it in `/lab` or Settings > Lab (**Tool approval review**), with `KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW=1`, or with `auto_review = true` under `[experimental.cli]` / `[experimental.desktop]`.

- [#6754](https://github.com/MoonshotAI/kimi-code/pull/6754) [`01ee91b`](https://github.com/MoonshotAI/kimi-code/commit/01ee91b12ed7748544079dfb99a183e9c47e0264) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce memory use in long sessions with many tools that stream output.

- [#6661](https://github.com/MoonshotAI/kimi-code/pull/6661) [`25bb7ed`](https://github.com/MoonshotAI/kimi-code/commit/25bb7ed9a53562fe45cf722b91e65fb97603a55d) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop automatically repeating MCP tool calls when a reply is lost.

- [#6651](https://github.com/MoonshotAI/kimi-code/pull/6651) [`f7bd4ca`](https://github.com/MoonshotAI/kimi-code/commit/f7bd4cabd7a893093968c4e62e181231d6d7d743) Thanks [@RealKai42](https://github.com/RealKai42)! - Prevent duplicate MCP tool calls when a server returns a malformed result.

- [#6762](https://github.com/MoonshotAI/kimi-code/pull/6762) [`f98ba9c`](https://github.com/MoonshotAI/kimi-code/commit/f98ba9cf2a678ca20e135901e5604c494b7f30a8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix tools missing from MCP servers that return their tool list in several pages.

- [#6563](https://github.com/MoonshotAI/kimi-code/pull/6563) [`a0a1afa`](https://github.com/MoonshotAI/kimi-code/commit/a0a1afabbbfb7b62627da1798807caeeebd38b49) Thanks [@7Sageer](https://github.com/7Sageer)! - Move the NotifyUser, plan mode, and TodoList guidance from the system prompt into their tool descriptions, and share one set of reply-writing rules across hosts; on desktop this drops the prose-first, bullet-style, and table hints. No setting restores the previous wording.

- [#6629](https://github.com/MoonshotAI/kimi-code/pull/6629) [`e8cb11e`](https://github.com/MoonshotAI/kimi-code/commit/e8cb11e878d20a81be5a0fc7f88edf5f5260c092) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep command output visible once in the conversation when you stop a running command.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix requests failing instead of being compacted or resent with fewer images when a gateway rejects them as too large with an HTML or plain-text page.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix empty error messages when a model provider or gateway returns an HTML page, plain text, or no message.

- [#6625](https://github.com/MoonshotAI/kimi-code/pull/6625) [`fba05fe`](https://github.com/MoonshotAI/kimi-code/commit/fba05fe11870560d3235453eb4bd5e4d0d66ae06) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix requests failing after you reopen an older session that used a tool without arguments.

- [#6660](https://github.com/MoonshotAI/kimi-code/pull/6660) [`a053884`](https://github.com/MoonshotAI/kimi-code/commit/a0538842bb5e87affd06fd429de4d79723aff810) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep your latest instructions when reopening or forking a conversation that compacted after an interrupted tool call.

- [#6759](https://github.com/MoonshotAI/kimi-code/pull/6759) [`f94e3f0`](https://github.com/MoonshotAI/kimi-code/commit/f94e3f006b9843c40c2062ae92c82bb5299981ff) Thanks [@RealKai42](https://github.com/RealKai42)! - Update bundled dependencies to fix published security advisories. On Windows, put MCP server arguments in `args` rather than in `command`.

- [#6635](https://github.com/MoonshotAI/kimi-code/pull/6635) [`cf2de54`](https://github.com/MoonshotAI/kimi-code/commit/cf2de54873a193d1714114e14b32782d9abb0053) Thanks [@RealKai42](https://github.com/RealKai42)! - Preserve conversation history and instruction updates when switching between clients, and report conflicting edits before confirming them.

- [#6658](https://github.com/MoonshotAI/kimi-code/pull/6658) [`5b674b2`](https://github.com/MoonshotAI/kimi-code/commit/5b674b24545b664f542e5f7cb55bb480343c712c) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep long command logs accessible after a stop and flag background output that may still change.

- [#6638](https://github.com/MoonshotAI/kimi-code/pull/6638) [`25e791b`](https://github.com/MoonshotAI/kimi-code/commit/25e791b2ab518bee2de025c89c9f256eac7c47f5) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep a stopped subagent's unfinished findings available even when it takes time to exit.

- [#6752](https://github.com/MoonshotAI/kimi-code/pull/6752) [`f36086c`](https://github.com/MoonshotAI/kimi-code/commit/f36086cd81b196f75c5afcbee90434342a6716a4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix failed subagents showing `[object Object]` instead of the model provider's error message.

- [#6767](https://github.com/MoonshotAI/kimi-code/pull/6767) [`93c052a`](https://github.com/MoonshotAI/kimi-code/commit/93c052a04b368af1f9fa2f6fda16cb5530432705) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep the settings and account menu open when you are not signed in or your session expires.

- [#6505](https://github.com/MoonshotAI/kimi-code/pull/6505) [`818f700`](https://github.com/MoonshotAI/kimi-code/commit/818f7007beaf3bc10c41b534d978ad0119570d62) Thanks [@7Sageer](https://github.com/7Sageer)! - Automatically omit older videos when their combined duration exceeds Kimi's 500-second per-request limit instead of failing the request.

- [#6221](https://github.com/MoonshotAI/kimi-code/pull/6221) [`0d01231`](https://github.com/MoonshotAI/kimi-code/commit/0d01231c99d928ae6bb8825ab0285090d46fa83d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Render the Welcome screen Pro Tips as a semantic bulleted list instead of literal bullet characters.

- Updated dependencies [[`a772738`](https://github.com/MoonshotAI/kimi-code/commit/a7727387bff42b050a7803b973893e75adb19255), [`dba7ce9`](https://github.com/MoonshotAI/kimi-code/commit/dba7ce9f40e5fa8217d41b8d89666afc8c5b64be), [`306a79b`](https://github.com/MoonshotAI/kimi-code/commit/306a79b7c4888244dcbf723a1d36153c2c95fa6f), [`a772738`](https://github.com/MoonshotAI/kimi-code/commit/a7727387bff42b050a7803b973893e75adb19255), [`661fa2e`](https://github.com/MoonshotAI/kimi-code/commit/661fa2ec4cddc09d287d0a84f2208a6b2de2a744), [`25bb7ed`](https://github.com/MoonshotAI/kimi-code/commit/25bb7ed9a53562fe45cf722b91e65fb97603a55d), [`f7bd4ca`](https://github.com/MoonshotAI/kimi-code/commit/f7bd4cabd7a893093968c4e62e181231d6d7d743), [`716027a`](https://github.com/MoonshotAI/kimi-code/commit/716027a41e8dde6463f6b8bfa42a9769b65dc07f), [`03e730f`](https://github.com/MoonshotAI/kimi-code/commit/03e730fa4d1a8f0760e8eb39e3e07d5699194cd1), [`393b5fa`](https://github.com/MoonshotAI/kimi-code/commit/393b5fafdccf5789a749674ed7dbc47c9db6f3d0), [`393b5fa`](https://github.com/MoonshotAI/kimi-code/commit/393b5fafdccf5789a749674ed7dbc47c9db6f3d0), [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a), [`5787b63`](https://github.com/MoonshotAI/kimi-code/commit/5787b638d9485ecf2197556c7a46902c934d95aa), [`3de2880`](https://github.com/MoonshotAI/kimi-code/commit/3de2880460f989d40fc886e4fe1328a850f96e3b), [`3de2880`](https://github.com/MoonshotAI/kimi-code/commit/3de2880460f989d40fc886e4fe1328a850f96e3b), [`5787b63`](https://github.com/MoonshotAI/kimi-code/commit/5787b638d9485ecf2197556c7a46902c934d95aa), [`83e4f83`](https://github.com/MoonshotAI/kimi-code/commit/83e4f83b48099ff8508d9b61eaf0dff7cc897f49), [`fba05fe`](https://github.com/MoonshotAI/kimi-code/commit/fba05fe11870560d3235453eb4bd5e4d0d66ae06), [`a053884`](https://github.com/MoonshotAI/kimi-code/commit/a0538842bb5e87affd06fd429de4d79723aff810), [`b3866ec`](https://github.com/MoonshotAI/kimi-code/commit/b3866ec20cdc033807ba73f9537c823489c96a24), [`cf2de54`](https://github.com/MoonshotAI/kimi-code/commit/cf2de54873a193d1714114e14b32782d9abb0053), [`f36086c`](https://github.com/MoonshotAI/kimi-code/commit/f36086cd81b196f75c5afcbee90434342a6716a4), [`34f7a9f`](https://github.com/MoonshotAI/kimi-code/commit/34f7a9fd26e1a245bae9da2d07047451fdd0eaf4)]:
  - @moonshot-ai/kimi-code-account@0.7.0
  - @moonshot-ai/kimi-code-sdk@0.27.0
  - @moonshot-ai/migration-legacy@0.1.23
  - @moonshot-ai/kimi-telemetry@0.2.2

## 0.11.3

### Patch Changes

- [#6713](https://github.com/MoonshotAI/kimi-code/pull/6713) [`12381f0`](https://github.com/MoonshotAI/kimi-code/commit/12381f0cac98cd005520b390abd4153c9ddf76a2) Thanks [@sailist](https://github.com/sailist)! - Stop sending tool update reminders when a tool changes only its description.

- Updated dependencies [[`70f7d1a`](https://github.com/MoonshotAI/kimi-code/commit/70f7d1a9ae0c83b2eb538b88c39ec7363c1e8931)]:
  - @moonshot-ai/kimi-code-sdk@0.26.2

## 0.11.2

### Patch Changes

- [#6223](https://github.com/MoonshotAI/kimi-code/pull/6223) [`9fd6a87`](https://github.com/MoonshotAI/kimi-code/commit/9fd6a8721f7237e6884604433e4ea1a6788e9878) Thanks [@7Sageer](https://github.com/7Sageer)! - Upload agent-read images without shrinking them to `[image] read_byte_budget` (uploads grow larger and `[image] read_byte_budget` now applies only to inline delivery; `[image] max_edge_px` still caps resolution) and raise the default inline read cap from 256 KB to 500 KB (older inline images leave request history sooner; set `[image] read_byte_budget = 262144` to restore the previous cap).

- [#6286](https://github.com/MoonshotAI/kimi-code/pull/6286) [`011b00a`](https://github.com/MoonshotAI/kimi-code/commit/011b00ae58d2f51e298940785f6d73619727c394) Thanks [@sailist](https://github.com/sailist)! - Capture `x-request-id` response headers on Google Gemini and Vertex AI requests so error reports and feedback include the request ID when the endpoint provides one.

- [#6194](https://github.com/MoonshotAI/kimi-code/pull/6194) [`40c9fda`](https://github.com/MoonshotAI/kimi-code/commit/40c9fdad305c7ed85fc41476b896009f0228459e) Thanks [@7Sageer](https://github.com/7Sageer)! - Send over-budget images at full resolution as JPEG when possible and flatten transparent PNG backgrounds onto white instead of shrinking them first.

- [#6257](https://github.com/MoonshotAI/kimi-code/pull/6257) [`482a458`](https://github.com/MoonshotAI/kimi-code/commit/482a458e345d28ec10afff46a0b8e17ede4be088) Thanks [@sailist](https://github.com/sailist)! - Keep context token counts near the last measured size when a response is interrupted, avoiding unexpected automatic compaction in long sessions.

- [#6273](https://github.com/MoonshotAI/kimi-code/pull/6273) [`a33f335`](https://github.com/MoonshotAI/kimi-code/commit/a33f335924664feb9c9517e3b833d1d05f23cde6) Thanks [@sailist](https://github.com/sailist)! - Fix resumed sessions failing every request with a tool schema validation error when MCP tools declare top-level oneOf or anyOf parameter unions.

- [#6087](https://github.com/MoonshotAI/kimi-code/pull/6087) [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81) Thanks [@sailist](https://github.com/sailist)! - Report conservative context token counts, trigger automatic compaction strictly from the latest assistant token usage instead of pending prompt size, and budget compaction requests from that measured usage.

- [#5854](https://github.com/MoonshotAI/kimi-code/pull/5854) [`7713b03`](https://github.com/MoonshotAI/kimi-code/commit/7713b0319a650553731826f73b997201d68511e9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Disconnect stdio MCP servers that send a message or an unterminated stream larger than 32 MiB. Raise `[mcp] max_stdio_message_bytes` in `config.toml` or set `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES` if a server needs larger messages.

- [#6289](https://github.com/MoonshotAI/kimi-code/pull/6289) [`fc646df`](https://github.com/MoonshotAI/kimi-code/commit/fc646dff7b8b6cedcb88584ea57d421268eab165) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop re-uploading earlier images on every step when the model endpoint does not support file uploads.

- [#6262](https://github.com/MoonshotAI/kimi-code/pull/6262) [`7c2783d`](https://github.com/MoonshotAI/kimi-code/commit/7c2783d2d8de882d01a72720301ca00e316d230d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep `.git` and `node_modules` collapsed to a single line and omit `.DS_Store` files in the workspace directory overview in the system prompt.

- [#6272](https://github.com/MoonshotAI/kimi-code/pull/6272) [`271d8a1`](https://github.com/MoonshotAI/kimi-code/commit/271d8a118ba15999732cd3538b7f8e2c24bdf932) Thanks [@sailist](https://github.com/sailist)! - Download remote images returned by MCP tools locally before sending them to the model, and fall back to a text link when an image cannot be downloaded so the session stays usable.

- [#6336](https://github.com/MoonshotAI/kimi-code/pull/6336) [`d280977`](https://github.com/MoonshotAI/kimi-code/commit/d280977bbc8442a219a99431624fb9d2432457a0) Thanks [@7Sageer](https://github.com/7Sageer)! - Preserve original images in sessions and fit them to each model's delivery channel when sending requests.

- [#6304](https://github.com/MoonshotAI/kimi-code/pull/6304) [`7746f84`](https://github.com/MoonshotAI/kimi-code/commit/7746f84066c5d6bf53b9c0115d4ff1bb1dc916ec) Thanks [@sailist](https://github.com/sailist)! - Make file suggestions case-insensitive and consistent whether or not `fd` or `rg` is installed, and keep exact matches ahead of weaker hits.

- Updated dependencies [[`fa8797a`](https://github.com/MoonshotAI/kimi-code/commit/fa8797a2febca0fde56b35b611a60b7e612ba318), [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81), [`7713b03`](https://github.com/MoonshotAI/kimi-code/commit/7713b0319a650553731826f73b997201d68511e9), [`e960295`](https://github.com/MoonshotAI/kimi-code/commit/e960295e7677c4a5d687d2b268a17cd4aa2ccf18), [`ff9b25f`](https://github.com/MoonshotAI/kimi-code/commit/ff9b25f5c1dd5ddc6a4e639929006139fd2236de), [`7746f84`](https://github.com/MoonshotAI/kimi-code/commit/7746f84066c5d6bf53b9c0115d4ff1bb1dc916ec), [`2c38574`](https://github.com/MoonshotAI/kimi-code/commit/2c38574823fff9a42ff54fd27cf0b622f5246818), [`8480a91`](https://github.com/MoonshotAI/kimi-code/commit/8480a91027e96d0190b00277c9ddf22103897e75), [`b8303b0`](https://github.com/MoonshotAI/kimi-code/commit/b8303b0c02e4855c57e02a8cf348d0aecb800cbe), [`d280977`](https://github.com/MoonshotAI/kimi-code/commit/d280977bbc8442a219a99431624fb9d2432457a0)]:
  - @moonshot-ai/kimi-code-sdk@0.26.1
  - @moonshot-ai/kimi-code-account@0.6.2
  - @moonshot-ai/kimi-telemetry@0.2.2
  - @moonshot-ai/migration-legacy@0.1.22

## 0.11.1

### Patch Changes

- [#5913](https://github.com/MoonshotAI/kimi-code/pull/5913) [`b5169dd`](https://github.com/MoonshotAI/kimi-code/commit/b5169dda6735822e0cd445c3baa8614c4ab17739) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix failed conversation compaction when context usage is overestimated.

- [#5986](https://github.com/MoonshotAI/kimi-code/pull/5986) [`30fcc5e`](https://github.com/MoonshotAI/kimi-code/commit/30fcc5ea0b5f26a762b243f74db34b2887ecc714) Thanks [@sailist](https://github.com/sailist)! - Keep resumed sessions working when earlier inline images, videos, or audio were spilled to local storage.

- [#5933](https://github.com/MoonshotAI/kimi-code/pull/5933) [`8fffd0e`](https://github.com/MoonshotAI/kimi-code/commit/8fffd0ed92fddbaa511c39d1f27f818c1f2ef7e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix signing in, signing out and switching workspaces failing with an invalid config error when config.toml has hooks on newer events or a model using the `google-genai` protocol.

- [#5933](https://github.com/MoonshotAI/kimi-code/pull/5933) [`8fffd0e`](https://github.com/MoonshotAI/kimi-code/commit/8fffd0ed92fddbaa511c39d1f27f818c1f2ef7e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop copying a deprecated `max_steps_per_run` value into `max_steps_per_turn` in config.toml when signing in or out.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep backing off when reconnecting an MCP server that disconnects soon after it connects, instead of restarting it every few seconds.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop leaving stdio MCP server processes running after a server disconnects and is restarted.

- [#6083](https://github.com/MoonshotAI/kimi-code/pull/6083) [`43ec981`](https://github.com/MoonshotAI/kimi-code/commit/43ec981b5a0cace18221dfd3e2f460d072f71515) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Accept empty business workspace names from the OAuth workspaces endpoint instead of failing with a malformed-response or schema validation error, and display unnamed business workspaces as "Not set" ("未设置" in Chinese) across the CLI, Desktop, Web, and VS Code workspace menus.

- [#5939](https://github.com/MoonshotAI/kimi-code/pull/5939) [`e471088`](https://github.com/MoonshotAI/kimi-code/commit/e471088c15e32792dfa95b73dccc934ba5f81feb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix signing in, signing out and switching workspaces failing with an invalid config error when config.toml has entries the rest of the app accepts, such as a model without `max_context_size`.

- [#5939](https://github.com/MoonshotAI/kimi-code/pull/5939) [`e471088`](https://github.com/MoonshotAI/kimi-code/commit/e471088c15e32792dfa95b73dccc934ba5f81feb) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop removing unrelated `[services.*]` entries from config.toml when signing out.

- [#6185](https://github.com/MoonshotAI/kimi-code/pull/6185) [`0cc369c`](https://github.com/MoonshotAI/kimi-code/commit/0cc369c0d6f14f0b9a8ccafe270715da8775ce7b) Thanks [@Grapedge](https://github.com/Grapedge)! - The agent now reports results directly, without unrequested disclaimers or rebuttals of points you did not raise.

- [#5998](https://github.com/MoonshotAI/kimi-code/pull/5998) [`132c91a`](https://github.com/MoonshotAI/kimi-code/commit/132c91a817675805b5a3fdbdd7da7cba52009331) Thanks [@sailist](https://github.com/sailist)! - Run file edits and writes from parallel tool calls before dependent shell commands, and allow read-only shell commands to run concurrently.

- [#5868](https://github.com/MoonshotAI/kimi-code/pull/5868) [`1852455`](https://github.com/MoonshotAI/kimi-code/commit/185245529fc138603ee466a2a554f63039ea48e7) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopening, forking or compacting a session no longer breaks the prompt cache for a few rare kinds of tool results.

- Updated dependencies [[`22052ec`](https://github.com/MoonshotAI/kimi-code/commit/22052ecdc7a4309cc17615c964196e6c69b6b504), [`38b3655`](https://github.com/MoonshotAI/kimi-code/commit/38b3655b6e81b0733357cfa01f0bda170b413a2d), [`38b3655`](https://github.com/MoonshotAI/kimi-code/commit/38b3655b6e81b0733357cfa01f0bda170b413a2d), [`8fffd0e`](https://github.com/MoonshotAI/kimi-code/commit/8fffd0ed92fddbaa511c39d1f27f818c1f2ef7e5), [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690), [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690), [`536c6a0`](https://github.com/MoonshotAI/kimi-code/commit/536c6a08ea0536cdc1122be3ba2b47512633bdb4), [`43ec981`](https://github.com/MoonshotAI/kimi-code/commit/43ec981b5a0cace18221dfd3e2f460d072f71515), [`8f88a8c`](https://github.com/MoonshotAI/kimi-code/commit/8f88a8c5e407f583bb3ba845416f78ec03eca15d), [`93a518d`](https://github.com/MoonshotAI/kimi-code/commit/93a518d9c492e8fdc5ba708004c8eec11fa1fefc), [`93a518d`](https://github.com/MoonshotAI/kimi-code/commit/93a518d9c492e8fdc5ba708004c8eec11fa1fefc), [`c629186`](https://github.com/MoonshotAI/kimi-code/commit/c6291862dea986084ffadc6114e7fd0e753563f1), [`c629186`](https://github.com/MoonshotAI/kimi-code/commit/c6291862dea986084ffadc6114e7fd0e753563f1), [`c629186`](https://github.com/MoonshotAI/kimi-code/commit/c6291862dea986084ffadc6114e7fd0e753563f1), [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd), [`e471088`](https://github.com/MoonshotAI/kimi-code/commit/e471088c15e32792dfa95b73dccc934ba5f81feb), [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd), [`8fffd0e`](https://github.com/MoonshotAI/kimi-code/commit/8fffd0ed92fddbaa511c39d1f27f818c1f2ef7e5), [`e5a18df`](https://github.com/MoonshotAI/kimi-code/commit/e5a18dfbab7d7548e7e05c243ba4300a87d7c9c6), [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd), [`20f6d82`](https://github.com/MoonshotAI/kimi-code/commit/20f6d829a009435e8c92382e3d14810b438f992e), [`7e32763`](https://github.com/MoonshotAI/kimi-code/commit/7e327639985ad4033beabfea0b56c2f4e7738ea2), [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3)]:
  - @moonshot-ai/kimi-code-sdk@0.26.0
  - @moonshot-ai/kimi-code-oauth@0.6.1
  - @moonshot-ai/migration-legacy@0.1.21
  - @moonshot-ai/kimi-telemetry@0.2.1

## 0.11.0

### Minor Changes

- [#5581](https://github.com/MoonshotAI/kimi-code/pull/5581) [`8f30d06`](https://github.com/MoonshotAI/kimi-code/commit/8f30d0648fe580076d0138ddd93b6cc19aff1175) Thanks [@Grapedge](https://github.com/Grapedge)! - Add personal and business workspace switching in the account menu.

### Patch Changes

- [#5244](https://github.com/MoonshotAI/kimi-code/pull/5244) [`63338e9`](https://github.com/MoonshotAI/kimi-code/commit/63338e9d06ff31ca4a37c0af1dfba195ff66ab63) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop a running UserPromptSubmit hook when you cancel the turn and discard its result.

- [#5595](https://github.com/MoonshotAI/kimi-code/pull/5595) [`42dc696`](https://github.com/MoonshotAI/kimi-code/commit/42dc696f084a984c800d08bf1fe889f9d3a7d082) Thanks [@sailist](https://github.com/sailist)! - Fix reopening a session sometimes failing with "updated by another client" when an MCP server fails to connect during startup.

- [#5592](https://github.com/MoonshotAI/kimi-code/pull/5592) [`10cbda8`](https://github.com/MoonshotAI/kimi-code/commit/10cbda8cc3f4e39e860caba6f321c26023a4e196) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix updated MCP tools appearing unavailable in ongoing and restored conversations.

- [#5333](https://github.com/MoonshotAI/kimi-code/pull/5333) [`a731006`](https://github.com/MoonshotAI/kimi-code/commit/a731006e0204ffb2aafd5eb5b4f24996fbaaa3d8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Stop enabling the `WaitFor` tool by default or via `KIMI_CODE_EXPERIMENTAL_FLAG=1`; set `[experimental.cli] wait_for = true` in `config.toml` or `KIMI_CODE_EXPERIMENTAL_WAIT_FOR=1` to enable it.

- [#5452](https://github.com/MoonshotAI/kimi-code/pull/5452) [`90c3ca6`](https://github.com/MoonshotAI/kimi-code/commit/90c3ca6b01d2cd837b1f461eca4e6ecf4f316fe3) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep files excluded by `.gitignore` out of `@` file suggestions outside a git repository when fd is installed.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Add a 30-second timeout to FetchURL requests.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Prevent FetchURL from crashing when concurrent HTTPS requests encounter unreachable IPv6 addresses.

- [#5599](https://github.com/MoonshotAI/kimi-code/pull/5599) [`a271189`](https://github.com/MoonshotAI/kimi-code/commit/a27118918d9d170bf7b003d5a5dc058a0518d5e8) Thanks [@sailist](https://github.com/sailist)! - Prevent undone prompts from reappearing and keep follow-up turns correctly assigned when forking older sessions.

- [#5372](https://github.com/MoonshotAI/kimi-code/pull/5372) [`14958e0`](https://github.com/MoonshotAI/kimi-code/commit/14958e050fd38d691b28fe199ca13087962224d4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Replace unintended browser and scroll container focus outlines in the webview with theme-consistent keyboard focus styles.

- [#5425](https://github.com/MoonshotAI/kimi-code/pull/5425) [`e105ef0`](https://github.com/MoonshotAI/kimi-code/commit/e105ef0d25feb346bfda0bd4ad4246805fc2009f) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix VS Code extension packaging.

- [#5761](https://github.com/MoonshotAI/kimi-code/pull/5761) [`13b273f`](https://github.com/MoonshotAI/kimi-code/commit/13b273f487c2bbab214c77e1274a6846d7c7c8d0) Thanks [@sailist](https://github.com/sailist)! - Fix Kimi requests failing with schema validation errors when MCP tools use mixed-type enums, nullable type arrays, unions with a parent type, tuples, or recursive references.

- [#5505](https://github.com/MoonshotAI/kimi-code/pull/5505) [`d98f858`](https://github.com/MoonshotAI/kimi-code/commit/d98f858e15d2a0d45bc5142d1dc79b39feaa2a3d) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix sessions reporting they are in use by another process after that process exited and another program reused its process ID.

- [#5555](https://github.com/MoonshotAI/kimi-code/pull/5555) [`25b3431`](https://github.com/MoonshotAI/kimi-code/commit/25b343109e15acaadcbc3df2457f6071ad2a3264) Thanks [@sailist](https://github.com/sailist)! - Allow project MCP config files to disable a same-named user server with `{ "enabled": false }` without repeating its connection settings, avoid starting lower-priority MCP servers that are shadowed by a higher-priority source, and share MCP connections across sessions in the same project until the last session releases them.

- [#5433](https://github.com/MoonshotAI/kimi-code/pull/5433) [`357a311`](https://github.com/MoonshotAI/kimi-code/commit/357a3118c5cebea4991fa4c6beb4d6db251499e5) Thanks [@sailist](https://github.com/sailist)! - Load MCP tools on demand by default and cap the startup wait for MCP discovery at 2 seconds (`[mcp] startup_wait_ms`), letting slow-starting servers finish connecting in the background without blocking new sessions. Set `deferred: false` or `[mcp] default_deferred = false` to restore top-level inline tools, and reconnect failed initial stdio servers manually from `/mcp`.

- [#5778](https://github.com/MoonshotAI/kimi-code/pull/5778) [`d9284c0`](https://github.com/MoonshotAI/kimi-code/commit/d9284c04e219b06c94dd627815940672811c23c7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Wait for plugin subagent profile reloads before plugin operations return.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - The model picker shows a provider's display name when one is set.

- [#5769](https://github.com/MoonshotAI/kimi-code/pull/5769) [`6214c0a`](https://github.com/MoonshotAI/kimi-code/commit/6214c0afa366225f4b0bf27a60688c7b977b7963) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fall back to local media when an uploaded image or video reference no longer exists on the server.

- [#5204](https://github.com/MoonshotAI/kimi-code/pull/5204) [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d) Thanks [@Grapedge](https://github.com/Grapedge)! - Opening a git worktree or subdirectory now uses the repository's project and trust.

- [#5591](https://github.com/MoonshotAI/kimi-code/pull/5591) [`63ed5a8`](https://github.com/MoonshotAI/kimi-code/commit/63ed5a898fce429f14a74a36b372c0142c4039f7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix responses being truncated when many deferred tools are available.

- [#5649](https://github.com/MoonshotAI/kimi-code/pull/5649) [`da8bdbb`](https://github.com/MoonshotAI/kimi-code/commit/da8bdbb8a5ed87ec011ecac1e36803477a92a2da) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the experimental Auto Review denial details from approval prompts.

- [#5413](https://github.com/MoonshotAI/kimi-code/pull/5413) [`fdd8d24`](https://github.com/MoonshotAI/kimi-code/commit/fdd8d245aca7ec04ee65b53419e415804c6ba648) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep deleted sessions out of the session list after refreshing.

- [#5620](https://github.com/MoonshotAI/kimi-code/pull/5620) [`2c5ce9a`](https://github.com/MoonshotAI/kimi-code/commit/2c5ce9af4534e34101a5fc0b269f8e7375bce253) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix missed skill updates while workspace catalogs are being refreshed on macOS.

- [#5618](https://github.com/MoonshotAI/kimi-code/pull/5618) [`26c2240`](https://github.com/MoonshotAI/kimi-code/commit/26c22409910da4366029937ae24255d3ddbcd48c) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix missing session titles when forking or opening sessions started by invoking a skill.

- [#5638](https://github.com/MoonshotAI/kimi-code/pull/5638) [`1f2f714`](https://github.com/MoonshotAI/kimi-code/commit/1f2f71446afd323119650e99b5466aaa29bc0ebb) Thanks [@sailist](https://github.com/sailist)! - Keep the request tool list unchanged when MCP servers connect after startup or add tools mid-session, preserving prompt cache prefixes. On models without dynamic tool loading, these tools are only announced in a reminder; increase `[mcp] startup_wait_ms` or start a new session to call them directly.

- [#5521](https://github.com/MoonshotAI/kimi-code/pull/5521) [`ccbe111`](https://github.com/MoonshotAI/kimi-code/commit/ccbe111d7203de72eef4128ab478f13f92cec1f1) Thanks [@sailist](https://github.com/sailist)! - Start new sessions with swarm mode on when the `KIMI_CODE_SWARM=1` environment variable is set, and stop injecting the swarm-mode workflow reminder when swarm mode turns on.

- [#5749](https://github.com/MoonshotAI/kimi-code/pull/5749) [`dae55c9`](https://github.com/MoonshotAI/kimi-code/commit/dae55c916d9ea10fea5853b1aa2522b2a8a141a3) Thanks [@sailist](https://github.com/sailist)! - Stop spurious tool update reminders when MCP tools only change loading mode, and deliver updated tool descriptions without disabling the tool.

- [#5730](https://github.com/MoonshotAI/kimi-code/pull/5730) [`d4f14dd`](https://github.com/MoonshotAI/kimi-code/commit/d4f14dda086bdede47bd656386500981e2ba85a5) Thanks [@7Sageer](https://github.com/7Sageer)! - After context compaction, the agent sees the current list of loadable MCP tools right away instead of being told that already disconnected tools are available.

- [#5626](https://github.com/MoonshotAI/kimi-code/pull/5626) [`18fdf03`](https://github.com/MoonshotAI/kimi-code/commit/18fdf030913e8945702521bead84e69a91433192) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix duplicated or misassigned follow-up messages when reopening or forking older conversations.

- [#5636](https://github.com/MoonshotAI/kimi-code/pull/5636) [`f16326b`](https://github.com/MoonshotAI/kimi-code/commit/f16326bdabb3d3bcee569d0268f5c37e2da0f2fd) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix reopening a conversation hiding the error and Retry button of a last turn that failed.

- [#5754](https://github.com/MoonshotAI/kimi-code/pull/5754) [`e88cccc`](https://github.com/MoonshotAI/kimi-code/commit/e88ccccfd8db7eed5c096b0fb2627e26c6195f99) Thanks [@sailist](https://github.com/sailist)! - Reopening long sessions with background task history uses less memory and no longer runs out of heap from repeatedly loading the full session log.

- Updated dependencies [[`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864), [`83fa756`](https://github.com/MoonshotAI/kimi-code/commit/83fa7566e55579a8b2978390fcbbe86aa62bbcac), [`a731006`](https://github.com/MoonshotAI/kimi-code/commit/a731006e0204ffb2aafd5eb5b4f24996fbaaa3d8), [`7ed0981`](https://github.com/MoonshotAI/kimi-code/commit/7ed09816db7ae7c7887badbed9206d68592c1650), [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055), [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055), [`6c6021b`](https://github.com/MoonshotAI/kimi-code/commit/6c6021b89e556277b9456ab92f8c52e85143178a), [`a271189`](https://github.com/MoonshotAI/kimi-code/commit/a27118918d9d170bf7b003d5a5dc058a0518d5e8), [`8b154cb`](https://github.com/MoonshotAI/kimi-code/commit/8b154cb6b06f007eb41cf072f0e6c853db3d6858), [`25b3431`](https://github.com/MoonshotAI/kimi-code/commit/25b343109e15acaadcbc3df2457f6071ad2a3264), [`357a311`](https://github.com/MoonshotAI/kimi-code/commit/357a3118c5cebea4991fa4c6beb4d6db251499e5), [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546), [`c6dec96`](https://github.com/MoonshotAI/kimi-code/commit/c6dec96ae1713925ba8d02b09f1ecdb21c9d2cab), [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d), [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d), [`5f7f90a`](https://github.com/MoonshotAI/kimi-code/commit/5f7f90a98fe2e5d9ce21f1eabcb96699f26c7b93), [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d), [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d), [`da8bdbb`](https://github.com/MoonshotAI/kimi-code/commit/da8bdbb8a5ed87ec011ecac1e36803477a92a2da), [`6173962`](https://github.com/MoonshotAI/kimi-code/commit/617396220423ccb1a3ef538567725f47be7075da), [`46beafd`](https://github.com/MoonshotAI/kimi-code/commit/46beafd3da53441749d6d0ceadebad7f75b320e8), [`1f2f714`](https://github.com/MoonshotAI/kimi-code/commit/1f2f71446afd323119650e99b5466aaa29bc0ebb), [`8286e8f`](https://github.com/MoonshotAI/kimi-code/commit/8286e8f626bf56d5d56adec1e76f8a1cfb698b73), [`9304e3b`](https://github.com/MoonshotAI/kimi-code/commit/9304e3b26dc67cecbcdccc5c6af584f26713cf4c)]:
  - @moonshot-ai/kimi-code-sdk@0.25.0
  - @moonshot-ai/kimi-code-oauth@0.6.0
  - @moonshot-ai/migration-legacy@0.1.20

## 0.10.0

### Minor Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the experimental `fork` parameter that let `Agent` and `AgentSwarm` start subagents with the caller's conversation history.

### Patch Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically approve statically verified read-only Bash commands in Always Ask mode. Add an `ask` permission rule to keep confirming them.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Skip the legacy `[experimental]` section when migrating configuration from kimi-cli instead of carrying entries such as `tower` or `wait_for`.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix MCP servers being started when listing skills or suggesting files before a session is open.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically reclaim session locks recorded under a different hostname. Shared state directories no longer protect live holders across machines or containers.

- Updated dependencies [[`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7)]:
  - @moonshot-ai/migration-legacy@0.1.19
  - @moonshot-ai/kimi-code-sdk@0.24.0

## 0.9.0

### Minor Changes

- [#4611](https://github.com/MoonshotAI/kimi-code/pull/4611) [`cc6b98e`](https://github.com/MoonshotAI/kimi-code/commit/cc6b98ec0eb19236c9498b55ccb68dc07d7c5b4e) Thanks [@Grapedge](https://github.com/Grapedge)! - Automatically refresh the VS Code model list on startup and every six hours.

### Patch Changes

- Updated dependencies [[`8019337`](https://github.com/MoonshotAI/kimi-code/commit/80193374ebb47973a97d21d0b4ce4c27128eee82)]:
  - @moonshot-ai/kimi-code-sdk@0.23.0
  - @moonshot-ai/migration-legacy@0.1.18

## 0.8.4

### Patch Changes

- Updated dependencies [[`b3c6e0a`](https://github.com/MoonshotAI/kimi-code/commit/b3c6e0a75a3b1716a360a75eed7194be9b97c176)]:
  - @moonshot-ai/kimi-code-sdk@0.22.0

## 0.8.3

### Patch Changes

- [#4186](https://github.com/MoonshotAI/kimi-code/pull/4186) [`0341173`](https://github.com/MoonshotAI/kimi-code/commit/034117338c382efb8a7f8d13b4020e1c407fa692) Thanks [@gaoyuan1223m](https://github.com/gaoyuan1223m)! - Add Back navigation to the VS Code question prompt so users can return to earlier questions without losing answers.

- Updated dependencies [[`c1459a6`](https://github.com/MoonshotAI/kimi-code/commit/c1459a61845056832b85a0a220ee11a2bc5132f8), [`9f0693b`](https://github.com/MoonshotAI/kimi-code/commit/9f0693becb63a329cbf764325688448e76f40922)]:
  - @moonshot-ai/kimi-code-sdk@0.21.1
  - @moonshot-ai/kimi-code-oauth@0.5.0

## 0.8.2

### Patch Changes

- Updated dependencies [[`cbd7540`](https://github.com/MoonshotAI/kimi-code/commit/cbd754049a114ee36d1b27675c82819e4963c692), [`e5b4b88`](https://github.com/MoonshotAI/kimi-code/commit/e5b4b88ba93d5a27aa9a36cf847eed4f1aa39c48)]:
  - @moonshot-ai/kimi-code-sdk@0.21.0
  - @moonshot-ai/migration-legacy@0.1.17

## 0.8.1

### Patch Changes

- [#3915](https://github.com/MoonshotAI/kimi-code/pull/3915) [`02d829e`](https://github.com/MoonshotAI/kimi-code/commit/02d829e13120781dfd2f7aa5e78b9ce56cfc013a) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix the VS Code question dialog submitting unfinished custom answers when pressing Enter to confirm IME input.

## 0.8.0

### Minor Changes

- [#3852](https://github.com/MoonshotAI/kimi-code/pull/3852) [`bbcdde0`](https://github.com/MoonshotAI/kimi-code/commit/bbcdde0b13a06fbadedca680ef565a5b01cb6c61) Thanks [@Grapedge](https://github.com/Grapedge)! - Add anonymous usage telemetry to the VS Code extension, following the VS Code telemetry setting.

### Patch Changes

- Updated dependencies [[`bbcdde0`](https://github.com/MoonshotAI/kimi-code/commit/bbcdde0b13a06fbadedca680ef565a5b01cb6c61)]:
  - @moonshot-ai/kimi-telemetry@0.2.0

## 0.7.5

### Patch Changes

- [#3453](https://github.com/MoonshotAI/kimi-code/pull/3453) [`411572e`](https://github.com/MoonshotAI/kimi-code/commit/411572e166edee8581ba9c5a7f1bbf6c8b405606) Thanks [@Grapedge](https://github.com/Grapedge)! - Highlight matched characters in @ file suggestions and allow folders to be inserted as mentions.

- [#3453](https://github.com/MoonshotAI/kimi-code/pull/3453) [`411572e`](https://github.com/MoonshotAI/kimi-code/commit/411572e166edee8581ba9c5a7f1bbf6c8b405606) Thanks [@Grapedge](https://github.com/Grapedge)! - Show the image/video picker entry in the @ menu only before a search query is typed, and remove the Browse folders mode.

- [#3453](https://github.com/MoonshotAI/kimi-code/pull/3453) [`411572e`](https://github.com/MoonshotAI/kimi-code/commit/411572e166edee8581ba9c5a7f1bbf6c8b405606) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix the @ and / suggestion lists jittering when the mouse rests at the scroll edge.

- Updated dependencies [[`411572e`](https://github.com/MoonshotAI/kimi-code/commit/411572e166edee8581ba9c5a7f1bbf6c8b405606)]:
  - @moonshot-ai/kimi-code-sdk@0.20.0

## 0.7.4

### Patch Changes

- [#3371](https://github.com/MoonshotAI/kimi-code/pull/3371) [`9e88152`](https://github.com/MoonshotAI/kimi-code/commit/9e881528a89945a373002b0b229f91735e8f2c4f) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Fix prompts remaining queued forever after reopening a session.

- [#3366](https://github.com/MoonshotAI/kimi-code/pull/3366) [`9619277`](https://github.com/MoonshotAI/kimi-code/commit/961927739ef34819d67d76fa5870cbe4ba7a01ff) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Use the Unicode ellipsis "…" in user-facing TUI and VS Code webview text.

## 0.7.3

### Patch Changes

- [#3098](https://github.com/MoonshotAI/kimi-code/pull/3098) [`75550c5`](https://github.com/MoonshotAI/kimi-code/commit/75550c5686cb867c0cb34bc515997d5e6305fc94) Thanks [@LCZcn96](https://github.com/LCZcn96)! - Restore live context-window usage updates after switching to the v2 engine.

- [#3276](https://github.com/MoonshotAI/kimi-code/pull/3276) [`f34b2ec`](https://github.com/MoonshotAI/kimi-code/commit/f34b2ecfb01dc194aaa3f209a00772991caad3f3) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix streamed replies occasionally showing every character twice and tool calls appearing in duplicate.

- Updated dependencies [[`75550c5`](https://github.com/MoonshotAI/kimi-code/commit/75550c5686cb867c0cb34bc515997d5e6305fc94), [`d723cc4`](https://github.com/MoonshotAI/kimi-code/commit/d723cc47ee43e5ca3c3c4ec2473f205d44acede2)]:
  - @moonshot-ai/kimi-code-sdk@0.19.2

## 0.7.2

### Patch Changes

- [#3079](https://github.com/MoonshotAI/kimi-code/pull/3079) [`35befdc`](https://github.com/MoonshotAI/kimi-code/commit/35befdcef2be344d931ea20063cb64113350dc4b) Thanks [@gaoyuan1223m](https://github.com/gaoyuan1223m)! - Fix multi-select questions jumping to the next question after only one answer is selected.

- Updated dependencies [[`3d77620`](https://github.com/MoonshotAI/kimi-code/commit/3d7762003a4a35cbeb8571d471c6898a006152e6)]:
  - @moonshot-ai/kimi-code-sdk@0.19.1

## 0.7.1

### Patch Changes

- [#3026](https://github.com/MoonshotAI/kimi-code/pull/3026) [`13857f3`](https://github.com/MoonshotAI/kimi-code/commit/13857f383200881aa77dc972a8963ba421eeb2b6) Thanks [@bj456736](https://github.com/bj456736)! - Show plugin- and file-declared MCP servers as read-only entries in the MCP servers panel.

- Updated dependencies [[`d833a1a`](https://github.com/MoonshotAI/kimi-code/commit/d833a1a893c4d69d96af542f40557442992085e0), [`61591bc`](https://github.com/MoonshotAI/kimi-code/commit/61591bce09f4467aa1664cb8ecb6aa6904b7accd), [`d833a1a`](https://github.com/MoonshotAI/kimi-code/commit/d833a1a893c4d69d96af542f40557442992085e0), [`13857f3`](https://github.com/MoonshotAI/kimi-code/commit/13857f383200881aa77dc972a8963ba421eeb2b6)]:
  - @moonshot-ai/kimi-code-sdk@0.19.0

## 0.7.0

### Minor Changes

- [#2916](https://github.com/MoonshotAI/kimi-code/pull/2916) [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797) Thanks [@Grapedge](https://github.com/Grapedge)! - Run the extension on the v2 agent engine by default; the interface, sessions, and workflows are unchanged. To roll back, enable the `kimi.useAgentCoreV1` setting and reload the window.

### Patch Changes

- Updated dependencies [[`6be2697`](https://github.com/MoonshotAI/kimi-code/commit/6be26978b123bacf1c5ebce52bbeb6f7b7ff0629), [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797), [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797), [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797)]:
  - @moonshot-ai/kimi-code-sdk@0.18.0

## 0.6.9

### Patch Changes

- Updated dependencies [[`c9bfe8b`](https://github.com/MoonshotAI/kimi-code/commit/c9bfe8b2c8314ba4ef8806fb3b92ac654c1d1860), [`c212ae9`](https://github.com/MoonshotAI/kimi-code/commit/c212ae9715371c0d7939c15e664acbe0d7cf7fc3)]:
  - @moonshot-ai/kimi-code-sdk@0.17.0

## 0.6.8

### Patch Changes

- Updated dependencies [[`437a1b8`](https://github.com/MoonshotAI/kimi-code/commit/437a1b8ba1b7e0f6662bdadc669564fdc58c3f5a), [`0b2e803`](https://github.com/MoonshotAI/kimi-code/commit/0b2e803d5e71afaab45212bb2ee6117ecbf8bbc9), [`3c9e3b2`](https://github.com/MoonshotAI/kimi-code/commit/3c9e3b297cf5286c761159c1b4d642c478fd394d)]:
  - @moonshot-ai/kimi-code-sdk@0.16.0

## 0.6.7

### Patch Changes

- [#2326](https://github.com/MoonshotAI/kimi-code/pull/2326) [`302b2cd`](https://github.com/MoonshotAI/kimi-code/commit/302b2cd680e0ec66f68b4572238de84ce311c5f4) Thanks [@gaoyuan1223m](https://github.com/gaoyuan1223m)! - Fix only the first question being answerable when the agent asked multiple questions at once; each question is now answered one by one and submitted together.

## 0.6.6

### Patch Changes

- [#2393](https://github.com/MoonshotAI/kimi-code/pull/2393) [`6d0a046`](https://github.com/MoonshotAI/kimi-code/commit/6d0a046488edda56219961b253c4787abae7a113) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix new users getting stranded on "Model setup required" with no way back to sign-in when the first login finishes authorization but fails to complete model setup; the screen now offers a path back to the sign-in page so login can be retried.
- [#2402](https://github.com/MoonshotAI/kimi-code/pull/2402) [`0f3b106`](https://github.com/MoonshotAI/kimi-code/commit/0f3b106c4260ad626f66bc5c457a535d3163f2bc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Reword the sign-in waiting message from "Waiting for authorization" to "Waiting for authentication".

- Updated dependencies [[`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa)]:
  - @moonshot-ai/kimi-code-sdk@0.15.0

## 0.6.5

### Patch Changes

- [#1994](https://github.com/MoonshotAI/kimi-code/pull/1994) [`beeb964`](https://github.com/MoonshotAI/kimi-code/commit/beeb964393c8f9a38c2b1e2273e4415fc434b16d) Thanks [@RealKai42](https://github.com/RealKai42)! - Reduce webview streaming re-render churn: settled assistant messages no longer re-render on every streaming delta, and local images over 10MB are no longer inlined into the webview DOM.
- Updated dependencies [[`ec88d35`](https://github.com/MoonshotAI/kimi-code/commit/ec88d352e8f4dc5e8ffd1212f016138458f69893), [`b5efba7`](https://github.com/MoonshotAI/kimi-code/commit/b5efba7abcaf4041f81ec520097a61e6546e8c50), [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6), [`e458323`](https://github.com/MoonshotAI/kimi-code/commit/e45832398d0d9cad98dbad1cbf1e5b103a20aace)]:
  - @moonshot-ai/kimi-code-sdk@0.14.0

## 0.6.4

### Changed

- Picking a model's highest thinking effort now applies to the current session
  only instead of becoming the global default: the top tier saves just the
  on/off toggle, lower tiers persist as the default as before, and
  re-confirming the current effort no longer rewrites the saved preference.
  The model and thinking pickers also note that switching mid-conversation
  invalidates the existing prompt cache.
- Unified the YOLO and Auto permission mode naming and descriptions with the
  CLI (`/afk` is now `/auto`), and approval requests that fall outside the
  active permission mode (sensitive files, plan reviews, ask rules) are now
  always shown to you instead of being auto-approved.

## 0.6.3

### Fixed

- Editor mentions now work for files outside the working directory, and paths
  containing spaces are quoted correctly.
- Cancelling a running turn now reliably reaches the engine, and the UI no
  longer reports a task as stopped when there is nothing to cancel.
- Attaching to or resuming an existing session no longer overwrites its model
  and thinking effort with the configured defaults; model or effort changes
  picked in the composer are applied when the prompt is sent.

## 0.6.2

### Fixed

- A core error arriving in the middle of a turn no longer corrupts the active
  turn; the turn now ends cleanly with an error instead of leaving the chat in
  a broken state.
- Kimi sign-in and connection failures now include the underlying transport
  cause (for example DNS or connection refused) instead of a generic error.
- Closed several FetchURL SSRF bypasses and the DNS-rebinding window.
- Tool calls interrupted mid-stream are now recorded and closed, so they no
  longer corrupt the session history.

## 0.6.1

### Fixed

- The **Sign in** action in the settings (gear) menu now actually starts the
  Kimi login flow and shows an error toast when sign-in fails, instead of
  silently doing nothing.

## 0.6.0

### Breaking

- Raised the minimum supported editor version to VS Code 1.100.0.
- Legacy Kimi Code OAuth credentials and MCP OAuth credentials are deliberately
  not migrated. Sign in to Kimi Code again and re-authorize affected MCP
  servers after upgrading.
- Removed the `kimi.executablePath` and `kimi.environmentVariables` settings.
  The old `kimi.environmentVariables.KIMI_SHARE_DIR` value is consulted only to
  discover legacy data during migration; it is not applied to the new runtime.
  The system-level `KIMI_CODE_HOME` environment variable remains supported.

### Changed

- Replaced the legacy Python/stdio runtime with the in-process Kimi Code Node
  SDK. The extension no longer downloads or starts a separate Kimi executable.
- The in-process engine is the same one that powers the Kimi Code CLI, so the
  agent gains CLI-parity capabilities beyond the legacy runtime, including
  parallel subagent swarms, background tasks, and long-running goal runs.
- Added an opt-in legacy migration prompt on the first launch that detects data
  from version 0.5.x. The migration copies or merges supported data into the
  current Kimi Code home and does not delete the legacy source. If migration is
  skipped or needs to be retried, run **Kimi Code: Migrate Legacy Data** from the
  Command Palette.
- When VS Code and the Kimi Code terminal app resolve to the same
  `KIMI_CODE_HOME`, they use the same configuration and session storage. Running
  the same session concurrently from multiple processes is not supported or
  protected by cross-process locking.
- The model picker groups models by provider when multiple providers are
  configured, keeps provider identity when display names match, and recognizes
  adaptive-thinking metadata. A configured custom default provider no longer
  requires dismissing the Kimi account login screen on every launch.
- The file changes panel and Undo actions use extension-maintained baselines.
  Files changed through Kimi's Write and Edit operations are tracked on a
  best-effort basis. File deletions performed inside Bash are not tracked by
  this baseline and therefore cannot be restored by the panel's Undo action.

### Fixed

- The `kimi.yoloMode` setting now reaches the permission engine: enabling it
  maps to the core `yolo` permission mode and takes effect when a session
  attaches, including sessions that previously stored a disabled auto-approve
  state.
- Kept the chat header and input toolbar readable when the sidebar is narrow:
  controls wrap and shrink instead of being clipped.

### Distribution boundary

Release packaging produces target-specific VSIX files for `darwin-x64`,
`darwin-arm64`, `linux-x64`, `linux-arm64`, `win32-x64`, and `win32-arm64`.
Archive and static verification for a target does not by itself prove that the
extension has run successfully in that target's Extension Host; runtime test
results must be recorded separately for each operating system and architecture.
