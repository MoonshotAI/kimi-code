---
"@moonshot-ai/kap-server": patch
---

Extend `POST /api/v1/sessions/{session_id}/rating` with optional `allow_nps` and `allow_survey` flags on `evaluate`, an `nps` appearance variant carrying localized copy and survey URL metadata, and `nps_shown`, `nps_clicked`, `nps_dismiss`, `nps_abandon`, and `nps_status` operations. Existing callers that omit the new flags continue receiving `session` and `long_context` appearances unchanged when no NPS campaign is active.
