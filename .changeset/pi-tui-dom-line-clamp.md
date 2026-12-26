---
"@moonshot-ai/pi-tui": minor
---

Text blocks in `@moonshot-ai/pi-tui/dom` take `lineClamp`, which shows at most that many rows and ends the last one with `…` when more text follows, as CSS `line-clamp` does. The `…` of `lineClamp` and the one of `textOverflow: "ellipsis"` follow one rule. As in Chrome, the `…` belongs to the text its row shows last, so it takes that text's style, pointer shape and clicks, and spans in the rows a clamp hides get no pointer events. The `…` stands for the text it hides: a selection that reaches it copies the rest of its row, or all the text a clamp hides, and a search finds no match under it.
