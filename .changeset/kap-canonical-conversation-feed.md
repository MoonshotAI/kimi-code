---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Fold KAP conversation state from canonical replay frames and live loop events through a single reducer, preserving step block timing, request debug metadata, persisted turn errors, and event timestamps across live streaming, undo, compaction, and cold replay.
