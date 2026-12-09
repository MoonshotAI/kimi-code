---
"@moonshot-ai/agent-core-v2": patch
---

Image size limits from the `[image]` config section are read from the live config each time they are needed, instead of being copied into process-wide state when an agent starts; image compression called without an explicit longest edge uses the built-in 2000 px default.
