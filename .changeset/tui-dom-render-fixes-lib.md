---
"@moonshot-ai/pi-tui": patch
---

Write changed rows of text over the old ones in every renderer instead of erasing them first, except for full rows with an emoji variation selector, which some terminals draw one column short. A frame without changes writes nothing, and a terminal that changed size is redrawn in full even when it is back at its previous size.
