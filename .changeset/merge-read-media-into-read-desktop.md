---
"kimi-code-app": minor
---

Add an experimental option that lets `Read` read image and video files in place of `ReadMediaFile`, without its `region` and `full_resolution` image cropping. Enable it in Settings > Lab or with `[experimental.desktop] read_media_merged = true` in `config.toml`; it applies to new sessions.
