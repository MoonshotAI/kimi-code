---
"@moonshot-ai/acp-server": patch
"@moonshot-ai/kimi-code": patch
---

Keep ACP `session/prompt` open across immediate `continuation: "turn"` handoffs so continuation turns stream under the active prompt instead of resolving prematurely with `end_turn`.
