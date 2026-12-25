---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
---

Compact a project thread and give it a skill: `POST /sessions/{id}:compact` and `POST /sessions/{id}/skills/{name}:activate` take an optional `agent_id`, the coordinator can compact an idle thread with ThreadCompact and sees how full each thread is, and what arrives during a compaction waits for its end. A skill that waits in a queue is listed as the command the user gave instead of its instructions.
