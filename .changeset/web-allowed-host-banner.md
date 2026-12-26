---
"@moonshot-ai/kimi-code": patch
---

Show concrete `--allowed-host` and `KIMI_CODE_ALLOWED_HOSTS` URLs (carrying `#token=` when authentication is enabled) in the `kimi web` startup banner (including the one-line ready output when `--log-level` is set) and the `allowed_urls` field of `--json` ready output. Reject malformed allowed-host entries (such as repeated trailing dots, empty hostname labels, URL-forbidden characters, bracketed non-IPv6 hosts or bracket suffixes, non-numeric ports, IPv6 zone IDs, link-local, multicast, or limited-broadcast addresses, or URLs with credentials or paths) at startup with a clear error.
