---
'@moonshot-ai/kap-server': minor
---

Add `GET /api/v1/skills` to list skills with their `source` (custom, plugin, builtin), `scope` (global, project) and enabled state, filterable by repeatable `source` and `scope` and by `project_id`, and `POST /api/v1/skills:set-enabled` to enable or disable a custom skill by its `SKILL.md` path.
