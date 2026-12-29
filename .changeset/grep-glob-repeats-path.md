---
"@moonshot-ai/agent-core-v2": patch
---

Match a `Grep` `glob` that contains a slash against both the search path and the workspace folder around it, so a pattern that repeats the search path, such as `src/**/*.ts` in `src`, still finds the files.
