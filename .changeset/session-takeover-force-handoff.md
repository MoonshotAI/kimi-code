---
"@moonshot-ai/agent-core-v2": minor
"kimi-code-app": patch
"@moonshot-ai/kimi-code": patch
---

Make session takeover interrupt the holder's active turn, compaction, pending approvals, and background tasks instead of declining, complete the handoff even when quiescence, flush, or local close steps fail, and fall back to claiming an unresponsive same-host lock after the negotiation timeout. Remove the second background-task confirmation dialog from Desktop, Web, and the terminal UI, and instead show the holder's current activity and running background tasks inline in the single takeover confirmation via a read-only `inspect` takeover mode. Desktop and Web now also refresh session access every time a session is opened: an occupied or taken-over session hides the message composer and shows a read-only banner with the holder's activity and a takeover button that takes the session over directly without a confirmation dialog.
