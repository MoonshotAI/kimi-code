---
"@moonshot-ai/pi-tui": patch
"@moonshot-ai/kimi-code": patch
---

Keep delayed terminal report fragments (cell-size replies, Kitty key releases, and SGR mouse reports) buffered past the sequence timeout so their trailing bytes are not inserted into the editor or treated as keyboard activity, and forward reassembled non-negotiation input in `ProcessTerminal` as a single sequence.
