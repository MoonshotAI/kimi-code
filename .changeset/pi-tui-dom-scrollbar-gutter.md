---
"@moonshot-ai/pi-tui": minor
---

Scroll bars in `@moonshot-ai/pi-tui/dom` take one column, or one row across, and only while the content does not fit, as a browser's classic scroll bars do. `scrollbarGutter: "stable"` keeps the column of a `ScrollView` at all times. It takes the place of `scrollbarWidth`: there are no thin bars, and `overflowY: "hidden"` shows none.
