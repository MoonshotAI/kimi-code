---
'@moonshot-ai/agent-core-v2': patch
---

Scan each wire log once into a single in-memory replica during cold restore, commit appends to that replica synchronously, and retry failed blob and line writes in order without dropping records.
