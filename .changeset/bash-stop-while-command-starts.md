---
"@moonshot-ai/agent-core-v2": patch
---

Stop a Bash command that was still starting when the turn was cancelled before reporting the cancellation, instead of reporting it as never started and killing it afterwards.
