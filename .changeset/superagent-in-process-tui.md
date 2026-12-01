---
"@moonshot-ai/kimi-code": patch
---

Host the experimental SuperAgent runtime inside the TUI. With `[experimental] superagent = true` (or `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`) the TUI now resolves the SuperAgent service from its own engine scope and starts it for the project the session works in, so `/superagent` and the status region work with no server running; they fall back to the REST host when there is no in-process runtime, and say so when another host holds the store lock. The `/superagent` REST client now bounds every request with a timeout instead of hanging on an unresponsive server, and `kimi superagent start` runs the server headless (no browser, no web build required).
