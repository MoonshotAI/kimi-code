---
'@moonshot-ai/agent-core-v2': minor
---

Add an App-scope skill manager that lists every global, project, plugin and built-in skill for a set of projects without collapsing same-named skills, reports whether each one is enabled, and enables or disables a global or project skill by writing a path rule to `[[skills.config]]` in the user config, replacing any earlier rule for the same path.
