---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/kimi-code": patch
---

Include `experimental_beta` on `session_started` telemetry across the engine and harness session openers to record whether the host profile's Beta master switch is active, and record `changed_keys` plus `beta_enabled` on `experimental_features_apply`.
