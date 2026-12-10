---
'@moonshot-ai/agent-core-v2': patch
---

Omit VCS metadata entries (`.git`, `.hg`, `.svn`, `.jj`, `.bzr`, `.sl`) and `node_modules` from the working-directory and additional-directory listings injected into the system prompt, collapse hidden directories in additional-directory listings to match the working directory, and note the omission in the default system prompt's directory-listing heading.
