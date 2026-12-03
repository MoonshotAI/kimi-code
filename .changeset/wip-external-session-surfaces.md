---
"kimi-code-app": patch
"@moonshot-ai/app-client": patch
---

Follow sessions that a terminal (CLI) or another client is running instead of showing them as stopped. The desktop keeps the live transcript visible with a read-only notice that offers pausing the live sync or taking the session over, and a new setting in the desktop and mobile settings turns live sync off globally. Taking over now drops the notice immediately, and a status refresh that was already in flight can no longer bring the old owner back.
