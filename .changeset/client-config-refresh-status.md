---
"@moonshot-ai/agent-core-v2": patch
---

Include the HTTP `status` code in `client_config_refresh` telemetry when `outcome` is `http_error`, so a 404 for an unpublished config can be told apart from auth or server errors, and limit background refreshes of `model_system_prompt` and `business_system_prompt` to at most once every 5 minutes.
