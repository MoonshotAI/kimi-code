---
name: update-config
description: Inspect or edit kimi-code's own config — `config.toml` (model, provider, permission, hooks) and `tui.toml` (theme, editor, notifications, auto-update). Use when the user asks what a setting does, wants to change one, or needs to fix a deprecated config key / environment variable warning.
---

# Configure kimi-code (update-config)

Help the user inspect, change, and validate kimi-code's configuration files **without reading raw secret values into your context**. The files are **TOML** with **snake_case** keys.

## Secrets: never put raw secrets into your context

`config.toml` can hold API keys, auth tokens, `Authorization` headers, secret env values, and passwords or keys inside URLs. Raw values in your context get sent to the model provider, so:

- **Never** use `Read`, `Grep`, or `Bash` (`cat`, `head`, `grep`, `sed -n`, `diff`, …) on the raw `config.toml` or on `config.toml.*.bak` backups. **Never** edit `config.toml` in place.
- Use only the masked output and masked candidate files produced by `kimi config draft` (via Bash), and `doctor` for validation.
- Secret values are replaced by tokens such as `"__KIMI_SECRET_a1b2c3_1__"`. Non-secret settings, comments, model names, `api_key_env` (environment variable **name**, not a secret), `oauth` references, and non-secret headers stay visible.
- Masking is rule-based (`api_key`, secret headers/env names, URL passwords and secret query/fragment params, common token/PEM/Bearer patterns, and repeats of already-detected secret values). It covers standard credential shapes, not arbitrary strings in unrelated custom fields — do not claim a file is guaranteed to contain no secrets of any kind.

### How tokens and previews work (convenient editing without seeing keys)

- **Keep a token unchanged** to keep its existing secret value — `apply` substitutes the real value locally in memory (and restores the original literal form for untouched whole-secret lines).
- **Same token = same secret value; different tokens = different values.** You can tell whether two providers share a key, move a token to another section, or reuse a token in a new provider to share that key without seeing it.
- **Replace a token with a literal value when the user gives you a new secret** (rotation / new key), or write a user-supplied key directly into `api_key` when the user asks for it. A key the user pastes or dictates in chat is their explicit choice — use it as requested; do not refuse it and do not push them to switch to `api_key_env`. Mention `api_key_env = "ENV_VAR_NAME"` at most as a brief optional note.
- Tokens map to their exact original value or substring, so a token can also appear inside a larger string (e.g. `"Bearer <token>"`). If reusing a token that replaced a whole header value (which may already include `Bearer `), do not add a second `Bearer ` prefix.
- **Previews are for identification only.** Each preview looks like `sk-...wxyz` (`********` when too few characters stay hidden). Use them to recognize a key for the user (e.g. "the key ending in wxyz"). **Never write a preview string into a file** — write only the real token or a user-supplied new value.
- **Use tokens from only ONE current draft.** Every `draft` run starts a fresh token namespace. `apply` rejects unknown tokens, tokens left in comments, and tokens from older drafts without touching the source. Never renumber, invent, or carry tokens over from an older draft.

## Step 0: find a working `kimi` CLI helper (or stop without leaking)

Everything in this flow runs through Bash using the CLI helper (`kimi config` and `kimi doctor`).

1. Run via Bash:
   ```bash
   if kimi config draft --help >/dev/null 2>&1; then
     echo "USE=kimi"
   elif [ -x "$HOME/.kimi-code/bin/kimi" ] && "$HOME/.kimi-code/bin/kimi" config draft --help >/dev/null 2>&1; then
     echo "USE=$HOME/.kimi-code/bin/kimi"
   else
     echo "NONE"
   fi
   ```
2. When the last line is `USE=kimi`, run the helper as `kimi config ...` (`kimi doctor` too). When it is `USE=<absolute path>`, run that **exact absolute path** for every `config` call — never switch back to bare `kimi` on PATH, which may be an older version.
   - `draft` prints ready-to-copy `Validate:` and `Apply:` lines that already carry a working executable prefix (or `kimi` when resolved via PATH). **Copy those two lines verbatim** — they keep custom `KIMI_CODE_HOME` paths and spaces quoted correctly. Do not hand-type `<...>` angle-bracket templates into Bash (`<` and `>` are shell redirections).
3. When the check prints `NONE` (common in embedded VS Code / ACP shells or remote shells with no compatible CLI on PATH), **stop without reading raw config**:
   - Tell the user plainly that this shell cannot reach a Kimi CLI with `kimi config`, so you cannot mask secrets safely here.
   - Offer safe alternatives: for `tui.toml` preferences, interactive `/theme`, `/editor`, or `/config` where applicable; for `config.toml`, give the exact documented setting and path so the user can edit it manually, or ask them to run from an environment with the CLI on PATH.
   - Never work around a missing helper by reading raw `config.toml` with `Read`/`cat`.
   - In a remote environment, Bash runs on the remote host while the engine's own config may live on another host — confirm which host's config the user means before acting on `--path`.

