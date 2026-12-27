---
'@moonshot-ai/agent-core-v2': patch
---

Align loop history, journal, and prompt projection with slimmer core lifecycle facts: preserve tool result notes and error flags in core attributes, read step timing from `llm.ended`, settle `TurnCancel(active)` before `loop.abort()` without `includeStarting`, and drop the unused `unappendedUserPrompt` helper.
