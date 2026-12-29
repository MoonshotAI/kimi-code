---
"@moonshot-ai/pi-tui": patch
---

`replaceChildren()` of a `Box` in `@moonshot-ai/pi-tui/dom` takes the old children out before it puts in the new ones, as in a browser, also those that are among both. One that has the focus loses it, and an open `Dialog` or `Popover` closes.
