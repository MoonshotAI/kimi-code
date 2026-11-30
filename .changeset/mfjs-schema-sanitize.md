---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
---

Harden Kimi MFJS tool schema normalization (circular `$ref` cutoffs, mixed-type `enum` splitting, array `type` / coexisting `type` + union intersection, tuple `items` / `prefixItems`, embedded `$id` fragment roots, and `$anchor` preservation) during Kimi serialization without mutating shared MCP schemas, and support `disabled` as an alias for `enabled` in MCP server config.
