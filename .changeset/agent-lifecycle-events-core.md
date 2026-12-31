---
"@moonshot-ai/agent-core-v2": minor
---

Add in-process agent lifecycle hooks (`onAgentOpening`, `onAgentClosing`) and lifecycle events (`onAgentOpened`, `onAgentClosed`, and `agent.opening` / `agent.opened` / `agent.closing` / `agent.closed` on the event bus); `agent.opened` fires once the agent's scope services are initialized and exposes the loop instance.
