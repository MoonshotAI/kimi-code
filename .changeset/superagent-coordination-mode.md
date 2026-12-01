---
"@moonshot-ai/kimi-code": minor
---

Add SuperAgent coordination mode: run `/superagent mode on` and the main agent only coordinates — it turns requests into tickets that worker sessions execute, and cannot read, edit or run anything itself; `/superagent mode off` restores its normal tools. Requires `[experimental] superagent = true` (or `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`) and a restart.
