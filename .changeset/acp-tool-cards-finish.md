---
"@moonshot-ai/kimi-code": patch
---

Fix tool cards that never finish or lose their content in editors that use `kimi acp`. Edits keep their diff after they complete, a background command's card completes when the command ends, and stopping a turn closes the calls that had not started.
