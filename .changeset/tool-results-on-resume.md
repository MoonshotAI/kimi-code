---
'@moonshot-ai/agent-core-v2': patch
---

Journal a tool result as the tool message the model received. The journaled duration now comes from that message, so a tool that threw, a tool that a stop cut off, and the authenticate result of a deferred MCP server no longer gain a duration their live message never had. A call that a second stop ends before its executor settles is journaled with the interrupted result the model received instead of the executor's pending result. A resumed session showed the model a different tool message in both cases and broke the prompt cache prefix.
