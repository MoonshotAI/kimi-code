---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Accept optional review query parameters on the filesystem git status and diff endpoints to return per-file staged and unstaged changes, repository operation state, recent commits, branch refs, single-commit or merge-base file lists, and scoped file diffs. Omitting the new parameters keeps the existing responses unchanged.
