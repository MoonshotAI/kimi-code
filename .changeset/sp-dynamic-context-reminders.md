---
"@moonshot-ai/agent-core-v2": patch
---

Move runtime environment and directory listings, `AGENTS.md` content, skills listing, and plugin system prompt sections out of the built-in system prompt into state reminders (`environment_snapshot`, `workspace_dirs`, `agents_md_context`, `skills_catalog`, `plugin_instructions`) while keeping organization instructions in the system prompt, migrate `date_change` to `registerState`, and retire the `agents_md_change`, `skills_change`, and `workspace_dirs_change` change-notifier reminders while keeping legacy wire fields for replay compatibility.
