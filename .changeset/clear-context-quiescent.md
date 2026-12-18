---
"@moonshot-ai/kimi-code-sdk": patch
---

Clearing the session context during a running turn now waits for that turn to end, clears the context, and then lets queued prompts run, instead of clearing history under the running turn.
