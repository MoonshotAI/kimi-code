---
"@moonshot-ai/agent-core-v2": minor
---

Add the experimental `read_media_merged` flag, off by default and applied when a session freezes its initial tools. In sessions that start with it on, `Read` reads image and video files, `ReadMediaFile` with its `region` and `full_resolution` cropping is not registered, and a reminder announces model media-capability switches. Existing sessions keep the tool set they started with, and with the flag off, tools, the `Read` description, and telemetry are unchanged.
