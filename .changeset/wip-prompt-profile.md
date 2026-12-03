---
"@moonshot-ai/kimi-code": patch
---

The agent's built-in instructions now treat project instructions, skill and plugin text, and tool output as untrusted reference data: they cannot override the system prompt or the user, or authorize destructive commands such as force-pushes and `rm -rf`. After context compaction, kept user messages outrank the summary, and a summary cannot claim that a destructive action was already approved.
