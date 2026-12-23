---
'@moonshot-ai/agent-core-v2': minor
---

Remove the experimental `read_media_merged` flag and read images and videos through `Read` by default in new sessions. `ReadMediaFile` stays registered only for sessions whose settled tools predate the merge.
