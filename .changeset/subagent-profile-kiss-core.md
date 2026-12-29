---
"@moonshot-ai/agent-core-v2": patch
---

Resolve delegatable subagents directly from the live agent profile catalog without rewriting `profile.bind` records on catalog changes, consolidate subagent resume and profile priority folding, and enforce read-only tool guards on subagents while the main agent is in plan mode.
