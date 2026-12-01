---
"@moonshot-ai/kimi-code": patch
---

The web interface served by `kimi web` now shows a readable label for a cancelled browser action instead of a raw translation key, and keeps the "copied" confirmation for its full duration when you copy a path, a diff or a mention tooltip twice in quick succession. In that same interface, stopping or backgrounding a task no longer leaves the action pending when the connection is already closing, a cancelled file or image download counts as a cancellation instead of a network error, a failed upload reports the deadline it was given, closing the login dialog while the sign-in request is still starting cancels the sign-in, and the upgrade link opens even when the region lookup fails.
