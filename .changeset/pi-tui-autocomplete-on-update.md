---
'@moonshot-ai/pi-tui': patch
---

Add an optional `onUpdate` callback to `AutocompleteProvider.getSuggestions` so streaming providers can publish intermediate suggestion lists while keeping manually navigated selections anchored.
