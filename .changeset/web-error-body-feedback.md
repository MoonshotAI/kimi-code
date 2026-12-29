---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Return useful HTTP error details in FetchURL and WebSearch without adding large HTML error pages to model context. FetchURL preserves long error responses in task output files with head and tail previews and a readable output path.
