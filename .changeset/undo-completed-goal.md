---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
---

Withdrawing a completed goal now removes its work from the model's memory, including goal reminders (older sessions too). Completion and blocker summaries are written in the same turn, without an extra turn, except at the per-turn step limit.
