---
"@moonshot-ai/pi-tui": minor
---

While neither an element nor an overlay shown with `showOverlay` has the focus, `TuiDomScreen` sends a key press to `document.root` first, as a browser sends it to the body, and keeps it from the focused component when a listener cancels it. `TuiDomScreen` no longer jumps between the prompts that OSC 133 marks, so the page handles `tui.altScreen.previousPrompt` and `tui.altScreen.nextPrompt`, and it no longer renders a `DomComponent` as lines to find those prompts.
