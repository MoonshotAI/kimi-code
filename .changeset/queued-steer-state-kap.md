---
"@moonshot-ai/kap-server": patch
---

Add `steer` to the prompts in `queue` frames: `checking` while a `UserPromptSubmit` hook decides about a steered prompt, `refused` once it was not let in.
