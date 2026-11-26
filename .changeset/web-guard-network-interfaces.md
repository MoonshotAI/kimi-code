---
"@moonshot-ai/kimi-code": patch
---

Do not crash when the platform cannot enumerate network interfaces. `os.networkInterfaces()` throws on Android, where the interface list is not readable by ordinary apps; `kimi web` now falls back to reporting no network addresses instead of exiting with an uncaught error.
