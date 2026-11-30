---
"@moonshot-ai/kimi-code": minor
---

Add an experimental option that lets `Read` read image and video files in place of `ReadMediaFile`, without its `region` and `full_resolution` image cropping. Enable it with `KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED=1`, `[experimental] read_media_merged = true` in `config.toml`, or `/experiments`.
