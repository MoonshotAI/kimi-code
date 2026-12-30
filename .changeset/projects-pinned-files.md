---
"kimi-code-app": minor
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
---

Projects: sub-sessions pin the few files or folders that are their result with the new PinFiles tool, at most 5 each, and "Outcome" in Details shows these pins with their note instead of every file in outputs/. "Show all" lists the other files of outputs/ after them, each subfolder as one item. Unpin takes a pin away and leaves the file; the sub-session does not pin it again by itself. A pin in a worktree is still found in the main folder after the worktree is merged and cleaned up, and sub-sessions created by an earlier version get PinFiles in their next turn.
