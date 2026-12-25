---
"@moonshot-ai/pi-tui": patch
---

Selection and search highlights in `@moonshot-ai/pi-tui/dom` no longer paint over an element that covers the highlighted text, such as an absolutely positioned button. The covered text is still copied.
