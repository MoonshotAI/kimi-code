---
"@moonshot-ai/agent-core-v2": patch
---

Accept clean-stop compaction summaries that open a `<summary>` block without a closing `</summary>` tag when the summary body is substantial or after a corrective retry, and remind the model on retry to close `<summary>...</summary>` before stopping.
