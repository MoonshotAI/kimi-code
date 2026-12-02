---
"@moonshot-ai/agent-core-v2": patch
---

Resolve pool-bound subagent thinking to a concrete effort at plan time (`default_effort`, then `off` when `[thinking].enabled = false` except for always-thinking models, then the bound model's own default) so the global `[thinking].effort` no longer leaks in for models without a declared default, and reject an unsupported `default_effort` when binding a pool model so mid-session config edits fail the spawn.
