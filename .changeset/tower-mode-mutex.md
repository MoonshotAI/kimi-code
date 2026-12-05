---
'@moonshot-ai/agent-core-v2': patch
---

Fix Tower mode mutual exclusion with Plan and Swarm modes in the terminal UI: turning Plan or Swarm on clears the tower flag, and turning Tower on reflects the engine's plan and swarm status.
