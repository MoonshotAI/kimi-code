---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Report a reason when a model provider answers an HTTP error without a usable message. A body that is not JSON now yields the HTML page title or up to 300 characters of its plain text, and an error payload whose message would be empty names the HTTP status, for example `HTTP 502 Bad Gateway`. Google GenAI errors no longer carry whole HTML pages. Error kinds, codes, and retryability are unchanged.