## The two config files and when to use each target

`KIMI_CODE_HOME` when non-empty, otherwise `~/.kimi-code` — the helper resolves default paths itself (matching `kimi doctor` for empty or unset `KIMI_CODE_HOME`) and prints the absolute `Source` and `Masked draft` paths. Never assume `~/.kimi-code` in hand-typed commands.

- **`config.toml` (`config` target)** — runtime settings: `default_model`, `[secondary_model]` (`[secondary_model.models]` with string or `{ description, effort }` entries, `providers`, `follow_main`, `rule`; a single candidate binds Agent/AgentSwarm subagents and tower workers automatically while multiple candidates require passing `model`, and tower reviewers inherit the tower model when omitted), `[subagent]` (`timeout_ms`), `providers`, `models`, `thinking`, `permission`, `hooks`, `loop_control`, etc.
- **`tui.toml` (`tui` target)** — terminal-UI / client preferences: `theme`, `language` (`"en"` or `"zh"`, the UI language), `[editor].command`, `[notifications]`, `[upgrade].auto_install` (auto-update). For TUI settings also point the user at `/config`, `/theme`, `/editor` when easier.

`--path` is for a **non-default-location file with the same schema** as `config.toml` or `tui.toml` (the same schema `kimi doctor config [path]` / `kimi doctor tui [path]` checks). Do **not** point `--path` at project `.kimi-code/local.toml` (different project-local schema — follow the official docs for it), `mcp.json` (use `/mcp-config`), or managed policy files (`policy.toml`, `config.d/*.toml`, which are admin-managed and read-only). Under enterprise managed policy, managed values still override your file at runtime after `/reload`.

## Prerequisite: the official docs are the single source of truth

Before inspecting or editing settings, use **FetchURL** to fetch the official config docs as the authoritative reference for fields (key names, types, allowed values, owning section):

```
https://moonshotai.github.io/kimi-code/en/configuration/config-files.html
```

- Use the **snake_case key names and sections exactly as documented** — don't invent them, don't guess camelCase.
- If FetchURL is unavailable or fails, tell the user plainly that you can't reach the online docs, and ask them to paste the relevant section or confirm whether to proceed from what you already know. **Never edit blindly without an authoritative reference.**

## Capability 1: explain configuration (read-only, writes no files)

1. Fetch the official docs (Prerequisite) and resolve a working `<KIMI>` helper (Step 0).
2. Choose target by topic (`config` for model/provider/permission/hooks/loop, `tui` for theme/language/editor/notifications/update) and run via Bash: `<KIMI> config draft config --print` (or `<KIMI> config draft tui --print`; add `--path <absolute path>` only for an alternate same-schema file).
   - Stdout is **valid TOML**: leading `#` comment lines list token previews (`token -> sk-...wxyz`), and the rest is the masked TOML. It writes **no files**.
   - A leading `# <path> does not exist` comment means the file is missing and built-in defaults apply.
3. Answer against docs and the masked TOML: relevant sections/keys, purpose, **current value vs default**, allowed range, and owning file/section. Describe secrets by whether a token is present, whether two tokens are equal, or by their preview hint (e.g. "`api_key` is set, preview `sk-...wxyz`") — never claim to know the full key.
4. Present as a compact grouped list or table. **Stay read-only — write no files.**

## Capability 2: make changes for the user (draft → Read → Edit → Validate → apply)

1. **Clarify intent**: target file (`config` vs `tui`), which key, and what value. Ask in one line if ambiguous (AskUserQuestion for discrete choices, plain question for free-form input).
2. **Create the masked draft** via Bash with your `<KIMI>` helper: `config draft config` (or `config draft tui`; `--path <abs path>` only for same-schema files; `--candidate <abs path>` if `draft` refuses a non-owned existing candidate).
   - Source files that don't exist produce a minimal candidate, and `apply` creates them with `0600` mode and no backup.
   - If the source fails to parse as TOML, `draft` reports the error and exits non-zero without modifying anything — report the error and **stop**; never overwrite a broken file.
   - If `draft` says the candidate already exists and was not created by draft, **do not delete the user's file**: pick a different fresh `--candidate` path (e.g. `<name>-new-<shortid>.toml` in the same dir) and rerun `draft`.
