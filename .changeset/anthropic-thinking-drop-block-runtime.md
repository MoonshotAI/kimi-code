---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
---

Detect Anthropic adaptive-thinking rejections caused by thinking block signature prefix mismatches, retry the request once with the thinking binding controls beta header and drop-block prefix mismatch behavior, and reuse that setting for later requests in the same session without rewriting conversation history.
