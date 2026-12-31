---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/klient": patch
"@moonshot-ai/acp-server": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Publish Core loop events directly on the event bus as flat `{ ...event, agentId, time }` objects, removing the `AgentLoopEvent` wrapper across the engine, KAP, SDK, klient, ACP, and CLI. `IEventBus` supports strongly typed `subscribe(type, handler)` for all 35 Core `LoopEmitted` types alongside class-based domain events, and `@moonshot-ai/klient` registers those 35 flat Core event streams directly in place of the `agent.loop.event` envelope. The SDK's v1 turn and prompt edge projectors subscribe per Core event type so engine settlement microtasks run before client-facing terminal events.
