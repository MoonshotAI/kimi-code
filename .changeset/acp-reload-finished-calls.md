---
"@moonshot-ai/kimi-code": patch
---

Keep finished tool calls marked as finished when an editor loads a session of `kimi acp` again while Kimi is working on its own, for example after a background command ended. Before, they stayed "in progress".
