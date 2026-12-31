---
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Route first-party ACP, klient, and CLI print hosts directly onto canonical `AgentLoopEvent` frames (including `LoopTurn` facts) through the internal `./v2-host` entry, removing duplicate v1 turn projection and preserving error `name` / `message` / `cause` across klient transports.
