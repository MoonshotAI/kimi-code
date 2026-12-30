---
"@moonshot-ai/pi-tui": patch
---

Laying out a row in `@moonshot-ai/pi-tui/dom` no longer makes V8 widen layout fields to doubles and throw away the layout and paint code it compiled, which cost CPU on the frames that followed.
