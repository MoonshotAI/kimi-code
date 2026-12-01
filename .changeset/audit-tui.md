---
"@moonshot-ai/kimi-code": patch
---

Fix four terminal UI faults: a model refresh that times out now reports it instead of opening the picker on a stale list, a status-line command that exits without reading its input no longer takes the process down, a queued `/compact` that loses a race is retried once per backoff instead of twice and keeps its own retry when the session changes while it waits, and quitting no longer leaves a timer running.
