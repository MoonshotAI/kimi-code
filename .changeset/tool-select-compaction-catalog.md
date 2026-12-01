---
'@moonshot-ai/agent-core-v2': patch
---

Fold every loadable-tool change recorded since the last announcement into one added/removed delta instead of announcing one change per step. After compaction drops the persisted announcements, the first request now states the whole difference to the current catalog instead of replaying the change log from the start, where tools already disconnected were announced as new. A tool added and removed inside the window is omitted, and a same-name version change keeps its removed and added pair.
