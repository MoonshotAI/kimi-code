---
'@moonshot-ai/core': patch
---

Keep records of a lock-guarded append log in memory instead of appending them once another writer has changed the log, and drop them on close, so a client that lost the log to another client no longer writes its outdated records after the other client's.
