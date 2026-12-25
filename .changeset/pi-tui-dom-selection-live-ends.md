---
"@moonshot-ai/pi-tui": patch
---

When an element holding an end of a text selection in `@moonshot-ai/pi-tui/dom` leaves the document, that end moves to where the element was, as in a browser, instead of the selection ending. Ends in an element that is put back synchronously, with no `await` in between, stay where they were, so updates that move an element by taking it out and putting it back keep the selection. A release on the cell of the press or of the last drag leaves the selection as it is, also as in a browser, instead of extending it to what an update moved under the pointer. A turn of the wheel while the button is held extends the selection to the text it scrolls under the pointer, rather than leaving that to the release. A report of the pointer moving with no button held ends a text selection's press whose release the terminal lost. The selection stays as it is and is copied when copy on select is on, nothing is clicked, and the wheel no longer extends it.
