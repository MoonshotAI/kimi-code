---
"@moonshot-ai/agent-core-v2": patch
---

The engine package gains an in-process entry: one call assembles the engine, waits until it is ready to serve, and returns a handle that runs the session, prompt and interaction operations, streams a session's conversation to subscribers in the same messages the server sends, and shuts everything down. Nothing uses it yet, so no behavior changes.
