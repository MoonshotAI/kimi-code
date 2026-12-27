---
"@moonshot-ai/kimi-code": patch
---

With the Beta `New fullscreen renderer` on (`/lab`), a drag that starts on a label or a button no longer selects the text around it, as on a web page. This covers, for example, the `← current` mark in `/sessions`, the field names of the `New worktree` form, of a custom registry import and of `/feedback`, and the `[ Apply changes and reload ]` button of `/lab`. A drag that starts on a marker in front of text, such as the `●` of a reply, the `❯` of your message or of a choice, or a line number, still selects the text after it without the marker, and one that starts on the `▌` in front of the objective that `/goal` shows, or on the number of a subagent, the `✓` in front of its result or the `─` in front of the description in the Agent Swarm panel, now does too.
