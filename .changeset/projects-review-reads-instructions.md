---
"@moonshot-ai/agent-core-v2": minor
---

Auto review in a project's sub-sessions reads the project's Instructions, as they are at that moment, and counts them as the user's own words: "Merge your own PRs" is enough for the PRs of the project's sub-sessions. What the user writes in the main chat or in the sub-session goes first. Instructions that were changed outside the app, or that are too long to send whole, can only forbid something, not allow it. The Instructions of an existing project are taken over when the project is first opened.
