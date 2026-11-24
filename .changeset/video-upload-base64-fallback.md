---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/core": patch
---

Fall back to inline base64 video when upload is unsupported or fails and the model and protocol accept inline video, while keeping inline caches bounded and isolating fallbacks by protocol.
