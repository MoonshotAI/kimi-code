---
"@moonshot-ai/pi-tui": minor
---

On the new fullscreen host, elements outside the top layer of `@moonshot-ai/pi-tui/dom` get pointer events as those in it do, and a listener that cancels one stops what the host would do with it.
