---
"@moonshot-ai/kimi-code": minor
---

Add an experimental option that lets `Read` read image and video files in place of `ReadMediaFile`, without its `region` and `full_resolution` image cropping. Enable it in `/lab`, with `[experimental.cli] read_media_merged = true` in `config.toml`, or with `KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED=1`; it applies to new sessions.
