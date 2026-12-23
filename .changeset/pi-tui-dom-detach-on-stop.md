---
"@moonshot-ai/pi-tui": patch
---

While the new fullscreen host is stopped, the element trees it shows leave its document, so they no longer count as connected after another host takes over.
