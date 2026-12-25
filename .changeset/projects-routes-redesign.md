---
"@moonshot-ai/kap-server": minor
---

Project routes for the redesigned Projects: archive and list by archive state, sub-session counts, roles by id with the list of changes, folders with listing, search and relocation, uploads kept byte for byte, usage, taking back folder access, continuing and retrying sub-sessions, and sending a queued prompt or project message into the running turn. Unknown projects, sub-sessions and roles now answer with their own error codes, and file content carries an ETag and never leaves the folder it belongs to. The JSON file kinds "uploaded" and "workspace" are gone, and saving a role returns the role together with what changed.
