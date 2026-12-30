---
'@moonshot-ai/core': patch
---

Keep `ToolMessage.content` limited to the raw tool output: `toolOutcomeMessage` now records `attributes.isError` (including soft errors reported through tool fields) and `attributes.stopTurn` alongside `attributes.note`, without appending `note` into `content`. Model-bound projection (`projectMessages` / `renderToolResultForModel`) renders error status, wall time, and `note` once at the request boundary without suffix-matching heuristics, and crash recovery now honors `stopTurn` when deciding whether an interrupted turn is resumable.
