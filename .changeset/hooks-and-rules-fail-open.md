---
"@moonshot-ai/agent-core-v2": patch
---

Reload external hooks when the `hooks` config section changes and salvage valid entries in `permission.rules` and `hooks` instead of dropping the entire section on a single invalid entry.
