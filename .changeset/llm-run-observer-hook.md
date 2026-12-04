---
"@moonshot-ai/core": patch
---

Route LLM run observation through a single optional execution hook on the requester with per-run listener snapshots, keeping the loop requester free of observer plumbing while preserving usage completion on both turn and side requests.
