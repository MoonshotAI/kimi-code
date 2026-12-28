---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/kimi-code-product": patch
---

`/init` now submits the AGENTS.md generation prompt directly to the main agent as a regular user turn instead of spawning a session-init subagent. The full prompt is echoed as a normal user message (live, on replay, and across session views) and can be undone like a typed prompt. `session.init()` resolves once the prompt is admitted; generation progress and completion are reported on the main agent's turn event stream, and cancelling the session cancels the `/init` turn through the normal turn cancellation path.
