---
"@moonshot-ai/pi-tui": minor
---

Boxes in `@moonshot-ai/pi-tui/dom` can draw and color each border side on its own, with the CSS side properties such as `borderTopStyle` and `borderTopColor`. Setting `borderStyle` or `borderColor` now clears what the sides set, as the CSS shorthands do, and corners take the color of the top or bottom side.
