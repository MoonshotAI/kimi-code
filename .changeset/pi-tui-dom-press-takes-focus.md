---
"@moonshot-ai/pi-tui": patch
---

On `TuiDomScreen`, a press with the main button on something that cannot have the focus takes it from the element that has it, as in a browser. In a dialog, the dialog gets the focus then.
