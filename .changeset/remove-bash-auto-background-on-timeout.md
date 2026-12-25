---
"@moonshot-ai/kimi-code": patch
---

Remove the `bash_auto_background_on_timeout` configuration option. Foreground `Bash` commands that hit their timeout are now always moved to the background instead of being killed.
