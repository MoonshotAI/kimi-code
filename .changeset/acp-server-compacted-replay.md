---
"@moonshot-ai/acp-server": patch
---

Replay the whole journal of a compacted session on load, with tool call ids that later calls cannot reuse, and release a terminal only after the last update of its card.
