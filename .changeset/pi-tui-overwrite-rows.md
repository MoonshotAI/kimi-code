---
"@moonshot-ai/pi-tui": patch
---

Write changed rows over the old ones in every renderer instead of erasing them first, except for rows with an image on the main screen, and for full rows with an emoji variation selector, which some terminals draw one column short.
