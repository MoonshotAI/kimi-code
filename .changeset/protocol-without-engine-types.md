---
"@moonshot-ai/kap-server": patch
---

The protocol schemas no longer import engine types. The plugin permission, trust level, setting type and hook event value lists are now compared with the engine's types in a type-level test, in both directions.
