---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/klient': patch
---

Remove the `/api/v1/debug/*` service RPC, snapshot routes, XState inspection WebSocket, and `debugEndpoints` server option from kap-server, drop the unused XState inspection collector from agent-core-v2, and provide shared engine scope resolution and an explicit service route allowlist for the in-process/IPC client transports.
