---
"@moonshot-ai/pi-tui": patch
---

`scrollIntoView()` in `@moonshot-ai/pi-tui/dom` puts the top of the element at the top of the view by default, as in a browser. `{ block: "nearest" }` scrolls only as far as it takes, as the default did before.
