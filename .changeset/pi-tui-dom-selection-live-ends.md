---
"@moonshot-ai/pi-tui": patch
---

When an element holding an end of a text selection in `@moonshot-ai/pi-tui/dom` leaves the document, that end moves to where the element was, as in a browser, instead of the selection ending. Ends in an element that is put back synchronously, with no `await` in between, stay where they were, so updates that move an element by taking it out and putting it back keep the selection.
