---
"@moonshot-ai/acp-server": patch
---

Keep agent-started turns in order behind an editor prompt whose turn id has not arrived yet: their updates and client terminal creations now queue after the prompt's buffered updates instead of reaching `session/update` first, so a continuation's Bash call still attaches its terminal, and they are still flushed when the prompt is rejected.
