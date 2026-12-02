---
"@moonshot-ai/pi-tui": minor
---

Replace the positional padding and background `Box` constructor with an options-based bordered container (`border`, `borderStyle`, `borderColor`, `title`, `padding`) that participates in fullscreen viewport layout, notifies callers through `ScrollView`'s new `onScroll` callback whenever the scroll position changes, stops a contained wheel scroll from leaking to the primary viewport, and tolerates single-column horizontal drift on clicks.
