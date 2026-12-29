---
"@moonshot-ai/pi-tui": minor
---

`Input` and `TextArea` in `@moonshot-ai/pi-tui/dom` send `change` when the user is done with an edit: right before `blur` as the field loses the focus, and in an `Input` also on Enter. As in a browser, it bubbles, and text that only code changed sends none.
