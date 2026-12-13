---
'@moonshot-ai/kimi-code': patch
---

Keep the context left after compaction within the model's compaction threshold so oversized prompts sent near the context limit recover in one compaction instead of failing repeatedly with context overflow.
