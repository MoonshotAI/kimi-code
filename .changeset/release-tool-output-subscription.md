---
"@moonshot-ai/core": patch
---

Release a tool's output subscription when its output closes so post-close appends are not forwarded during teardown hooks, and avoid retaining completed calls when a custom output's unsubscribe fails without detaching.
