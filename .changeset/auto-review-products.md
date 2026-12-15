---
"@moonshot-ai/kimi-code": minor
"kimi-code-app": patch
"kimi-code": patch
---

Add experimental Auto Review, where a separate model reviews Bash and MCP tool calls in Ask When Needed and Never Ask modes, directly blocks clear denials, and escalates ambiguous calls with confirmation reasons in Ask When Needed approval prompts. Enable it with `KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW=1` or `auto_review = true` under `[experimental.cli]` / `[experimental.desktop]`.
