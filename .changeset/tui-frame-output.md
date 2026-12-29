---
"@moonshot-ai/kimi-code": patch
---

Fix rows flashing blank while the screen updates in terminals that show output as it arrives, such as Apple Terminal. Scrolling now sends the lines that come into view instead of the whole screen, an edit sends the cells that changed, and a frame that changes nothing sends nothing.
