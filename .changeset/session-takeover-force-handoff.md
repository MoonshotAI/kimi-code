---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kimi-code-sdk": patch
"kimi-code-app": patch
"@moonshot-ai/kimi-code": patch
---

Unify session occupancy and takeover into a single lifecycle. Make session takeover interrupt the holder's active turn, compaction, pending approvals, and background tasks instead of declining, complete the handoff even when quiescence, flush, or local close steps fail, fall back to claiming an unresponsive same-host lock after the negotiation timeout, and atomically materialize a writable session scope before returning. Passive session reads (`resume`, `subscribe`, read-only `reload`) no longer acquire the session lock, lock ownership changes (`acquired`, `released`, `takeover`) are broadcast over `event.session.access_changed`, and `POST /prompts` surfaces `SESSION_OCCUPIED` / `SESSION_STALE` conflicts instead of silently resending. Desktop and Web remove the two-step Retry / Take over dialogs entirely: opening an occupied session or hitting a lock while sending hides the composer, restores the draft, and shows a read-only banner with the holder's live activity and background tasks; clicking Take over takes the session over without a dialog and automatically sends the pending message once. The terminal UI replaces its two-step prompt with a single `Session in use` confirmation (defaulting to Cancel) showing the holder's live activity via `inspect`.
