---
"@moonshot-ai/core": patch
---

Exclude inode change time from file journal revisions so metadata-only updates such as extended attributes or permission changes are not treated as external journal writes, and report unflushed record counts by scope prefix.
