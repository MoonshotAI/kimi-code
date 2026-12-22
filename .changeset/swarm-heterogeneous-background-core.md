---
"@moonshot-ai/agent-core-v2": minor
---

Replace `AgentSwarm`'s `prompt_template`/`items` fan-out with coordinator-defined `tasks` entries that each carry their own `prompt`, optional `subagent_type`, and optional `model`. Run subagents in background behind an immediate detached launch receipt with aggregated `<agent_swarm_result>` delivery via task completion notifications, and allow model-initiated or repeated calls without swarm mode or single-call response restrictions.
