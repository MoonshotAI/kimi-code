# Migrating from kimi-cli

If you are migrating from the legacy version, follow the steps below — a single command migrates your config, MCP servers, and session history to the new version.

::: info
Kimi Code CLI has gone through a major version upgrade — moving from Python/uv to Node.js, bringing a simpler install experience, faster startup, and a redesigned terminal UI. The legacy version will gradually be phased out, so we recommend upgrading as soon as possible.
:::

## What's new

- **No more Python / uv**: Rebuilt on Node.js — no Python environment needed, simpler to install
- **Native binary, works out of the box**: Faster startup, lighter footprint
- **Redesigned terminal UI**: Smoother, more responsive experience
- **Full data migration**: Config, MCP servers, and session history all carry over seamlessly

## How to migrate

If `kimi --version` still shows the Python version after installing with npm, [repair the npm command](./getting-started.md#check-the-npm-command) first. Switching launchers leaves your configuration and sessions in place. There are two ways to migrate the data.

::: warning
**Before importing sessions again**, back up your [session directory](../configuration/data-locations.md) (by default, `~/.kimi-code/sessions/`) so older versions cannot overwrite messages added after the first import if a session state file is damaged. To skip chat sessions, choose **Config only**.
:::

The **first time you run `kimi`** after installing kimi-code, it automatically checks whether kimi-cli data exists under `~/.kimi/`. If it finds any, a migration prompt appears, and you can choose to migrate now, do it later, or never be asked again.

You can also start migration manually.

```sh
kimi migrate
```

You can choose whether to migrate chat sessions as well. If you don't need the history yet, pick **Config only**; otherwise pick **Config + N sessions** to bring everything across in one go. A summary is printed at the end.

## What happens during migration

**What gets migrated**: configuration (`config.toml`), MCP server configuration, input history, and whichever chat sessions you chose to migrate.

**What does not get migrated**: OAuth login credentials and MCP service authorizations are not copied, so you will need to run `/login` again and re-authorize MCP servers after migrating. Legacy [`[experimental]`](../configuration/config-files.md#experimental) flags in `config.toml` and kimi-cli plugins are also not migrated; configure current experimental features in `~/.kimi-code/config.toml` or with `/lab` after migrating.

::: tip
Migration **never modifies or deletes** any of the old data under `~/.kimi/`. Keeping the launcher does not restore features disabled in the retired Python CLI. Kimi Code skips sessions it can identify as already imported.
:::

After migration, sessions imported from kimi-cli are tagged with `[imported]` in the session picker so you can tell them apart from new ones.
