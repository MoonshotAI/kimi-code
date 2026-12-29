---
"@moonshot-ai/pi-tui": minor
---

Components in `@moonshot-ai/pi-tui/dom` can send events of their own: elements have a public `dispatchEvent()`, `TuiCustomEvent` carries a `detail` and does not bubble, and a map declared under `eventMap` types the events for `addEventListener()` and `dispatchEvent()`.
