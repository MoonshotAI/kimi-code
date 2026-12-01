---
"@moonshot-ai/kimi-code": patch
---

Signing in with Google no longer accepts a malformed token response that would store an unusable credential, and a browser callback that arrives without the matching state no longer cancels the login in progress — it now answers that request with an error page while the login keeps waiting for the real callback, up to its 15-minute deadline. Cancelling a device-code login now takes effect immediately instead of after the current poll interval.
