# Migrating from kimi-cli

::: info
Kimi Code CLI has gone through a major version upgrade — moving from Python/uv to Node.js, bringing a simpler install experience, faster startup, and a redesigned terminal UI. The legacy version will gradually be phased out, so we recommend upgrading as soon as possible.
:::

If you are migrating from the legacy version, follow the steps below — a single command migrates your config, MCP servers, and session history to the new version.

## What's new

- **No more Python / uv**: Rebuilt on Node.js — no Python environment needed, simpler to install
- **Native binary, works out of the box**: Faster startup, lighter footprint
- **Redesigned terminal UI**: Smoother, more responsive experience
- **Full data migration**: Config, MCP servers, and session history all carry over seamlessly

## How to migrate

To install or upgrade with npm on macOS or Linux, copy this entire block into Bash or Zsh. This skips npm install scripts for this operation and checks which `kimi` runs after installation. If a single user-wide Python launcher is in the way and the backup name is free, it saves the launcher as `kimi-legacy` and switches to the new CLI. For conflicts, see [Check the npm command](./getting-started.md#check-the-npm-command).

```sh
npm install -g @moonshot-ai/kimi-code --ignore-scripts &&
  hash -r && node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs" doctor path --fix "$(command -v kimi)" &&
  hash -r && kimi --version
```

Switching launchers leaves your configuration and sessions in place. There are two ways to migrate the data.

The **first time you run `kimi`** after installing kimi-code, it automatically checks whether kimi-cli data exists under `~/.kimi/`. If it finds any, a migration prompt appears, and you can choose to migrate now, do it later, or never be asked again.

You can also **run it manually at any time**:

```sh
kimi migrate
```

You can choose whether to migrate chat sessions as well. If you don't need the history yet, pick **Config only**; otherwise pick **Config + N sessions** to bring everything across in one go. A summary is printed at the end.

## What happens during migration

**What gets migrated**: configuration (`config.toml`), MCP server configuration, input history, and whichever chat sessions you chose to migrate.

**What does not get migrated**: OAuth login credentials and MCP service authorizations are not copied, so you will need to run `/login` again and re-authorize MCP servers after migrating. Legacy [`[experimental]`](../configuration/config-files.md#experimental) flags in `config.toml` and kimi-cli plugins are also not migrated; configure current experimental features in `~/.kimi-code/config.toml` or with `/lab` after migrating.

::: tip
Migration **never modifies or deletes** any of the old data under `~/.kimi/`. Keeping the launcher does not restore features disabled in the retired Python CLI. Migration can also be run repeatedly — sessions that have already been migrated are not imported again.
:::

After migration, sessions imported from kimi-cli are tagged with `[imported]` in the session picker so you can tell them apart from new ones.
