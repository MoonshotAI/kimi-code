---
"@moonshot-ai/agent-core-v2": patch
---

Restart a cancelled turn after a paused-goal resume only when it was a goal continuation cancelled by pausing, so interrupting a regular turn adopted by resume pauses the goal instead of relaunching it, and tell the agent in the blocked-goal reminder to set the goal active when the user asks to continue it.
