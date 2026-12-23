---
"@moonshot-ai/agent-core-v2": patch
---

Add cloud built-in instructions for the main agent from the `model_system_prompt` client config. On hosts reporting `kimi_code_cli` or `kimi_code_desktop`, with the official Kimi Code OAuth provider, a default identity name, and `cloud_instructions` not `false`, the first rule matching host platform, model name (exact or trailing `*`), and host semver range (`min_version` inclusive, `max_version` exclusive) replaces the built-in instructions at bind time; `${base_prompt}` in `SYSTEM.md` and agent files expands to them. The text is used verbatim, journaled with `profile.bind`, and kept across model switches; subagents, custom identity names, and third-party providers stay local.

Split `system.md` into built-in instructions and `runtime-context.md`. Rename the host option `replyStyleGuide` to `replyRendering` and render it in the runtime context (`${reply_style_guide}` stays as an alias for one release). Move the shared writing rules into the built-in instructions and drop the desktop-only prose-first, bullet-style, and table hints. Move the NotifyUser and plan mode guidance into the NotifyUser and ExitPlanMode tool descriptions; `${notify_user_guidance}` and `${todo_list_guidance}` now render empty. A session restored without its NotifyUser state file is treated as having NotifyUser off unless its first bind carries the previous guidance.

Fetch `business_system_prompt` and `model_system_prompt` through the shared app-scope `KimiCodeClientConfigService` (startup fetch awaited by the first session, in-memory value refreshed in the background, cleared on logout or re-login, 5s timeout), and add the `client_config_refresh` and `model_system_prompt_applied` telemetry events.
