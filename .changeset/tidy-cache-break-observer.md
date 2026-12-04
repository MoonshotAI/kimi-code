---
"@moonshot-ai/agent-core-v2": patch
---

Move cross-request prompt cache-break detection and request fingerprinting out of the loop service into an independent agent-scoped feature, keeping request execution unaware of telemetry baselines.