3. **Read the candidate**: use **Read** on the `Masked draft:` path printed by `draft`. Edit anchors come from this candidate — never `Read` the raw source for anchors. For a brand-new file (comment-only candidate), you may `Edit` the comment line or `Write` a minimal config to the candidate path.
4. **Edit only the candidate** with **Edit**: change/add only target keys — never rewrite the whole file from scratch and never `cp` raw source over it. Keep tokens for every secret you are not changing; use only tokens from **this** candidate (or copy a token to share a key within this draft). Check keys/sections/value types against official docs (snake_case).
5. **Validate**: run the exact **`Validate:`** line printed by `draft` (shell copy-paste ready).
   - Exit code 0 = pass. On failure show output verbatim (it is from the masked candidate), fix with **Edit**, and re-run the `Validate:` line until it exits 0.
   - Then cross-check against docs (allowed enums, real model aliases — schema-valid but wrong alias is still wrong) and **completeness** compared with your step 3 Read: no unintended dropped lines or tokens (`apply` will still check schema, but only you can spot valid-yet-unintended deletions before applying).
6. **Apply**: run the exact **`Apply:`** line printed by `draft` via Bash.
   - `apply` locally substitutes tokens in memory, validates the restored TOML before touching source, checks source hash again right before replacing, writes a **unique timestamped backup** (`wx` exclusive, never overwrites old backups; skipped only for new files), preserves original file mode (and follows symlinks to update their target without breaking the link), atomically replaces the target, and normally removes candidate and `.mask.json`.
   - **If `apply` exits non-zero before writing** (unknown/stale placeholder, TOML or schema error, or source-changed conflict): source is untouched. Read the secret-scrubbed stderr:
     - Schema / TOML / current-draft token error → fix candidate with **Edit**, rerun `Validate:`, then rerun `Apply:`.
     - Source-changed conflict → candidate is kept. Read the old candidate's non-secret intent and re-apply it onto a **fresh `draft`** candidate (do not copy old placeholder strings into it), then `Validate:` and `Apply:`.
   - **Check `apply`'s post-write summary** (`+` / `-` / `~` key paths, values omitted) against your intended edits. If it contains an **unintended change** (e.g. an unexpected `-` deletion) or `/reload` later fails:
     - Source is already replaced and old candidate deleted — re-running `draft` will **not** bring deleted values back.
     - Restore locally from the printed `Backup:` path by running the printed **`Restore from backup:`** `cp` command via Bash (or give the user the backup path so they can restore it). `cp` copies bytes locally; **never `Read`/`cat` the `.bak` file**. Then `/reload` again.
   - If stdout/stderr includes a **`Cleanup warning`**, source was updated but draft files could not be removed: tell the user the leftover paths to remove manually and do **not** re-run `apply` on them.
7. **Tell the user how to reload and confirm privacy**:
   - Changed **`config.toml`** → **`/reload`** in the TUI (reloads session, `config.toml`, and `tui.toml`; **only when idle** — if streaming, press Esc / Ctrl-C first). Next new session also picks it up.
   - Changed **`tui.toml`** → **`/reload-tui`** (`/reload` also works).
   - Summarize non-secret changes, state that secrets stayed masked and untouched keys were preserved, and mention managed-policy overrides if the key is policy-controlled.

## Capability 3: fix a deprecated key or env-var warning

kimi reports configuration deprecations as warnings — in TUI startup notices and pushed to clients as `event.config.warning`. Handle the two shapes differently:

- **Deprecated TOML key** — e.g. `[loop_control] 'max_retries_per_step' is deprecated and no longer used; rename it to 'max_attempts_per_step'.` Use Capability 2 and **rename the key in the candidate while keeping its value (or secret token) unchanged**. The warning names the exact section and replacement key — use those; never guess other renames. Fix it promptly: after `apply` and `/reload`, the warning disappears.
- **Deprecated environment variable** — e.g. `Environment variable KIMI_LOOP_MAX_RETRIES_PER_STEP is deprecated; use KIMI_LOOP_MAX_ATTEMPTS_PER_STEP instead.` The old variable still works, but this is **not** fixable by editing `config.toml`/`tui.toml` — tell the user to rename the variable where they set it (shell profile, CI environment, launcher script). Do not add anything to config files for this.

## Don'ts

- Never `Read`/`cat`/`Grep` raw `config.toml` or `.bak` backups into context, never edit source in place, and never bypass `apply` with manual `cp`/`mv` over source.
- Never create candidates with `cp`, edit non-owned existing candidates when `draft` refuses them, or point `--candidate` at `config.toml` / `tui.toml` paths.
- Never write previews (`sk-...wxyz`), invented/renumbered tokens, tokens from older drafts, or `***` in place of a token.
- Never skip `Validate` (`doctor` on candidate) or `apply` validation and backup; never claim unconditional cleanup if `apply` printed a cleanup warning.
- Never edit without an authoritative docs reference, and never read raw secrets when the CLI helper is unavailable.

Note: this protection covers the `/update-config` workflow itself. General-purpose `Read`/`Bash` outside this workflow are not globally blocked from reading `config.toml`; do not claim system-wide file encryption.
