---
"@moonshot-ai/acp-server": patch
---

Keep agent-started turns in order behind an editor prompt whose turn id has not arrived yet: their updates now queue after the prompt's buffered updates instead of reaching `session/update` first, and are still flushed when the prompt is rejected.
