---
"@moonshot-ai/kimi-code": patch
---

A background task that fails — a hook warning, a skill activation, a skill catalog reload, a file-history touch, a tower roster update, an LSP server reply or a hook process teardown — is now reported instead of taking the session down with an unhandled rejection. A session query whose index rebuild runs past its time limit now fails with a retryable error instead of answering from a half-built index, and reclaiming a stale lock no longer deletes a lock another process has just taken.
