---
"@moonshot-ai/kimi-code": patch
---

Stopping or backgrounding a task from the web UI no longer leaves the action pending when the connection is already closing. Cancelling a file or image download is treated as a cancellation instead of a network error, and a failed upload reports the deadline it was given. Closing the login dialog while the sign-in request is still starting now cancels the sign-in instead of opening the verification page and finishing the login after the user cancelled, and the upgrade link opens even when the region lookup fails.
