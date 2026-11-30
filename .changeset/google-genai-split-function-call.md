---
'@moonshot-ai/core': patch
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
'kimi-code': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Merge unnamed streaming `functionCall` continuation fragments into the pending tool call in the Google GenAI decoder so split tool-call arguments are preserved instead of dropped.
