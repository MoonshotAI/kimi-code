---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
"@moonshot-ai/core": minor
---

The coordinator of a project sorts out work and hands it to sub-sessions: it has no shell, web, helper agents, background tasks or MCP tools, and gives plans, research and reviews to a sub-session. A project can list several models for its coordinator (`coordinator_models`) and for sub-sessions whose role lists none (`default_thread_models`); the single fields stay as the first entry. Sub-sessions and the coordinator go on with the next model in the same turn, return to the first one between turns once it can be used again, and wait without failing while no model of theirs can be reached. A change of the coordinator's models also holds when its chat was closed at that time. Project summaries show `model_switches` and `wait_reason` of the coordinator, and `POST /projects/{project_id}/retry` lets a waiting coordinator try again. The agent loop can let a running turn use a new requester from its next step on.
