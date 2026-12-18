---
'@moonshot-ai/kap-server': minor
---

Add `GET /api/v1/sessions/{session_id}/context/exchanges` and `GET /api/v1/sessions/{session_id}/context/exchanges/{exchange_id}`, which list a session agent's LLM requests rebuilt from its wire records with per-request token deltas, cache breaks, and lifecycle events, and return one request's items, tool audit, and delta from the previous request.
