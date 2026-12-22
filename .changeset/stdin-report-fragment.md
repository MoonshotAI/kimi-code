---
"@moonshot-ai/pi-tui": patch
"@moonshot-ai/kimi-code": patch
---

Keep cell size replies, SGR mouse reports, and Kitty key events with colon subparameters buffered past the input sequence timeout once their report header has arrived, so a late final byte such as `t`, `u`, or `M` is no longer typed into the editor or treated as keyboard activity.
