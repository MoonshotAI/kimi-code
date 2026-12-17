---
"@moonshot-ai/agent-core-v2": patch
---

Share one run of an identical git or gh command among callers that request it at the same time, treat a status read scoped to the repository root like an unscoped read, and read the current branch from the HEAD file so pull request lookups no longer start git.
