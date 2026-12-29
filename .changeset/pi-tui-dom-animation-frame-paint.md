---
"@moonshot-ai/pi-tui": patch
---

`TuiDomScreen` runs the animation frame callbacks that are due, lays out what they changed and writes the frame in one task, where it used to write it in a later one. While the terminal has not read the last frame, the callbacks wait too.
