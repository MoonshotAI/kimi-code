---
"@moonshot-ai/kap-server": minor
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Expose `continuation` (`"turn"`, `"background"`, or `"none"`) on ended conversation turns in WebSocket frames and REST turn pages to indicate whether another turn follows, background tasks are still running, or all work has finished. The web and desktop apps suppress completion notifications between consecutive queued turns, while still notifying when background tasks remain running.
