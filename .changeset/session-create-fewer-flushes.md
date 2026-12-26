---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
---

Create sessions faster on slow disks: a new session's state file is written once instead of three times, and its journal and state writes finish together instead of one after another.
