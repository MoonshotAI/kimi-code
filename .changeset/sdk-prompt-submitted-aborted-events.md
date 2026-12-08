---
'@moonshot-ai/kimi-code-sdk': minor
---

Forward `prompt.submitted` and `prompt.aborted` on the SDK session event stream. Both types were already part of the public `Event` union; hosts can now observe when the engine accepts a prompt to follow up an early stop, and settle a prompt cancelled before its turn started.
