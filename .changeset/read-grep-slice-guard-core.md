---
'@moonshot-ai/agent-core-v2': patch
---

Lower the default `Read` character budget from 100,000 to 25,000 (keeping the 100,000 maximum) and remove `Grep`/`Read` schema constraints that discouraged searching known files or mandated sequential full-file paging.
