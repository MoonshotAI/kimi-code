---
"@moonshot-ai/pi-tui": minor
---

Elements in `@moonshot-ai/pi-tui/dom` are positioned as CSS `position: relative` elements: `top`, `right`, `bottom` and `left` move them, and `position: "absolute"` places them from the parent's padding box, over earlier siblings and, in a plain `Box`, outside it too. Scroll views take `scrollbarWidth: "thin"`, which draws the thumb on the right border, and report `scrollHeight` and `clientHeight`.
