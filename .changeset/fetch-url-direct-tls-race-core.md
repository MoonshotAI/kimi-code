---
"@moonshot-ai/agent-core-v2": patch
---

Connect direct HTTPS FetchURL requests over TCP before starting TLS so failed dual-stack candidates reject as request errors instead of crashing the process.
