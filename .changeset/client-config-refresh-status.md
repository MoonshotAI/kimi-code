---
"@moonshot-ai/agent-core-v2": patch
---

Fetch model instructions and the subagent model pool in one request when both are ready, without waiting for the business workspace check. Limit background refreshes of `model_system_prompt`, `secondary_model`, and `business_system_prompt` to once every five minutes per config and identity.

Report `client_config_refresh` per config with the HTTP `status` for HTTP errors and a new `missing` outcome for unconfigured entries in a successful batch.
