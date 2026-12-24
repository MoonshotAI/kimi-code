---
"@moonshot-ai/kimi-code": minor
---

Change `AgentSwarm` launches to start one subagent first and resume the 700 ms cadence after its first streamed model output or a 10 second timeout (or immediately on leader failure), replacing the previous immediate five-subagent launch burst to reuse prefix cache across first requests.
