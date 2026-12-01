---
"@moonshot-ai/kimi-code": minor
---

SuperAgent is now fully usable from the TUI without `kimi web`: `/superagent` gains `ticket <ticket-id>`, `poll <source-id>` and `policy reset`, the panel gains poll-now and reset-to-config, and the first window starts a small background host that keeps the runtime alive while any Kimi Code window is open and shuts down once the last one closes. Feishu events can also arrive over a long connection, so no public webhook is required. Enable it with `[experimental] superagent = true` (or `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`) and restart Kimi Code.
