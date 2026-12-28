---
name: update-config
description: Inspect or edit kimi-code's own config — `config.toml` (model, provider, permission, hooks) and `tui.toml` (theme, editor, notifications, auto-update). Use when the user asks what a setting does, wants to change one, or needs to fix a deprecated config key / environment variable warning.
---

# Configure kimi-code (update-config)

Help the user inspect, change, and validate kimi-code's configuration files without sending raw secret values to the model provider. The files are **TOML** with **snake_case** keys.

## Secrets: mask before the model sees them

`config.toml` can hold API keys, auth tokens, `Authorization` headers, secret env values, and passwords or keys inside URLs. **Raw secret values must not enter your context.**

- **Never** use `Read`, `Grep`, or `Bash` (`cat`, `head`, `grep`, `sed -n`, `diff`, …) on the raw `config.toml` or on `config.toml.*.bak` backups. **Never** edit `config.toml` in place.
- Always view and edit through the masked files produced by `kimi config draft` (or `kimi config draft --print` for read-only viewing). `kimi doctor` is safe to run and never modifies files.
- Secret values are replaced by placeholder tokens such as `"__KIMI_SECRET_a1b2c3_1__"`. Non-secret settings, comments, key names, model names, `api_key_env` (the environment variable **name**, not a secret), `oauth` references, and non-secret headers stay visible so you can configure normally.

### How placeholders work (keep edits convenient)

- **Keep a token unchanged** to keep its existing secret value unchanged — `kimi config apply` substitutes the real value locally in memory before writing, so it never passes through you.
- **Same token = same secret value; different tokens = different values.** You can tell whether two providers share a key, move a token to another section, or put an existing token in a new provider to reuse that key without seeing it.
- **Replace a token with a literal value only when the user gives you a new secret** (rotation / new key). When adding a provider credential, prefer `api_key_env = "ENV_VAR_NAME"` when suitable so no literal key is written to `config.toml`.
- `draft` prints a non-secret preview table (`token -> sk-...wxyz`, or `********` when too few characters stay hidden). Use previews only to **identify** a key for the user (e.g. matching "the key ending in wxyz"). **Never write a preview like `sk-...wxyz` into a file** — only real tokens or user-supplied values.
- **Never invent token numbers or copy tokens from an older draft.** Unknown tokens make `apply` fail safely without touching the source.

## The two config files

kimi-code has two TOML config files under `<KIMI_CODE_HOME>` (snake_case), with different ownership:

- `KIMI_CODE_HOME` if non-empty, otherwise `~/.kimi-code`. `kimi config draft` resolves the default paths itself and prints the exact `Source` and `Masked draft` paths — use the printed paths for every later step, and use `--path <file>` only for non-default scopes. **Never assume `~/.kimi-code` without resolving.**

- **`config.toml`** — agent / runtime settings: `default_model`, `[secondary_model]` (subagent model pool: `[secondary_model.models]` with string or `{ description, effort }` entries, `providers`, `follow_main`, `rule`; a single candidate binds Agent/AgentSwarm subagents and tower workers automatically while multiple candidates require passing `model`, and tower reviewers inherit the tower model when omitted), `[subagent]` (`timeout_ms`), `providers`, `models`, `thinking`, `permission`, `hooks`, `loop_control`, etc.
- **`tui.toml`** — terminal-UI / client preferences: `theme`, `language` (`"en"` or `"zh"`, the UI language), `[editor].command`, `[notifications]`, `[upgrade].auto_install` (auto-update). These can usually also be changed with the interactive commands `/config`, `/theme`, `/editor`, which is easier — prefer pointing the user at those.

The draft → Edit → validate → apply flow below applies to both files; only **target name** and **reload command** differ.

## Prerequisite: the official docs are the single source of truth

Before touching any config, use **FetchURL** to fetch the official config docs as the one authoritative reference for fields (key names, types, allowed values, owning section):

```
https://moonshotai.github.io/kimi-code/en/configuration/config-files.html
```

- Use the **snake_case key names and sections exactly as documented** — don't invent them, don't guess camelCase.
- If FetchURL is unavailable or the fetch fails, tell the user plainly that you can't reach the online docs, and ask them to paste the relevant section or confirm whether to proceed from what you already know. **Never edit blindly without an authoritative reference.**

## Capability 1: explain configuration (read-only, writes no files)

When the user asks "what config is there", "what does this setting do", or "how do I use it":

1. Fetch the official docs (Prerequisite).
2. Run `kimi config draft --print` via **Bash** (`--path <file>` if inspecting a non-default file). It prints the masked TOML directly to stdout and writes no files. A `# <path> does not exist` comment on stdout means the file is missing and defaults apply.
3. Answer against both: list the relevant sections / keys, what each is for, **current value vs default**, and the allowed-value range; say which file and section each lives in. Refer to secrets by placeholder/preview (e.g. "`api_key` is set, preview `sk-...wxyz`") and never claim to know the full key.
4. Present it as a compact grouped list or table. **Stay read-only — write no files.**

## Capability 2: make changes for the user (draft → Read → Edit → doctor → apply)

Don't edit `config.toml` in place and **don't rewrite the candidate from scratch** — edit the masked candidate produced by `draft` so comments, unrelated entries, and existing secret tokens survive:

