---
"@moonshot-ai/agent-core-v2": patch
---

Honor `keep_alive_on_exit = true` for detached `Bash` commands on the local machine when the session closes or the host exits. A kept command is recorded as `lost` with its process ID, or on Windows with how to find and stop it. `IAgentTaskService.stop` also accepts a `SessionClosedError`.
