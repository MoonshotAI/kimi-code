---
"@moonshot-ai/agent-core-v2": patch
---

Rename the session index project identifier across its types, checkpoint, and SQLite schema (rebuilding as a new schema-versioned database while leaving older index files untouched), serve a previously published session index immediately at startup without waiting for database write locks or background reconciliation, retry transient I/O errors when opening the database, and add telemetry and logs for session index preparation, fallback reads, reconciliation, slow synchronous calls, lock contention, and corruption quarantine.
