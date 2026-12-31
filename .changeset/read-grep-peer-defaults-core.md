---
"@moonshot-ai/agent-core-v2": patch
---

Default forward text reads in `Read` to 2,000 lines and 50,000 characters while keeping the 100,000-character ceiling for explicit ranges and higher configured defaults, preserve explicit `max_chars` in range-too-large follow-up suggestions, and update `Read` and `Grep` tool descriptions for targeted line-range slicing on known large files.
