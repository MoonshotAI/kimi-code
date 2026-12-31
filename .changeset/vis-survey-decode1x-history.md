---
"@moonshot-ai/agent-core-v2": patch
---

Expose in-memory restored journal records and pure 1.x undo and plan-revision helpers through the v1x compatibility boundary so session-rating history and the session inspector no longer depend on legacy engine event classes, with an unknown-version diagnostic fallback that stays isolated from canonical context frames.
