---
"@moonshot-ai/pi-tui": minor
---

Add global `requestAnimationFrame()` and `cancelAnimationFrame()`. They and every screen of the process share the animation frames, their rate and the handles, so a callback stays requested when another screen takes over, and waits while no screen runs.
