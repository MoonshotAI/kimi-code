---
"@moonshot-ai/pi-tui": minor
---

On `TuiDomScreen`, Tab and Shift+Tab move the focus between the elements that can have it, in the order of the document and around at its ends, as in a browser. An open modal `Dialog` keeps it inside, an element whose `tabbable` is false is passed by, and a listener that cancels the key keeps the focus where it is.
