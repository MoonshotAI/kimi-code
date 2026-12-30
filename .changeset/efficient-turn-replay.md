---
"@moonshot-ai/agent-core-v2": patch
---

Reuse the turn state draft during replay to avoid copying the full list of undo targets for each prompt.
