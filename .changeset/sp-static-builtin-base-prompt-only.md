---
"@moonshot-ai/agent-core-v2": patch
---

Render built-in system prompts as static text composed from profile and host settings without generic runtime template rendering, and restrict custom `SYSTEM.md` and agent file templates to `${base_prompt}` only. All other `${...}` placeholders in custom templates remain literal text; environment details, `AGENTS.md` content, skills catalog, and plugin instructions are delivered through state reminders instead, while organization instructions stay in the system prompt.
