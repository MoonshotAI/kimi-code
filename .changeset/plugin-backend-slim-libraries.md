---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Drop legacy `.kimi-plugin/plugin.json` fallback and unused manifest schemas, store plugin UI secrets as `0600` JSON with one-way decryption of legacy envelopes, cache plugin data directory quota totals across writes, route plugin MCP tool calls through the shared management connection pool, encode proxied plugin fetch bodies once as either text or base64, remove the unreferenced `worktrees:check-merged` internal endpoint, check Git subdirectory plugin updates via remote ref SHAs instead of temporary clones, and scan `.kc-*` classes with regular expressions.
