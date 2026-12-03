---
"@moonshot-ai/kimi-code": patch
---

Keep compaction recovery intact across repeated compactions: strip the previous summary's prompt scaffold before summarizing, preserve full tool results unless the request is close to the context window or the summary output would not fit, carry active skills forward from the previous summary and re-list recently read or edited files in the applied context, and re-queue dynamically loaded tools after compaction so selected tools are not lost.
