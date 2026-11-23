---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Store inline MCP audio and video tool results as session media attachments and resolve them per model capability at request time, preserving unlisted audio/video MIME metadata and isolating fallbacks by protocol. Add opt-in audio prompt content parts gated by the `audio_content` server capability.
