---
"@moonshot-ai/pi-tui": patch
---

`focus()` and `scrollIntoView()` scroll every `ScrollView` around the element, as in a browser, and a `ScrollView` shrinks the children that set `flexShrink` before it scrolls.
