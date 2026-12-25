---
"@moonshot-ai/kap-server": minor
---

Include the read-only `secondary_model_cloud` field in `GET /api/v1/config` and `POST /api/v1/config` responses, carrying the active cloud default subagent model pool when no local `[secondary_model]` pool is configured and `null` otherwise.
