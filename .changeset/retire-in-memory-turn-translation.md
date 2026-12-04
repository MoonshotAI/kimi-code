---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/klient': patch
'@moonshot-ai/kimi-code-sdk': patch
'@moonshot-ai/kimi-code-product': patch
---

Project legacy SDK and client turn, step, and streaming events from core loop events at the client boundary, retire in-memory turn event translation in the engine, and keep live agent running state accurate when subscribing mid-turn.
