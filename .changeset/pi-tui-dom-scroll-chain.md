---
"@moonshot-ai/pi-tui": minor
---

The mouse wheel over a popover in `@moonshot-ai/pi-tui/dom` now scrolls the page when nothing in the popover can scroll that way, as browsers chain scrolling. A scroll view whose overscroll behavior is `contain` keeps the wheel inside, as in CSS.
