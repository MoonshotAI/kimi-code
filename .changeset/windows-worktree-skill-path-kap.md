---
'@moonshot-ai/kap-server': patch
---

On Windows, a repository skill named by its main-checkout path is found again once the session runs in its own worktree, so activating it no longer fails with 40415 and a skill activation held during worktree setup runs when setup finishes.
