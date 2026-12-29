---
"@moonshot-ai/pi-tui": patch
---

The DOM renderer moves scrolled rows with a scroll region, rewrites only the cells of a row that changed, and on terminals that answer a status query waits until a frame is read before it sends the next one.
