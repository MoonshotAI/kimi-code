---
'@moonshot-ai/agent-core-v2': patch
---

Sort the working directory listing in the system prompt by UTF-16 code unit instead of the host locale, so the same project produces the same listing on every machine.
