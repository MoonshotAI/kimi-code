---
"@moonshot-ai/kimi-code-sdk": patch
---

Open agents through the outer lifecycle boundary before accepting writes, keeping session creation and listing independent of MCP startup while eagerly opening the main agent on resume and agent-level reads so restored background task completions are delivered.
