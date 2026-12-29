---
"@moonshot-ai/agent-core-v2": patch
---

Compile the output schema of an MCP tool the first time the tool returns structured content, instead of compiling the schema of every tool each time a server's tools are listed. A tool whose output schema cannot be compiled no longer fails the listing; its results are returned without that check.
