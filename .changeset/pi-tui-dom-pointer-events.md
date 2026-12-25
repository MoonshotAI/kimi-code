---
"@moonshot-ai/pi-tui": minor
---

Boxes, text blocks and spans in `@moonshot-ai/pi-tui/dom` take `style.pointerEvents`, of the new type `PointerEvents`, as CSS `pointer-events` does. One set to `"none"` lets the pointer through: the hover, the press, the click, the wheel and the pointer shape go to what is under it, and click to copy skips such a span. The value is inherited, and a child set to `"auto"` takes the pointer again. Popovers and dialogs still take the pointer inside their bounds. A press on an element set to `userSelect: "none"`, by its own value or one around it, now starts no selection, as in CSS, where it used to start one at the nearest text. The list markers, rules, code fences and code margins that Markdown draws set both, so a press on them still starts a selection in the text under them.
