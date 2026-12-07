---
'@moonshot-ai/core': patch
'@moonshot-ai/kimi-code-sdk': patch
---

On Windows, atomic writes rename the new file over the old one instead of deleting the old one first. While a reader holds the file open they retry for about a second, and only then fall back to deleting the old file first, so concurrent readers no longer see the file missing. The file-system utilities also export the replace step on its own, in a variant that reports the error and leaves the old file in place when the retries run out.
