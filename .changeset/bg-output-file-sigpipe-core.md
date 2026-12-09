---
"@moonshot-ai/core": patch
---

Serve file-backed tool output previews and reads directly from disk while serializing queued writes, and tail disk appends so live listeners receive contiguous byte-offset chunks when a child process writes to the output file directly.
