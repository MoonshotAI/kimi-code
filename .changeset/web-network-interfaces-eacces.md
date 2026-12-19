---
"@moonshot-ai/kimi-code": patch
---

Handle `EACCES` errors from `os.networkInterfaces()` when starting `kimi web --host 0.0.0.0` on restricted platforms such as Android/Termux.
