---
"@moonshot-ai/kimi-code-sdk": patch
---

Harnesses backed by the in-process engine report the engine's `[image]` limits instead of none, the harness image limits field is typed as the two limit getters, and the lite entry exports the image compression caption prefix and no longer exports the standalone image limits class that resolved the limits from environment variables on its own.
