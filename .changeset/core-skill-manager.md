---
'@moonshot-ai/agent-core-v2': minor
---

Add an App-scope skill manager that lists skills with a `source` (custom, plugin, builtin) and a `scope` (global, project), filterable by both and by project, without collapsing same-named skills and with each one's enabled state, and that enables or disables a custom skill by writing a path rule to `[[skills.config]]` in the user config, replacing any earlier rule for the same path.
