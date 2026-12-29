---
"@moonshot-ai/core": patch
---

Keep the loop intake held after an abort that does not continue so detached background completions wait for the next input instead of starting a turn.
