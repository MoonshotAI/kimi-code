---
"@moonshot-ai/pi-tui": patch
---

Setting `textContent` in `@moonshot-ai/pi-tui/dom` to null or undefined empties the text, instead of throwing in the next paint.
