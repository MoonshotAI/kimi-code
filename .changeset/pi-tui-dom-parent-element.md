---
"@moonshot-ai/pi-tui": minor
---

Elements in `@moonshot-ai/pi-tui/dom` have `parentElement`, which takes the place of `parent`, and `ownerDocument`, as in a browser. Unlike there, the `ownerDocument` of an element that is in no document is the one of the running `TuiDomScreen`, of the last one started if there are several, or null when none runs.
