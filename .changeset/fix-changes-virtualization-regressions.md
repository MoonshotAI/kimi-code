---
"kimi-code-app": patch
---

Fix post-merge regressions in virtualized diff and code panels: preserve slices across WAAPI card expand/collapse transitions, eliminate mutual recursion in pre-paint viewport measurement, avoid injecting unselected mounted rows or copying entire diffs from non-diff notices, handle container-level Cmd/Ctrl+A copy in virtualized previews, keep Click-Scroll-Shift+Click anchors pinned, reset split-diff horizontal scrollbars on resize, fix Inspector HTTP JSON scroller selection, and react to font preference changes when wrapping.
