---
"@moonshot-ai/pi-tui": minor
---

Add `setCallbackErrorHandler()`, which sets what gets the errors that callbacks throw: event listeners, `connectedCallback()` and `disconnectedCallback()`, animation frame callbacks and those of a `ResizeObserver`. The other callbacks and the frame go on. Without a handler, each error is an uncaught exception of the process.
