---
"@moonshot-ai/agent-core-v2": patch
---

Include the HTTP `status` code in `client_config_refresh` telemetry to distinguish a 404 for an unpublished config from authentication or server errors. Limit background refreshes of `secondary_model`, `model_system_prompt`, and `business_system_prompt` to once every five minutes per config for the same identity.
