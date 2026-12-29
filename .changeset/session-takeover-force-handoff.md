---
"@moonshot-ai/agent-core-v2": minor
"kimi-code-app": patch
"@moonshot-ai/kimi-code": patch
---

Make session takeover interrupt the holder's active turn, compaction, pending approvals, and background tasks instead of declining, complete the handoff even when quiescence, flush, or local close steps fail, and fall back to claiming an unresponsive same-host lock after the negotiation timeout. Remove the background-task confirmation step from Desktop, Web, and the terminal UI.
