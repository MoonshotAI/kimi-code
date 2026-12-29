---
"@moonshot-ai/kimi-code": patch
---

Fix the thinking level that `kimi acp` shows after a model switch, which could be one the new model does not support. An unknown model, or a working directory that does not exist, is now reported as an invalid value instead of an internal error.
