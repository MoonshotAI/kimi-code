---
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/agent-core-v2": patch
---

Evaluate explicit permission rules and exact session approvals before built-in guards: matching `allow` rules and "Approve for this session" entries now bypass dangerous-command prompts and experimental Auto Review, while user `ask` rules in Ask When Needed mode always require human confirmation even for dangerous commands.
