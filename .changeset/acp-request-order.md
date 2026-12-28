---
"@moonshot-ai/kimi-code": patch
---

Handle what an editor sends to `kimi acp` in the order it was sent. A new message right after a cancel is no longer rejected, a cancel right after a message is no longer ignored, and a session that is closed and reopened at once stays open.
