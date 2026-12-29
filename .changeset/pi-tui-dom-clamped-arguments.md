---
"@moonshot-ai/pi-tui": patch
---

`withAlpha()`, `colorMix()` and `createValueRange()` in `@moonshot-ai/pi-tui/dom` bring a number outside their range into it, instead of throwing.
