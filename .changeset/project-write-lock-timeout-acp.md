---
"@moonshot-ai/acp-server": patch
---

Return structured JSON-RPC error data (`code` and diagnostic fields such as `op`, `path`, and `waitedMs`) when session lifecycle requests fail with an engine `Error2` such as `storage.locked`.
