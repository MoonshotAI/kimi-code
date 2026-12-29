---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-telemetry": patch
---

Send buffered telemetry events once on shutdown and store them for the next start when that fails, instead of waiting through the retry backoffs.
