---
"@moonshot-ai/pi-tui": patch
---

Text, borders, scroll bars and image placeholders in `@moonshot-ai/pi-tui/dom` that set no background keep the background painted under them, as CSS text on a transparent background does, instead of clearing it to the terminal's. A popover still clears the cells under it.
