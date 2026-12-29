---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/acp-server": patch
---

Remove the built-in `coder`, `explore`, and `plan` subagent profiles, profile prompt prefixes, and the mutable global agent profile contribution list. Omit the `subagent_roles` reminder when no custom agent types are configured, and bind the built-in `subagent` profile by default whenever `subagent_type` is omitted.
