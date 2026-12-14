---
'@moonshot-ai/agent-core-v2': minor
'@moonshot-ai/kimi-code': minor
'kimi-code-app': minor
---

Separate Tower inbox wake backoff for provider overload (1–15m auto-retry) and quota exhaustion (15m–2h auto-retry), plus `KIMI_CODE_TOWER_RESUME_AFTER_QUOTA=0` to disable automatic quota-exhaustion retries. Migrate pre-`TowerExec` session tool allowlists on restore and reject Tower activation when `TowerExec` is unavailable.
