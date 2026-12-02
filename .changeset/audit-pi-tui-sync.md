---
"@moonshot-ai/kimi-code": patch
---

Update the terminal UI to the pi-tui v1.6.1 line (upstream `b882d08f3`). Prompt history moves a repeated non-consecutive prompt to the most recent position instead of growing the list; searchable pickers page with PageUp/PageDown and name the configured change/cancel keys in the hint; Enter inside a path, argument, or inline-token completion applies the item without submitting the prompt; markdown hides HTML comments, keeps markdown after a currency dollar sign, falls back to raw LaTeX when display math is wider than the content, and stops bare URLs at CJK punctuation including `·`; fullscreen scrolling reuses the previous frame's layout instead of re-rendering the transcript, and Kitty images survive full redraws and are hidden under overlays; regular mode no longer emits OSC 133 markers, and links longer than 8,192 characters render as plain text instead of OSC 8 hyperlinks.
