---
"kimi-code-app": patch
---

Fix the project editor on Windows listing a folder twice and refusing to save when the same folder was added with different slashes or letter case. A file path opened from a network share whose path uses forward slashes now resolves against that share instead of being treated as a local path.
