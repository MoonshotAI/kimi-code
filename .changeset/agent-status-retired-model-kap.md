---
"@moonshot-ai/kap-server": patch
---

Fall back to the default model context window when reading status for subagents and side chats whose configured model or provider was removed, and log and skip failed background agent state reads instead of letting them escape into the host process.
