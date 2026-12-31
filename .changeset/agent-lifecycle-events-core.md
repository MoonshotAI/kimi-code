---
"@moonshot-ai/agent-core-v2": minor
---

Add in-process agent lifecycle hooks (`registerOpeningHook`, `registerClosingHook`, synchronous) and subscription-only lifecycle events (`onAgentOpened`, `onAgentClosed`, plus `agent.opened` / `agent.closed` on the event bus); `agent.opened` fires once the agent's scope services are initialized and its in-process event exposes the loop instance.
