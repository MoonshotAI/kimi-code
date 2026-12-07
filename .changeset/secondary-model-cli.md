---
"@moonshot-ai/kimi-code": minor
---

Support multiple subagent model candidates in `[secondary_model]`, with `follow_main`, whole-provider `providers`, per-model `description` and `effort`, and a selection `rule`. Run `/secondary-model <alias>` to pin a single model or `/secondary-model follow` to follow the main model; when multiple candidates are configured, the agent must name one explicitly instead of falling back to `default_model`. Per-model `effort` replaces `default_effort` (now ignored with a warning) and no longer inherits `[thinking].enabled` or `[thinking].effort`, and provider removal, refresh, or logout prunes removed providers and models from `[secondary_model]`. Selecting only providers that currently have no models without `follow_main` reports a configuration error instead of silently falling back to the main model.
