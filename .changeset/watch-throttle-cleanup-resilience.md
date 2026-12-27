---
"@moonshot-ai/agent-core-v2": patch
---

Guard per-entry chokidar throttle timer cleanup during watcher disposal so private watcher API failures cannot abort teardown.
