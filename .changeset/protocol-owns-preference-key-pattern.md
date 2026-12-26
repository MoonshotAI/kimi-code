---
"@moonshot-ai/kap-server": patch
---

The protocol schemas keep their own copy of the UI preference key pattern, so their only runtime dependency is zod. A test keeps the copy identical to the pattern the preference store uses.
