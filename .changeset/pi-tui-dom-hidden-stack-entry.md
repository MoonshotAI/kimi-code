---
"@moonshot-ai/pi-tui": patch
---

On `TuiDomScreen`, the element of a stack entry that its `visible` predicate leaves out stays in the document, hidden, and gets a `pointerleave` like any hidden element. Before, it left the document and came back with the look it had, such as a hover highlight. A focused element in it loses the focus with `blur` and `focusout`, as a hidden element does, and does not get it back when the entry shows.
