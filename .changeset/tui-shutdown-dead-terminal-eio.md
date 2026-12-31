---
"@moonshot-ai/kimi-code": patch
---

Fix the TUI crashing with a `write EIO` or `EPIPE` error and exit code 1 when the terminal closes right after it receives `SIGINT` or `SIGTERM`.
