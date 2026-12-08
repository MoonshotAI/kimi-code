---
"@moonshot-ai/pi-tui": patch
---

Add an opt-in component capability that keeps the caret at its pre-drag position while a focused text selection moves. Copying a selection then preserves the insertion point, while deletion and typed or pasted replacement still edit the selected range. Components without the capability keep moving the caret to the active endpoint.
