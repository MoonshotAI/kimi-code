---
'@moonshot-ai/agent-core-v2': patch
---

Move legacy turn outcome and step finish reason vocabulary mappings out of the agent loop into the wire persistence layer, so live projections expose native core finish reasons while 1.x disk encoding stays unchanged. Build conversation history, compaction payloads, and history forks directly from core message constructors instead of round-tripping through legacy context wrappers and tool-note splicing heuristics.
