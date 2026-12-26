---
"@moonshot-ai/agent-core-v2": minor
---

Give projects an icon, a color, their own coordinator model, notification and worktree settings, and an archived state, and refuse project data saved by a newer version. New projects start with four roles; roles have a fixed id, so they can be renamed, and the coordinator changes them with the RoleWrite and RoleDelete tools instead of editing files. Folders can be added by reference, missing files can be located again, and uploaded files keep their bytes. A folder that the user takes back is closed to the agents of the project. Shorten the welcome message. Tell each sub-session only about its own folder, and tell the coordinator where sub-sessions work and which ones did not finish.
