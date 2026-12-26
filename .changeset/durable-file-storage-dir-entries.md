---
"@moonshot-ai/core": patch
---

Sync the parent directory whenever a stored file is created or atomically replaced, while keeping bounded file-descriptor anchors for active append logs so repeated appends to the same file avoid redundant directory syncs.
