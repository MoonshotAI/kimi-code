---
"@moonshot-ai/kimi-code": patch
---

Show concrete `--allowed-host` and `KIMI_CODE_ALLOWED_HOSTS` URLs in the `kimi web` startup banner and the `allowed_urls` field of `--json` ready output. Reject malformed allowed-host entries (such as repeated trailing dots or URLs with credentials or paths) at startup with a clear error.
