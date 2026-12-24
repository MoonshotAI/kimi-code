---
"@moonshot-ai/kimi-code": patch
---

Add an opt-in cache warmup launch ramp for `AgentSwarm`. Set `KIMI_CODE_SWARM_WARMUP_INITIAL_DELAY_MS` to a positive number of milliseconds to start 1 subagent first and resume the 700 ms launch cadence after that delay.
