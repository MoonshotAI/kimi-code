---
"@moonshot-ai/kap-server": patch
---

Match allowed hosts case-insensitively and ignore trailing dots, optional ports, and IPv6 brackets on both request Host headers and configured allowlist entries, reject malformed allowlist entries (such as repeated trailing dots, empty hostname labels, URL-forbidden characters, bracketed non-IPv6 hosts or bracket suffixes, non-numeric ports, IPv6 zone IDs, link-local, multicast, or limited-broadcast addresses, or URL credentials and paths) before allocating server resources at startup with a clear error, and document the optional `allowed_urls` field of `kimi web --json` in the bundled KAP runtime guide.
