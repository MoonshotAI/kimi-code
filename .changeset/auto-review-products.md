---
"@moonshot-ai/kimi-code": minor
"kimi-code-app": patch
"kimi-code": patch
---

Add experimental tool approval review (`auto_review`), where a separate model reviews Bash and MCP tool calls in Ask When Needed and Never Ask modes, directly blocks clear denials, and escalates ambiguous calls with confirmation reasons in Ask When Needed approval prompts. Enable it in `/lab` or Settings > Lab (**Tool approval review**), with `KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW=1`, or with `auto_review = true` under `[experimental.cli]` / `[experimental.desktop]`.
