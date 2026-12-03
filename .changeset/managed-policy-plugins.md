---
"@moonshot-ai/agent-core-v2": minor
---

Load organization-managed plugins read-only from `<osManagedRoot>/plugins/<dir>/` with recursive trust checks and fail-closed manifest validation, shadowing same-ID user plugins and blocking user mutations. Deliver managed plugin system prompts as request-time managed instructions, run managed plugin hooks and MCP servers (via the `managed-plugin` source) even under `allow_managed_only`, prioritize managed plugin skills and agents, and enforce `policy.toml [plugins]` constraints.
