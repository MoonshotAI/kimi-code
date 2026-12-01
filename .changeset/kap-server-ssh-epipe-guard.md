---
"@moonshot-ai/kap-server": patch
---

Absorb broken SSH host pipe errors and late RPC write failures after stream disposal instead of letting them escape as uncaught exceptions.
