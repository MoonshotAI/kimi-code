---
"@moonshot-ai/agent-core-v2": patch
---

Honor unpaired legacy `context.undo` records written by releases up to 0.42.0 when restoring a session chain, while leaving paired branch-switch undos and unpruned journal reads unchanged.
