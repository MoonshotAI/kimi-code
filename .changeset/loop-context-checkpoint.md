---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
---

Accept loop history replacement only at an editable boundary for every reason, and carry an optional retained-range start and an open checkpoint field slot on the recorded context replacement. Compaction applies its summary through this replacement only: a background compaction that finishes mid-request now waits for the next step start or an idle loop instead of rewriting history under the running request.
