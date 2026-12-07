---
'@moonshot-ai/core': patch
'@moonshot-ai/kimi-code-sdk': patch
---

On Windows, atomic writes rename the new file over the old one instead of deleting the old one first, so a concurrent reader no longer finds the file missing. If a reader keeps the file open for more than about a second, the write falls back to deleting the old file first, as before. The file-system utilities also export the replace step on its own, in a variant that reports the error and leaves the old file in place when the retries run out.
