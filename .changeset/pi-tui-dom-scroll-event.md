---
"@moonshot-ai/pi-tui": minor
---

Scroll views in `@moonshot-ai/pi-tui/dom` send a `scroll` event when a frame shows them scrolled, whatever moved them, as in a browser. The event does not bubble and comes before the frame is painted, so what its listeners change shows in that frame.
