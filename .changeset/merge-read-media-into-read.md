---
"@moonshot-ai/agent-core-v2": minor
---

Add the experimental `read_media_merged` flag, off by default. When it is on, `Read` reads image and video files, `ReadMediaFile` with its `region` and `full_resolution` cropping is not registered, a reminder announces model media-capability switches, and resuming a session that declared `ReadMediaFile` refreshes the `Read` schema, drops the retired declaration, and injects a one-time migration reminder. With the flag off, the tools, the `Read` description, and telemetry are unchanged.
