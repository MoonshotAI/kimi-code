---
"@moonshot-ai/kimi-code": patch
---

Fix six defects in the engine platform layer. A process whose output filled its buffer while nothing was reading it stopped streaming forever; a subagent backend that was aborted (or whose server process died) after its turn had started never settled, so the subagent call hung past its own deadline; a stray non-JSON line from the Codex app-server crashed the whole session; a remote executor whose stdin pipe failed on the first frame (or on a notification) left the connection open until the handshake timeout; a remote process whose child could not be waited on never reported an exit, so the client waited forever; and retiring an environment whose leases never drained now reports the expired drain instead of disposing it silently.
