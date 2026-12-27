---
"@moonshot-ai/agent-core-v2": patch
---

Harden session write-lock primitives for cooperative handoff, prevent concurrent lock theft during handoff windows, and keep locks held when idle flush fails.
