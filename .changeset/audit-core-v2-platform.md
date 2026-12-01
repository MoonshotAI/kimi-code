---
"@moonshot-ai/kimi-code": patch
---

Fix four defects in the engine platform layer. A process whose output filled its buffer while nothing was reading it stopped streaming forever; a subagent backend that was aborted (or whose server process died) after its turn had started never settled, so the subagent call hung; a stray non-JSON line from the Codex app-server crashed the whole session; and a remote executor whose stdin pipe failed on the first frame left the connection open until the handshake timeout.
