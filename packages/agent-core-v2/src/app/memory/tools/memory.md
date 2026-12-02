Search and manage persistent markdown memory under `~/.kimi-code/memory/`.

## Scopes

- **`global`** (`global/`) — cross-project decisions, standards, tool configs.
- **`project`** (`projects/<projectId>/`) — keyed by `origin` remote first, then repo root, else cwd.
- **`session`** (`sessions/<sessionId>/`) — current session notes.

`search` searches all scopes unless `scope` is passed; `write` defaults to `project`; `list` lists all unless `scope` is passed.

## Actions

- **`search`**: Full-text search (`query`, optional `scope`).
  `Memory({ action: "search", query: "authentication pattern" })`
- **`read`**: Read by relative `path` (`"global/auth-pattern.md"`).
- **`write`**: Create/update entry (`scope`, `path`, `content`).
- **`list`**: List entries (optional `scope`).
- **`delete`**: Delete by relative `path`.
- **`log`**: List recent memory repo commits (short sha, date, message).
- **`revert`**: Roll back one commit by **full** `sha` from `log` (short sha rejected); search index refreshes immediately.

## Git memory & index behavior

- When the `git_memory` experiment is enabled, `write` must cite a real 7–40 hex commit SHA resolvable via `git cat-file` in cwd or the memory repo (otherwise rejected); writes/deletes commit to the memory repo (`remember:` / `update:` / `forget:`).
- The search index rebuilds from disk at most once every 10 minutes, so edits made outside this tool may take up to 10 minutes to appear in `search`/`list`.

## When to use

- Before a task or while debugging — `search` for prior decisions and fixes.
- After learning reusable patterns or architecture choices — `write` to persist across sessions.
