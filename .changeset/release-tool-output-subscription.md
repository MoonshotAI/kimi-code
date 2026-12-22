---
"@moonshot-ai/core": patch
---

Emit tool output events directly for each tool's own writes instead of subscribing to the shared output body, so completed calls never hold or receive listeners on external output stores.
