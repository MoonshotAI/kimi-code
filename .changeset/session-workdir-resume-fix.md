---
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Fall back to authoritative disk reads on empty workspace-scoped session index queries, self-heal malformed cursor rows during pagination, canonicalize workspace bucket and session entry paths against symlink escapes, and reject path-traversal/escaping session IDs (`session.id_invalid`) while preserving containment-safe nested session IDs.
