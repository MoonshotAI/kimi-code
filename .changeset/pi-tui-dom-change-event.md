---
"@moonshot-ai/pi-tui": minor
---

`Input` and `TextArea` in `@moonshot-ai/pi-tui/dom` send `change` when the user is done with an edit: as the field loses the focus, and in an `Input` also on Enter. It bubbles, as in a browser.
