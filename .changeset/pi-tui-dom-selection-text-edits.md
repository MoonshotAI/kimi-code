---
"@moonshot-ai/pi-tui": patch
---

A text selection in `@moonshot-ai/pi-tui/dom` follows edits of its text as in a browser. Text added or removed beside it changes nothing in it, an end in text that is replaced moves to the start of the replacement, and assigning `textContent` ends a selection in that text. Markdown that streams in keeps the text before the first change to it, and a selection in that.
