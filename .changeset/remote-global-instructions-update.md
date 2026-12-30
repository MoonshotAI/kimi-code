---
"@moonshot-ai/agent-core-v2": patch
---

Include the new text of a changed user-level `AGENTS.md` in the `agents_md_context` reminder when the agent runs in a remote environment, where the agent cannot read the file itself, and leave unchanged user-level files out of it.
