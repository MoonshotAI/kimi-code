---
"@moonshot-ai/kap-server": patch
"@moonshot-ai/agent-core-v2": patch
---

Include `item.debug` step metrics in conversation turns without requiring `KIMI_CODE_DEBUG=1`, emit post-end debug attachments via `item.updated`, and preview `toolSelect` tool/history shaping on context inspection endpoints without mutating session state.
