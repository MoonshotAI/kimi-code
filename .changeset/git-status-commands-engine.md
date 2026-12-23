---
"@moonshot-ai/agent-core-v2": patch
---

Read the branch, upstream, ahead and behind counts and the HEAD commit of a git status from a single `git status --porcelain=v2 --branch` run, which also reports a directory outside a work tree, instead of running `git rev-parse` before and after it. The reported HEAD commit is always its first seven characters.
