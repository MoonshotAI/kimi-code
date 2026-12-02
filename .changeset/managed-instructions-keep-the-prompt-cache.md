---
"@moonshot-ai/agent-core-v2": patch
---

Record the organization-managed instructions in the session when an agent is first bound and keep them in its system prompt for the rest of the session, so changing or withdrawing them no longer changes the system prompt or breaks the prompt cache. A change made during a session or while it is closed now reaches the model as a reminder at the end of the conversation, sent again whenever the conversation no longer carries the current instructions.
