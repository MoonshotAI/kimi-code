---
'@moonshot-ai/klient': minor
'@moonshot-ai/kimi-code-sdk': patch
'@moonshot-ai/acp-server': patch
---

Schedule manual compactions at the current turn boundary when the agent is busy instead of rejecting, return the compaction prompt id and whether it started immediately or was scheduled, publish compaction schedule changes on the SDK event stream, and allow cancelling a scheduled compaction through the existing cancellation entry points.
