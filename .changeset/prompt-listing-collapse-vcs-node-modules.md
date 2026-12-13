---
'@moonshot-ai/agent-core-v2': patch
---

Keep VCS metadata directories (`.git`, `.hg`, `.svn`, `.jj`, `.bzr`, `.sl`) and `node_modules` collapsed to single lines without expanding their children, and omit `.DS_Store` files from the working-directory and additional-directory listings injected into the system prompt.
