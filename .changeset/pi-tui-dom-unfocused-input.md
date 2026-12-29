---
"@moonshot-ai/pi-tui": patch
---

While no element has the focus, `TuiDomScreen` sends pastes to `document.root` first, as it does key presses, and each key when several arrive at once. When a listener moves the focus to a text field, that key or paste goes into the field, as in a browser.
