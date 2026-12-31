---
"@moonshot-ai/kap-server": patch
"kimi-code-app": patch
---

Pass `ClearAllForwardings=yes` on multiplexed SSH connections so the shared ControlMaster no longer binds port forwards from `~/.ssh/config`.
