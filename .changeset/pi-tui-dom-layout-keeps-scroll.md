---
"@moonshot-ai/pi-tui": patch
---

A new layout in `@moonshot-ai/pi-tui/dom` no longer scrolls a view to the focused element, or a text field to its caret, as in a browser. `focus()`, `scrollIntoView()` and typing still do.
