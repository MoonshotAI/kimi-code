---
"@moonshot-ai/kimi-code": patch
---

With the Beta `New fullscreen renderer` on (`/lab`), a text selection keeps the rest of its text when a row holding one of its ends is replaced or removed, extends to the text you scroll under the pointer while you drag, no longer jumps to text that moved under the pointer when you release the mouse button, and, when Copy on select is on, is copied once you move the pointer if the terminal never reported the release (except under tmux, Zellij or GNU Screen).
