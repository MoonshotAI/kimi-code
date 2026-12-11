---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/klient': patch
---

Share app, workspace, session, and agent scope resolution and an explicit service route allowlist across the debug RPC transport and in-process/IPC client transports, replacing reflective exposure of all registered engine services on debug endpoints.
