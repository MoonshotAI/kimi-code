---
'@moonshot-ai/core': patch
---

Emit `step.started` after the `step.starting` hook chain passes, add `startBlocked` to `turn.started`, and remove duplicated prompt/origin/request echoes and payload-less blocked append events from loop lifecycle events.
