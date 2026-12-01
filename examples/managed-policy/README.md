# Organization-Managed Policy Test Kit

This directory is a ready-to-deploy managed policy bundle for testing Kimi Code's enterprise controls on macOS and Linux (with notes for Windows).

Every file is valid against the current engine schemas and demonstrates one or more enforcement paths:

```text
managed-policy/
├── config.toml                # Pins model & permission mode, disables telemetry, adds rules and audit hook
├── config.d/
│   └── 10-runtime.toml        # Fragment merged after config.toml (loop, MCP, Read limits)
├── policy.toml                # Constraints for models, permission, hooks, tools, MCP, and plugins
├── AGENTS.md                  # Organization instructions injected at request time
├── rules/
│   ├── 10-security.md         # Instruction fragment (sorted after AGENTS.md)
│   └── 20-code-style.md       # Instruction fragment (sorted by file name)
├── mcp.json                   # Read-only `managed` MCP source + cross-source veto example
├── plugins/
│   └── org-standards/         # Managed plugin (systemPrompt + Skill + stdio MCP server)
│       ├── kimi.plugin.json
│       ├── plugin-info-server.mjs
│       └── skills/checklist/SKILL.md
└── scripts/
    ├── audit-hook.mjs         # Appends PreToolUse events to ~/.kimi-code/managed-audit.jsonl
    └── time-mcp-server.mjs    # Zero-dependency local stdio MCP server (`org-time`)
```

## Prerequisites

- A Kimi Code build that includes organization-managed policy support.
- A logged-in Kimi Code account providing the `kimi-code/kimi-for-coding` model alias.
  - If you test with a custom provider or `KIMI_MODEL_*` instead, edit `config.toml` (`default_model`) and `policy.toml` (`[models] allowed_providers` / `allowed_models`) to match your alias and provider type.
- Administrator (`sudo` / Administrator) privileges: managed files are only trusted when owned by the OS administrator and not writable by regular users.

## Install

### macOS

```sh
sudo mkdir -p "/Library/Application Support/Kimi/Code"
sudo cp -R ./managed-policy/. "/Library/Application Support/Kimi/Code/"
sudo chown -R root:wheel "/Library/Application Support/Kimi"
sudo find "/Library/Application Support/Kimi/Code" -type d -exec chmod 755 {} +
sudo find "/Library/Application Support/Kimi/Code" -type f -exec chmod 644 {} +
```

### Linux

```sh
sudo mkdir -p /etc/kimi/code
sudo cp -R ./managed-policy/. /etc/kimi/code/
sudo chown -R root:root /etc/kimi
sudo find /etc/kimi/code -type d -exec chmod 755 {} +
sudo find /etc/kimi/code -type f -exec chmod 644 {} +
```

The managed root path is fixed per operating system and cannot be overridden through environment variables or user configuration, so regular users cannot redirect lookups to an empty directory to bypass enforcement.

### Windows

1. Copy the bundle to `%ProgramData%\Kimi\Code` from an elevated Administrator prompt.
2. In `config.toml`, replace the POSIX hook `command` with the commented Windows line: `command = 'node "%ProgramData%\Kimi\Code\scripts\audit-hook.mjs"'`.
3. Ensure the directory and files are owned by `SYSTEM` or `Administrators`, disable inheritance, and grant non-admin users only Read & Execute (`icacls "%ProgramData%\Kimi\Code" /inheritance:d /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)RX"`).

## What to verify

| Capability | How to test | Expected result |
| --- | --- | --- |
| Model pinning | Run `kimi -m <other-model>` or `/model` in TUI | Rejected with `Blocked by managed policy: model is pinned to "kimi-code/kimi-for-coding"` |
| Permission mode pinning | Run `kimi --yolo` / `kimi --auto` or toggle permission mode | Rejected or forced to `manual` with a managed-policy warning |
| Managed `deny` rule | Ask the agent to run `rm -rf ./tmp` | Blocked before execution with the managed rule reason |
| Managed `ask` rule | Ask the agent to run `git push` | Requires explicit confirmation even if user config allows `Bash` |
| Non-managed `allow` suppression | Set `[[permission.rules]] decision = "allow" pattern = "Bash"` in user `config.toml` | Ignored because `policy.toml` sets `allow_managed_rules_only = true` |
| Tool disabling | Ask the agent to search the web or fetch a URL | `WebSearch` and `FetchURL` are hidden and blocked by `[tools] disabled` |
| Managed hooks | Run any `Bash`, `Write`, or `Edit` call, then check `~/.kimi-code/managed-audit.jsonl` | One JSONL record appended per call, even if user hooks are removed |
| Managed MCP source | Start a session in an untrusted directory and call `mcp__org-time__get_server_time` | Connects without project trust; returns `source: "managed:org-time"` and the managed root as `cwd` |
| MCP `allow_managed_only` | Configure a personal server in `~/.kimi-code/mcp.json` | Personal server never connects; only `org-*` managed entries are eligible |
| Cross-source MCP veto | Define `org-legacy-git` in `~/.kimi-code/mcp.json` | Never connects (`{ "enabled": false }` in managed `mcp.json` + `denied_servers`) |
| Organization instructions | Ask the agent what organization policy it follows | Mentions the rules from `AGENTS.md`, `rules/10-security.md`, `rules/20-code-style.md`, and `plugins/org-standards` |
| Managed plugin read-only | Open `/plugins` or run `/plugins disable org-standards` / `/plugins remove org-standards` | Panel shows `managed` (no toggle/remove); slash commands fail with `Blocked by managed policy: plugin "org-standards" is managed by your organization` |
| Managed plugin MCP | Ask the agent to call `mcp__plugin-org-standards_info__get_plugin_info` | Connects even with `[mcp] allow_managed_only = true`; returns `pluginRoot` under `<osManagedRoot>/plugins/org-standards` |
| Managed plugin Skill | Ask the agent to load `org-standards:checklist` | Loads the checklist from `<osManagedRoot>/plugins/org-standards/skills/checklist/SKILL.md` |
| Hot reload | Edit `rules/20-code-style.md` while a session is open and send another message | Next turn uses the updated instructions without restarting |
| Trust check | `chmod 666` one managed file and start `kimi` | That file is skipped with a path-specific warning |
| Unknown policy keys | Add `deny_models = ["*"]` under `[models]` or an `[unknown_section]` to `policy.toml` and start `kimi` | Startup succeeds with a visible warning `Ignoring unknown keys in managed policy file ...`; known constraints still apply |
| Fail-closed validation | Set an invalid value on a known key in `policy.toml` (for example `allowed_modes = ["invalid"]`) and start `kimi` | Startup fails with `managed_policy.invalid` naming `policy.toml` |

## Clean up

Remove the deployed managed directory (for example `sudo rm -rf /etc/kimi/code` or `"/Library/Application Support/Kimi/Code"`). When the managed root does not exist, Kimi Code behaves exactly as an unmanaged installation.
