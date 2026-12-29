---
"@moonshot-ai/pi-tui": patch
---

A style in `@moonshot-ai/pi-tui/dom` that is set to `NaN`, or a color style set to something that is no color, keeps the value it has, as in a browser. Before, an invalid color ended the process in the next paint, and `NaN` made the content after the element disappear.
