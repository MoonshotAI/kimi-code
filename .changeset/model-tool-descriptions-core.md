---
"@moonshot-ai/agent-core-v2": patch
---

Save built-in tool descriptions from `model_system_prompt` rules in the optional `profile.bind.toolDescriptions` field so they survive a fork or restart before the first turn without freezing the tool list early.
