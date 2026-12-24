---
"@moonshot-ai/pi-tui": minor
---

`TuiDomScreen` leaves notices and panels to the page, as a browser does: it no longer flashes how a copy went, and draws no flash messages or overlays of components. `flash()` throws, `showOverlay()` throws for anything but the screen's own search box, and a page shows its notices and panels as `Popover` or `Dialog` elements.
