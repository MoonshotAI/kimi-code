---
'@moonshot-ai/kap-server': minor
---

Issue revocable media preview grants scoped to individual file downloads with bounded range responses and lease lifetimes. Reject invalid or unsatisfiable ranges with HTTP 416 instead of falling back to a complete file response.
