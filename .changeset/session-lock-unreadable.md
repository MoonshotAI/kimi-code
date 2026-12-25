---
"@moonshot-ai/kimi-code": patch
---

Keep `kimi` running, and keep your session usable, when its lock file cannot be read for a moment, for example because too many files are open. Before, `kimi acp` could exit or report the session as in use by another Kimi Code instance until you restarted it.
