---
"@moonshot-ai/kap-server": patch
---

Return HTTP 400, 404, and 500 status codes with JSON error envelopes when `POST /api/v1/sessions/{session_id}/export` fails instead of returning error envelopes with HTTP 200.
