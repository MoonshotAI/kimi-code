---
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Reject path-traversal/escaping session IDs (`session.id_invalid`) on create, fork and createChild while preserving containment-safe nested session IDs.
