---
"kimi-code-app": patch
---

Collapse project groups by default in Settings > Worktrees instead of expanding every project group on open, while auto-expanding groups with unviewed failed worktree removals, including when a retried removal fails again. Users who relied on the previous expanded-on-open default lose it on upgrade and can restore it with the persisted "Expand all by default" toggle in the Worktrees header.
