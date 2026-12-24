---
"@moonshot-ai/agent-core-v2": patch
---

Run `UserPromptSubmit` hooks for user messages steered into a running turn, with `is_steer: true`. The message stays queued while the hooks run; a blocked message is never sent to the model and the running turn continues.
