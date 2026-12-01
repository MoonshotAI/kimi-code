---
"kimi-code-app": minor
---

`/workflow` now starts a workflow instead of only printing a hint — `/workflow list`, `/workflow status <runId>`, `/workflow cancel <runId>` and `/workflow <name> [args...]` send the request to the model. `/undo` opens a searchable list of the messages that can still be undone and puts the one you pick back into the composer, removing every message after it. `/hello-world <task>` starts the staged run instead of showing the run status. The background tasks dialog now shows a task's captured output and, for a subagent, what it has been doing.
