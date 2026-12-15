---
'@moonshot-ai/kap-server': patch
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/klient': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Centralize KAP REST and WebSocket DTO zod schemas into the pure `@moonshot-ai/kap-server/contract` entry point with no Fastify, Node, or engine runtime imports, and derive app-core wire types plus klient and SDK contract parity from that single source without changing the public API contract.
