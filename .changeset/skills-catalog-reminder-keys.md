---
"@moonshot-ai/agent-core-v2": patch
---

Track skill catalog reminder diffs by full qualified skill name and workspace scope instead of truncating at the first colon, so mid-session changes to multi-skill plugins and same-name skills across multiple project directories are accurately disclosed to the model.
