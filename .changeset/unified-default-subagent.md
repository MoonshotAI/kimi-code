---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Replace the built-in `coder`, `explore`, and `plan` subagent types with a unified default subagent that uses its own standalone system prompt. Passing `subagent_type: "coder"` still works unless you define a custom `coder` agent. Add Markdown files in your `agents/` directory to define custom role-specific subagents.
