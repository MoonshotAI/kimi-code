---
"@moonshot-ai/agent-core-v2": patch
---

Remove the mention of interactive commands from the first line of the Bash tool description, which the same description forbids; tell subagents that their final message goes to the main agent and that a denied tool call is reported there, in place of the terminal rendering note and the advice to ask the user; and move the rules for continuing from a compaction summary out of the built-in system prompt into the text that opens the summary.
