---
"@moonshot-ai/agent-core-v2": minor
---

Add synchronous in-process agent lifecycle hooks (`registerOpeningHook`, `registerClosingHook`) and publish the subscription-only lifecycle events `agent.opened` / `agent.closed` on the session event bus (consumed the same way in-process and via `klient`; `agent.opened` fires after agent scope initialization with optional delegation attribution, so subscribers can resolve the live agent context and its loop from the event's source). Also export `ISessionEventBus` from the package entry point.

Retire the domain events `subagent.spawned`, `subagent.started`, `subagent.completed`, `subagent.failed`, `subagent.cancelled` and `subagent.suspended`: agent instances are tracked with `agent.opened` / `agent.closed`, runs settle through tool-call updates (`tool.updated` fields, including swarm suspension state) and results, and background/swarm member tasks continue to report through the task events. Subagent telemetry is unchanged, and historical wire records of the retired types remain readable.
