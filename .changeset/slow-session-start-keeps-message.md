---
"kimi-code-app": patch
"@moonshot-ai/kimi-code": patch
---

Fix the first message of a new session not being sent, and an empty session being left behind, when the server takes longer than 30 seconds to create the session.
