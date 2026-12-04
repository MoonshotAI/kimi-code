---
'@moonshot-ai/kimi-code-sdk': minor
'@moonshot-ai/klient': patch
---

Support `session.cancel({ promptId })` to cancel only the named prompt: its running turn when already started, or the prompt before its turn runs. Cancelling a named prompt leaves `/init` running and rejects with `prompt.not_found` once the prompt is unknown or already settled; calling `session.cancel()` without options behaves as before.
