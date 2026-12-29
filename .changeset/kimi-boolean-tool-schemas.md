---
"@moonshot-ai/core": patch
---

Send boolean property schemas of tools to Kimi as object schemas, and leave out properties declared as `false`, so that valid MCP tool schemas are no longer rejected.
