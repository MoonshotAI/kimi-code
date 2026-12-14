---
'@moonshot-ai/agent-core-v2': minor
'@moonshot-ai/kimi-code': minor
'kimi-code-app': minor
---

Distinguish provider overload from user quota exhaustion when automatic Tower inbox wakes fail, without counting either toward the no-progress wake limit. Provider overload and transient failures (529, non-quota HTTP 429, 5xx, or connection errors) always retry automatically with short backoff (1 to 15 minutes, or `Retry-After`). User quota exhaustion (insufficient balance or an exhausted plan usage limit such as a 5-hour or weekly quota) retries on a longer schedule (15 minutes to 2 hours, or `Retry-After`), or stays paused until you send a message when `[tower] resume_after_quota` (or `KIMI_CODE_TOWER_RESUME_AFTER_QUOTA`) is `false`. Enable Tower with `KIMI_CODE_EXPERIMENTAL_TOWER=1` and `/tower on`, or in `/lab` on desktop.
