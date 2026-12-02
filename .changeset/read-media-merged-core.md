---
'@moonshot-ai/agent-core-v2': minor
---

Add an experimental `read_media_merged` flag (off by default) that reads images and videos directly through `Read` while hiding `ReadMediaFile` from outgoing tool definitions, keeping `ReadMediaFile` executable for existing sessions, emitting a one-time reminder on mid-session flag flips, and hiding `Read` media results when the model lacks media input capabilities.
