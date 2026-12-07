---
"@moonshot-ai/agent-core-v2": patch
---

Remove unused code that only tests still called: the full-history context transcript reducer (`reduceContextTranscript`, `createContextTranscriptReducer` and their types), the `selectRecentUserMessages` selector it used, the external hook spawn-options helper `buildHookSpawnOptions`, and the `fileOutputStore` re-export.
