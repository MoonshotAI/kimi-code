---
"@moonshot-ai/pi-tui": patch
---

Add an opt-in option to write fullscreen mouse-tracking modes after the terminal enters raw mode and re-assert them after startup on Windows so Windows ConPTY forwards mouse reports instead of dropping them during startup.
