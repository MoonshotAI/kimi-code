---
"@moonshot-ai/agent-core-v2": patch
---

Unref chokidar throttle timers on non-persistent file watches and clear pending throttle timers on dispose so closed watchers do not delay process exit.
