---
"@moonshot-ai/pi-tui": minor
---

Styles in `@moonshot-ai/pi-tui/dom` take `"&:focus-within"`, `"&:hover"`, `"&:focus-visible"` and `"&:active"`, each with the styles that apply while the element is in that state. When it is in several, the later one in this order wins. An element that a press gave the focus is in `"&:focus-visible"` from the next key pressed without Ctrl, Alt or Meta.
