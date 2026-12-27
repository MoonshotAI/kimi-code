---
"kimi-code-app": patch
---

Unify session display status across the sidebar, tabs, mobile session list, system tray/Dock/taskbar badges, and OS notifications. Running, failed, and waiting-for-input sessions no longer leave a stale unread count in system badges, each session appears once in the tray menu and is never double-counted as both unread and pending interaction, failed turns stay out of the badge total, worktree setup shows as running, mobile rows distinguish approvals from questions and show failures, and sending or receiving a user message clears that session's unread state idempotently. Watching a session now requires a visible, focused window: finishing the active session in a visible but unfocused window marks it unread and sends a completion notification together, refocusing clears the active session's automatic unread, and completion, approval, and question notifications derive from the same session display status.
