---
"@moonshot-ai/agent-core-v2": minor
---

Add synchronous in-process agent lifecycle hooks (`registerOpeningHook`, `registerClosingHook`) and publish the subscription-only lifecycle events `agent.opened` / `agent.closed` on the session event bus (consumed the same way in-process and via `klient`; `agent.opened` fires after agent scope initialization, so subscribers can resolve the live agent context and its loop from the event's source). Also export `ISessionEventBus` from the package entry point.
