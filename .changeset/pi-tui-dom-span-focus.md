---
"@moonshot-ai/pi-tui": patch
---

A `Span` in `@moonshot-ai/pi-tui/dom` that has the focus loses it when it is removed, replaced or moved, or when the text around it is set again, as in a browser. Before, it kept the focus and got the keys.
