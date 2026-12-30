---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Project 1.x tool error results recorded after an active turn cancellation as aborted in wire order during cold replay, and normalize live turn failure errors to the same structured payloads written to the journal so HTTP status, error codes, request IDs, and default gateway messages match restored sessions.
