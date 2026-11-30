---
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Fall back to authoritative disk reads on empty workspace-scoped session index queries, self-heal malformed cursor rows during pagination, canonicalize bucket containment against symlink escapes, and validate custom session IDs (`session.id_invalid`) on create/fork targets while preserving containment-safe legacy nested session IDs on read/fork-source paths.
