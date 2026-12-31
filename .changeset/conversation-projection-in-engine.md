---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

The code that turns engine events into KAP conversation turns and items now lives in the engine package. The server package re-exports it from the same paths as before, and the conversation an HTTP or WebSocket client sees is unchanged.
