---
"@moonshot-ai/agent-core-v2": minor
---

Add top-level `backend` private Node.js plugin backends with pooled single-process `\n`-delimited NDJSON RPC and bidirectional streaming turn execution, add in-memory dynamic model provider registration (`providers:register` scope, `http` / `acp` / `backend` transports, `effortWireModels`, built-in ACP v1 turn runner, cross-model / undo / compaction session sync, and isolated compaction), support forward-compatible plugin manifests with `activationEvents`, Lucide icon aliases, and `.json` hot reload, add guarded read-only `workspace:files` and `workspace:git` plugin scopes, and support `appendToolOutput` on `PostToolUse` (appending to the full tool output beyond the 2,000-character preview within the 50,000-character tool output cap) plus bounded-await `PostToolBatch` hook context.
