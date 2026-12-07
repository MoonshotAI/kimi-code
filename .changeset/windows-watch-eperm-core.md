---
'@moonshot-ai/agent-core-v2': patch
---

File watching no longer throws an uncaught error from a non-persistent watcher: the error now reaches the watcher's error handler on every platform. On Windows, the `EPERM` raised when the directory of a watched file is deleted is ignored once the path can no longer be opened, so the watch ends quietly, as on macOS and Linux.
