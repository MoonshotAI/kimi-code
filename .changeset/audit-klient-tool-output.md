---
"@moonshot-ai/klient": patch
---

Carry the engine's live output chunk (`output: { offset, text }`) on the `tool.updated` agent event instead of dropping it during contract validation.
