---
'@moonshot-ai/agent-core-v2': patch
---

On Windows, concurrent updates to the project registry no longer fail with `permission denied`: the lock file is created in append mode instead of being replaced before every update.
