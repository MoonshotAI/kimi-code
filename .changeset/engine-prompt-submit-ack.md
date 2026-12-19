---
"@moonshot-ai/agent-core-v2": minor
---

Return prompt submission receipts synchronously on mailbox admission, settle goal, skill, subagent, and print flows from loop events, and remove per-prompt launch wait primitives. Skill activation and bundled skill prompts accept an optional caller `signal` that withdraws the prompt if it was stopped while the skill catalog was loading. Continue and resume turns that carry no user input no longer create a synthetic prompt record, so they emit no `prompt.submitted` / `prompt.started` / `prompt.completed` and leave the active prompt id empty, and `prompt.steered.activePromptId` is omitted when the steered turn has no prompt.
