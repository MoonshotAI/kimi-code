---
"@moonshot-ai/agent-core-v2": patch
---

Remember where launcher programs were found on PATH and re-check only that file on later lookups, and start resolved Windows .exe and .com files directly without the per-launch lookup and file-header probe.
