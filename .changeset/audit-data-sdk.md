---
"@moonshot-ai/kimi-code": patch
---

Signing in with Google no longer accepts a malformed token response that would store an unusable credential, and a browser callback that arrives with the wrong state no longer cancels the login in progress — it now answers that request with an error page while the login keeps waiting for the real callback, up to its 15-minute deadline.
