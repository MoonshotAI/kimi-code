---
'@moonshot-ai/kap-server': minor
---

Add `GET /api/v1/skills` (repeatable `project_id`) to list every global, project, plugin and built-in skill with its scope and enabled state, and `POST /api/v1/skills:set-enabled` to enable or disable a global or project skill by its `SKILL.md` path.
