---
"@moonshot-ai/pi-tui": patch
---

`TuiDomScreen` draws a layout root that holds the previous layout root. Before, the elements of the previous root were taken out of the new root, which then drew wrong.
