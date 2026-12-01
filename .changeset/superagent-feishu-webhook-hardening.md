---
"@moonshot-ai/kimi-code": patch
---

Harden the experimental SuperAgent Feishu webhook (enable it with `[experimental] superagent = true` or `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`). A delivery whose intake fails is no longer lost: the webhook answers with a retryable error and the retried delivery is processed, while a repeated delivery of an accepted message is still ignored. The webhook also logs a one-time warning when it accepts an event without signature verification, and configuring an Encrypt Key is now documented as the way to require a signed callback.

Feishu secrets can no longer be written in `config.toml`: `app_secret`, `verification_token` and `encrypt_key` are gone. Name an environment variable with `app_secret_env`, `verification_token_env` or `encrypt_key_env`, or set `FEISHU_APP_SECRET`, `FEISHU_VERIFICATION_TOKEN` and `FEISHU_ENCRYPT_KEY` in the environment; a config file that still carries one of the removed keys is rejected.
