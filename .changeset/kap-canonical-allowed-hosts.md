---
"@moonshot-ai/kap-server": patch
---

Match allowed hosts case-insensitively and ignore trailing dots, optional ports, and IPv6 brackets on both request Host headers and configured allowlist entries, and document the optional `allowed_urls` field of `kimi web --json` in the bundled KAP runtime guide.
