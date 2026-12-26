---
"@moonshot-ai/pi-tui": patch
---

`TuiDomScreen` focuses what has `autoFocus` in a focused component that the last frame hid, once a frame shows the component. Before, the component never got that focus, and the keys typed into it went to its `handleInput` instead.
