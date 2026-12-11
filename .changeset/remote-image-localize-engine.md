---
"@moonshot-ai/agent-core-v2": patch
---

Download remote HTTP(S) image URLs into session media storage with redirect, size, timeout, and magic-byte validation before sending requests to a model, and fall back to a text reference carrying the original URL when the download fails or the model cannot accept images.
