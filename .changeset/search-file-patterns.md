---
"@moonshot-ai/agent-core-v2": patch
---

Resolve `Grep` `glob` patterns that contain a slash against the search path instead of matching nothing. On Windows, `Grep` and `Glob` patterns may separate folders with backslashes.
