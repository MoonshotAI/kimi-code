---
"@moonshot-ai/kimi-code": patch
---

Fix `kimi acp` losing the part of an answer already shown when a signal ends it in the middle of that answer. `SessionEnd` hooks now also run when `kimi acp` exits.
