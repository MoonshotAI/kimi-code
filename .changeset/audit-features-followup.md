---
"@moonshot-ai/kimi-code": patch
---

A background task that fails — a hook warning, a skill activation, a skill catalog reload, a file-history touch, a tower roster update, an LSP server reply or a hook process teardown — is now reported instead of taking the session down with an unhandled rejection. A session query whose index rebuild runs past its time limit now logs a warning and marks its results as served from authoritative storage while the index is still rebuilding, instead of answering with no signal. Reclaiming a stale lock no longer deletes a lock another process has just taken, and a stale lock that cannot be read now gives up at the same deadline as ordinary contention instead of retrying without pause.
