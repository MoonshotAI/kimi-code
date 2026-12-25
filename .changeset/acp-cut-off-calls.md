---
"@moonshot-ai/kimi-code": patch
---

Mark a tool card as failed in `kimi acp` when the model request is cut off while the call is still being written, instead of leaving it running forever, and show the cards of unfinished calls correctly after an editor reopens the session.
