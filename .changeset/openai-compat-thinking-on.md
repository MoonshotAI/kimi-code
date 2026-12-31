---
'@moonshot-ai/core': patch
---

Send reasoning_effort when Thinking is On for OpenAI-compatible models. Boolean Thinking On now resolves to the model's default effort (or `medium`) instead of staying silent, so custom OpenAI-compatible and OpenAI Responses endpoints that only think when `reasoning_effort` is present receive an explicit value.
