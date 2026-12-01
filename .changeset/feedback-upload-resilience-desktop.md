---
"kimi-code-app": patch
---

Make feedback session uploads more reliable on Windows by using the system proxy when no proxy environment variable is set, tolerating transient file locks during export, and retrying timed-out uploads.
