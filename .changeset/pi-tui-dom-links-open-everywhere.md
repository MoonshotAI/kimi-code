---
"@moonshot-ai/pi-tui": patch
---

`TuiDomScreen` opens the `href` of a clicked `Span` on every terminal, also where it writes no OSC 8 for it: on a terminal that is not detected as supporting hyperlinks, or for a URL longer than 8,192 UTF-16 units. The bytes it writes to the terminal do not change.
