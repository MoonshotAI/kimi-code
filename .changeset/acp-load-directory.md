---
"@moonshot-ai/kimi-code": patch
---

Make `kimi acp` refuse to load or resume a session from a directory other than its own, instead of silently working in the original directory. To open it, pass the `cwd` that `session/list` returns.
