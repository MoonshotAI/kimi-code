---
'@moonshot-ai/agent-core-v2': minor
---

Add an experimental `read_media_merged` flag (off by default, applied to new sessions) that reads images and videos directly through `Read`. When enabled and `ReadMediaFile` is allowed by tool policy, new sessions freeze their initial tool baseline with a media-capable `Read` schema and without `ReadMediaFile`, keeping `ReadMediaFile` when `Read` itself is disabled. Existing sessions keep their original tool schemas and execution behavior across flag toggles and restarts to preserve the prompt cache prefix, and emit a one-time reminder to start a new session when the current flag differs from the session's frozen baseline. Models without image or video input omit `ReadMediaFile` from outgoing tools and have historical `Read` and `ReadMediaFile` media results hidden.
