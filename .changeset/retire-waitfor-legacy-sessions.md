---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kimi-code": minor
"kimi-code-app": minor
---

Retire `WaitFor` for new sessions and remove the `wait_for` experimental flag and Desktop Lab toggle; `TaskOutput` now handles both waiting and reading output. Retired built-in tools (`deprecated: true` contributions) stay registered with the executor without entering the new-session tool registry: restored sessions whose initial tool set included `WaitFor` keep it visible and executable unless denied by tool policy, emitting `deprecated_tool_called` on each execution, and TUI, Desktop, and Web continue to render historical `WaitFor` results.
