---
"@moonshot-ai/pi-tui": patch
---

Write changed rows over the old ones in every renderer instead of erasing them first, except for full rows with an emoji variation selector, which some terminals draw one column short.
