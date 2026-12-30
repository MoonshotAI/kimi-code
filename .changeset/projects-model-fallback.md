---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
---

A project whose coordinator model, default sub-session model or role model no longer exists still opens and creates sub-sessions: the app's default model is used, the stored setting stays, and the response names the replacement once. Files uploaded to a project are limited to 100 MB; larger ones are refused with a clear error, and files and folders added by path stay unlimited.
