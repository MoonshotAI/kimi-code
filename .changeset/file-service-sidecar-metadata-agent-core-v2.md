---
'@moonshot-ai/agent-core-v2': patch
---

Store per-upload metadata in independent records instead of one shared index, and read metadata from disk on every lookup so concurrent processes sharing a home directory see each other's uploads.
