---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/acp-server": patch
---

Remove the built-in `coder`, `explore`, and `plan` subagent profiles, profile prompt prefixes, and the mutable global agent profile contribution list. Omit the `subagent_roles` reminder when no custom agent types are configured, and bind the built-in `subagent` profile (with its own standalone system prompt) whenever `subagent_type` is omitted, or is `"coder"` without a custom `coder` agent.
