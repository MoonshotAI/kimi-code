---
"@moonshot-ai/pi-tui": minor
---

`TuiAltScreen` and `TuiDomScreen` take a `labels` option, so an app can show their own text in another language. It is a function that returns the placeholder, the no-match result and the button names of the search box, and the notices that `TuiAltScreen` flashes after a copy. The screens call it each time the search box opens or a notice shows, and keep the English text of the labels it leaves out.
