---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/klient': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Bind the default main-agent profile during agent creation, warm up the startup barrier as soon as the agent scope is assembled, and await agent readiness before admitting prompts so a prompt accepted as a turn is never exposed in the queue while MCP connects.
