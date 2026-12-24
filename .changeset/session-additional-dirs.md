---
"@moonshot-ai/kimi-code": patch
---

Keep the `additionalDirectories` an ACP client sends with the session they were sent for. Other sessions in the same project no longer get access to them, and loading or resuming a closed session without them opens it without additional directories.
