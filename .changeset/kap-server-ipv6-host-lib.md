---
'@moonshot-ai/kap-server': patch
---

Allow RFC 3986 bracketed IPv6 literal `Host` headers (such as `[2001:db8::1]:port`) in `isAllowedHost()` while rejecting malformed suffixes and non-IPv6 bracketed values.
