---
'@moonshot-ai/kap-server': patch
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
---

Allow bracketed IPv6 literal `Host` headers (such as `[2409:...]:port`) in `kimi web` host validation while still rejecting non-IPv6 bracketed hosts.
