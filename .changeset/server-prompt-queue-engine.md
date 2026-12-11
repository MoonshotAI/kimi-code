---
'@moonshot-ai/agent-core-v2': minor
---

Decide prompt admission synchronously as an immediate turn, steer, or queued prompt across all submission entries, and schedule manual compactions at the current turn boundary by gating the loop while queued prompts wait, without transient idle states, premature subagent completion, or lost Stop hooks. Scheduled compactions deduplicate bare repeats, accept instruction updates, skip bare requests when an auto-compaction already ran, and block undo, fork, and reload until they settle.
