---
"@moonshot-ai/agent-core-v2": patch
---

Read git status, line counts and file diffs without rewriting the repository index: `git status` runs with `GIT_OPTIONAL_LOCKS=0`, and tracked diffs use `git diff-index -M` instead of `git diff`, so a git command the user runs at the same time no longer fails on `index.lock`. Line counts and file diffs no longer follow the user's `diff.renames`, `diff.external`, `diff.noprefix` and `diff.mnemonicPrefix` settings: renames are always paired and diffs always use the standard unified format.
