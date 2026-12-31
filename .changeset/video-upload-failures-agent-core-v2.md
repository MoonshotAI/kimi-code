---
"@moonshot-ai/agent-core-v2": patch
---

Issue a `media-upload-refused` or `media-upload-failed` warning when a video upload fails, replace the video with a text that says so instead of an empty `<video>` tag, and remember a refused file (HTTP 400, HTTP 413 or an error status) so that the same session does not upload it again.
