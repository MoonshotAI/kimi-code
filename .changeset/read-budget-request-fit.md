---
'@moonshot-ai/agent-core-v2': patch
---

Session media files can be stored with a read delivery budget marker that becomes part of their file id. When a request sends such an image inline, the media resolver first recompresses it to the current `[image] read_byte_budget` if it is larger, keeps the result in the session for later requests and restarts, and puts a compression caption naming the stored original in front of the image.
