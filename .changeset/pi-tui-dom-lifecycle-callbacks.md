---
"@moonshot-ai/pi-tui": minor
---

Elements in `@moonshot-ai/pi-tui/dom` have `connectedCallback()` and `disconnectedCallback()` for a component to override. As in a browser, they are called when the element enters or leaves a document, parents first, once the method that changed the tree is done, and one that moves within a document gets both.
