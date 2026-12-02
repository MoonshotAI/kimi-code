---
"@moonshot-ai/kimi-code": patch
---

Bring two TUI-only capabilities to the desktop and web clients. `/goal next <objective>` now queues the objective in the session's `upcoming-goals.json` — the same file the TUI uses, so both clients share one queue — and `/goal next manage` opens a manager to reorder, edit or remove queued goals; when a goal completes, the next queued one starts automatically. Switching the interface language now also switches the language the engine translates its own tool output and error copy with, instead of leaving those in the launch language.
