---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code-oauth": patch
---

Bound feedback storage part uploads to five minutes, raise upload URL and completion timeouts to 30s and 60s with bounded completion retries, support per-request proxy dispatchers, retry transient session export file locks while skipping locked non-core files, and report proxy, retry, and skipped-file counters in upload telemetry.
