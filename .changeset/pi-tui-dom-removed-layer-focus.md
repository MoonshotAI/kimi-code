---
"@moonshot-ai/pi-tui": patch
---

Taking an open `Dialog` or `Popover` of `@moonshot-ai/pi-tui/dom` out of its document leaves nothing focused, as in a browser, instead of giving the focus back to what had it before. Closing one still gives it back.
