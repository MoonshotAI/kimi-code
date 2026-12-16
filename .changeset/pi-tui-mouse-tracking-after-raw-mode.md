---
"@moonshot-ai/pi-tui": patch
---

Write fullscreen mouse-tracking modes after the terminal starts, and re-assert them after startup on Windows so Windows ConPTY forwards mouse reports instead of dropping them during startup.
