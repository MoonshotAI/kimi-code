---
"@moonshot-ai/agent-core-v2": patch
---

Defer goal resume until a running foreground shell command completes, restart a cancelled goal turn after a paused resume only when pausing interrupted that goal turn (so interrupting a regular turn adopted by resume pauses the goal instead of relaunching it), and tell the agent in the blocked-goal reminder to set the goal active when the user asks to continue it.