1. **Clarify intent**: which key, what value, and which file (`config.toml` or `tui.toml`). Ask in one line if ambiguous; for discrete choices AskUserQuestion is fine, but use plain questions for free-form input.
2. **Create the masked draft** with Bash:
   - `kimi config draft config` for `config.toml` (writes `<dir>/config-new.toml` plus local non-secret mask metadata `<candidate>.mask.json`).
   - `kimi config draft tui` for `tui.toml` (writes `<dir>/tui-new.toml`).
   - If the source does not exist, `draft` creates a minimal candidate; `apply` will create the new file with `0600` permissions and skip the backup.
   - If the source fails to parse as TOML, `draft` reports the error and exits non-zero without writing a draft or modifying the source — report the error and **stop**; never overwrite a broken file.
3. **Read the candidate**: use **Read** on the `Masked draft:` path printed by `draft`. The candidate on disk is already masked, so what you read is byte-for-byte what `Edit` will match against. (If it is a brand-new file with only a comment line, you may use **Write** on the candidate to write a minimal new config, or **Edit** the comment line.)
4. **Edit the candidate**: use the **Edit** tool on the candidate to **change/add only the target key(s)** — never rewrite the whole file from scratch and never `cp` the raw source over it. Keep existing tokens for secrets you are not changing. Check the change against the official docs (key / section / value type / allowed values, snake_case).
5. **Validate the candidate** with `kimi doctor`:
   - `config.toml` → `kimi doctor config <candidate path>`
   - `tui.toml` → `kimi doctor tui <candidate path>`
   - Exit code 0 = pass; non-zero = show output verbatim, fix the candidate with **Edit**, and re-run until it passes. Placeholders are strings, so a masked candidate validates cleanly. `kimi doctor` never modifies files.
   - Then cross-check what doctor cannot: (a) key / section / enum values match the official docs (e.g. a misspelled model alias is schema-valid), and (b) completeness — no unrelated lines or tokens were dropped compared with step 3.
6. **Apply**: run the exact `Apply:` command printed by `draft` (typically `kimi config apply config --path <source> --candidate <candidate>`). `apply` does everything locally without exposing secrets to you:
   - checks that the source has **not changed on disk** since `draft` (SHA-256 match; if someone edited it meanwhile, it refuses and leaves both files untouched — re-run `draft` and redo your edit);
   - substitutes tokens back to real values **in memory** and re-validates the restored TOML before touching the source; on unknown tokens, syntax errors, or schema errors it exits non-zero, leaves source and candidate in place, and prints secret-scrubbed diagnostics — fix the candidate (or re-run `draft` if tokens are unknown) and re-run `apply`;
   - writes a **unique timestamped backup** (`config.toml.YYYYMMDD-HHMMSS.bak`, with `.bak.1` etc. if needed, never overwriting old backups; skipped only if the source did not exist), atomically replaces the source, and removes the draft and `.mask.json`;
   - prints a **key-path-only change summary** (`+` / `-` / `~` paths, values omitted) and how to reload. Check that the changed/removed paths match your intent (an unexpected `-` means an accidental deletion — redo from `draft` to restore it).
7. **Tell the user how to apply changes and reassure them about secrets**:
   - changed **`config.toml`** → run **`/reload`** in the TUI (reloads session, `config.toml`, and `tui.toml`); available **only when idle** — if streaming, press Esc / Ctrl-C first. The **next new session** also picks it up automatically.
   - changed **`tui.toml`** → run **`/reload-tui`** (lighter); `/reload` works too.
   - Summarize non-secret changes only. Mention that secrets stayed masked and any kept keys were preserved.

## Capability 5: fix a deprecated key or env-var warning

kimi reports configuration deprecations as warnings — in the TUI startup notices and pushed to clients as the `event.config.warning` event. There are two shapes, handled differently:

- **Deprecated TOML key** — e.g. `[loop_control] 'max_retries_per_step' is deprecated and no longer used; rename it to 'max_attempts_per_step'.` Follow the Capability 2 flow and **rename the key in the candidate, keeping its value (or secret token) unchanged**. The warning names the exact section and replacement key — use those; never guess other renames. After apply and `/reload`, the warning disappears.
- **Deprecated environment variable** — e.g. `Environment variable KIMI_LOOP_MAX_RETRIES_PER_STEP is deprecated; use KIMI_LOOP_MAX_ATTEMPTS_PER_STEP instead.` The old variable still works, but this is **not** fixable by editing `config.toml`/`tui.toml` — tell the user to rename the variable where they set it (shell profile, CI environment, launcher script). Do not add anything to the config files for this.

## Don'ts

- Never `Read`/`cat` raw `config.toml` or `.bak` backups into context, and never edit `config.toml` in place — use `draft` (`--print` for read-only) and edit only the masked candidate.
- Never create `config-new.toml` with `cp` or by hand: `apply` requires the `.mask.json` metadata written by `draft` and rejects candidates whose source changed.
- Never write masked previews (`sk-...wxyz`), invented token numbers, or `***` into the candidate in place of an existing secret token.
- Never skip validation (`kimi doctor` on the candidate, then `apply`) or bypass `apply` by manually moving a file over `config.toml` — `apply` performs the timestamped backup and restores secrets locally.
- When you can't reach the docs / have no authoritative reference, don't edit by guessing.
- If `kimi` on PATH is an older CLI without `kimi config` (or not found), locate the running CLI binary (e.g. `command -v kimi`) and run it by its absolute path.
