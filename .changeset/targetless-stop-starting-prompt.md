---
'@moonshot-ai/agent-core-v2': patch
---

Route a cancel without a target to the prompt waiting for its turn when no turn is running yet: retract a prompt whose turn is still starting, cancel the first prompt waiting in the loop inbox, and cancel the earliest client prompt still being admitted once it receives its prompt id. Cancelling an active turn still leaves queued prompts untouched, and cancelling while idle still does nothing.
