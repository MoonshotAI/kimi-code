---
"@moonshot-ai/agent-core-v2": patch
---

Shrink the global project catalog write lock critical section by skipping the lock on existing-catalog reads, running async update mutators outside the cross-process file lock with optimistic version checks, serializing same-process updates in memory, and reporting lock timeouts as structured `storage.locked` StorageErrors instead of raw `ELOCKED`.
