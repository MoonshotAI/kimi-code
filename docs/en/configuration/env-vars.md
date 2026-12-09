# Environment variables

Kimi Code CLI uses environment variables to control a small number of runtime behaviors: relocating the data directory, turning off telemetry, and temporarily switching models without touching the config file.

::: warning Important: API keys are not configured here
Credential variables such as `KIMI_API_KEY`, `ANTHROPIC_API_KEY`, and `OPENAI_API_KEY` are **not** read automatically from shell environment variables. Running `export KIMI_API_KEY=xxx` in the terminal does not give any provider its key. They must be written in `config.toml` under `[providers.<name>]` or the `[providers.<name>.env]` sub-table.

The exceptions are the `KIMI_MODEL_*` family, a provider's `api_key_env` field, and a small set of credentials read from the shell directly by the vendor SDKs (`GOOGLE_APPLICATION_CREDENTIALS`, and the AWS credential chain for Amazon Bedrock). See [Define a model from environment variables](#define-a-model-from-environment-variables-kimi-model) and [Provider credential key names](#provider-credential-key-names-written-in-config-toml).

For background, see [Config overrides: provider credentials](./overrides.md#provider-credentials).
:::

## Core paths

### `KIMI_CODE_HOME`

Overrides the data root directory; the default is `~/.kimi-code`. Once set, the config file, sessions, logs, OAuth credentials, and all other data land under the new path:

```sh
export KIMI_CODE_HOME="/path/to/custom/kimi-code"
```

> Make sure the directory is writable. Multiple `kimi` instances sharing the same `KIMI_CODE_HOME` will share config and credential files.

For the complete data directory structure, see [Data locations](./data-locations.md).

### `KIMI_DISABLE_TELEMETRY`

Set to `1` to turn off anonymous telemetry reporting (also accepts `true`, `t`, `yes`, `y`, case-insensitive):

```sh
export KIMI_DISABLE_TELEMETRY=1
```

### `KIMI_MODEL_*` family

Switch models temporarily without modifying `config.toml`: when `KIMI_MODEL_NAME` is set, the CLI synthesizes a temporary provider in memory, and the change does not persist after restart. See [Define a model from environment variables](#define-a-model-from-environment-variables-kimi-model).

### `KIMI_CODE_CUSTOM_HEADERS`

::: info Added
Added in 0.20.2.
:::

Attaches custom HTTP headers to every outbound model request: both LLM chat requests (across all provider protocols) and `/models` listing requests carry them. Useful when a gateway routes by header, for example to pin a specific cluster:

```sh
export KIMI_CODE_CUSTOM_HEADERS=$'X-Gateway-Cluster: my-cluster\nX-Custom-Tag: debug'
```

The format mirrors `ANTHROPIC_CUSTOM_HEADERS`: newline-separated `Name: Value` lines. Names and values are trimmed, and lines without a colon are ignored.

> Precedence: the Kimi identity headers (`User-Agent`, `X-Msh-*`) and a provider's `custom_headers` in `config.toml` (see [Config files](./config-files.md#providers)) override same-named entries here. Authentication is protocol-dependent: on the `kimi`, `openai`, and `openai_responses` protocols an exact `Authorization` entry replaces the generated bearer token, while `/models` listing requests keep their own authentication. A case variant such as `authorization` is never treated as the same name. It merges with the real header, which can break requests. Do not use this variable for authentication or other reserved headers. Use `custom_headers` when headers need to differ per provider.

## Provider credential key names (written in config.toml)

The key names below are written inside the `[providers.<name>.env]` sub-table of `config.toml`, serving as fallback values for `api_key` / `base_url`. Unless a row notes otherwise, the CLI reads them only from the config file, not from `process.env`.

These conventional names are fixed per provider type. If you would rather keep the key in the shell environment under a name of your choosing, set [`api_key_env`](./config-files.md#providers) on the provider instead: the CLI then reads the key from that variable on every request.

This design lets you keep familiar key name conventions while centralizing secret management in the config file:

```toml
[providers.kimi.env]
KIMI_API_KEY = "sk-xxx"
KIMI_BASE_URL = "https://api.moonshot.ai/v1"
```

Key names per provider:

| Key | Applicable provider | Default |
| --- | --- | --- |
| `KIMI_API_KEY` | Kimi / Moonshot | None |
| `KIMI_BASE_URL` | Kimi / Moonshot | `https://api.moonshot.ai/v1` |
| `ANTHROPIC_API_KEY` | Anthropic | None |
| `ANTHROPIC_BASE_URL` | Anthropic | Follows Anthropic SDK default |
| `OPENAI_API_KEY` | OpenAI (`openai` and `openai_responses`) | None |
| `OPENAI_BASE_URL` | OpenAI (`openai` and `openai_responses`) | `https://api.openai.com/v1` |
| `AWS_BEARER_TOKEN_BEDROCK` | Amazon Bedrock | None |
| `AWS_DEFAULT_REGION` | Amazon Bedrock | Shell value, if present |
| `AWS_REGION` | Amazon Bedrock | Configured `AWS_DEFAULT_REGION` or shell value |
| `AWS_BEDROCK_BASE_URL` | Amazon Bedrock | Derived from the region as `bedrock-runtime.<region>.amazonaws.com` |
| `AWS_PROFILE` | Amazon Bedrock | Falls back to the shell value |
| `GOOGLE_API_KEY` | Google GenAI, Vertex AI | None |
| `VERTEXAI_API_KEY` | Vertex AI | None |
| `GOOGLE_CLOUD_PROJECT` | Vertex AI | None |
| `GOOGLE_CLOUD_LOCATION` | Vertex AI | None |

::: warning
Two credential mechanisms bypass the config table and read from the system environment directly:

- `GOOGLE_APPLICATION_CREDENTIALS` (path to a service account JSON file) is read by the Google SDK via the standard ADC flow; the CLI does not participate.
- For Amazon Bedrock, the AWS secret credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, SSO, or `~/.aws/credentials`) are read from the shell by the AWS SDK's standard credential chain. Writing them in `[providers.<name>.env]` is not supported and has no effect — the CLI only passes the region and profile to the token generator, which resolves the credentials itself.

All other key names must be placed in the `[providers.<name>.env]` sub-table to take effect.
:::

For the full provider type and field reference, see [Providers and models](./providers.md).

## OAuth and managed services

This group of variables redirects OAuth authentication and managed service endpoints to a self-hosted or test environment. They are not needed for everyday use.

| Variable | Purpose | Default |
| --- | --- | --- |
| `KIMI_CODE_OAUTH_HOST` | OAuth auth host; highest priority | Falls back to `KIMI_OAUTH_HOST` when unset |
| `KIMI_OAUTH_HOST` | OAuth auth host; fallback for `KIMI_CODE_OAUTH_HOST` | Falls back to `https://auth.kimi.com` when unset |
| `KIMI_CODE_BASE_URL` | Managed API base URL used after OAuth login | `https://api.kimi.com/coding/v1` |
| `KIMI_CODE_REGION_MARKER` | Install-channel marker and logged-out local region inference | Enabled; set `off` to disable both and use the `mainland-cn` default |
| `KIMI_DISABLE_OAUTH_LOCK` | Skip the cross-process OAuth token lock entirely; the best-effort storage re-read still coordinates. Escape hatch for a lock left behind by another process blocking login | `1` to skip |

::: warning
`KIMI_CODE_BASE_URL` (OAuth-managed service, targeting `kimi.com`) and `KIMI_BASE_URL` (direct API key connection, targeting `moonshot.ai`) are two distinct variables. Use each one in its appropriate context.
:::

## GitHub credentials

Unlike the provider credential keys above, these three variables are read from the real shell environment: the built-in GitHub tools only appear in the agent's tool list once a token is available, and that token does not have to live in the configuration file.

| Variable | Purpose | Default |
| --- | --- | --- |
| `GITHUB_TOKEN` | Personal access token used by the built-in GitHub tools | None |
| `GH_TOKEN` | Equivalent spelling of `GITHUB_TOKEN`, the name the `gh` CLI uses; when both are set, `GITHUB_TOKEN` wins | None |
| `GITHUB_API_URL` | REST API base URL of a GitHub Enterprise Server instance | `https://api.github.com` |

A `token` or `base_url` in the `[github]` section of `config.toml` always wins; the environment only fills fields the configuration file leaves out, and values coming from the environment are never written back to `config.toml`. For the section itself, and for when a token supplied mid-session takes effect, see [Config files](./config-files.md#github).

## Define a model from environment variables (`KIMI_MODEL_*`)

Want to switch models for testing without touching `config.toml`? When `KIMI_MODEL_NAME` is set, the CLI synthesizes a temporary provider and model alias from the `KIMI_MODEL_*` variables in memory; nothing is written back to the config file. These variables take priority over `default_model` in `config.toml`, but the `-m <alias>` option at startup still has the highest priority.

```sh
export KIMI_MODEL_NAME="kimi-for-coding"
export KIMI_MODEL_API_KEY="YOUR_API_KEY"
export KIMI_MODEL_BASE_URL="https://api.example.com/v1"
export KIMI_MODEL_MAX_CONTEXT_SIZE="262144"
export KIMI_MODEL_CAPABILITIES="image_in,thinking"
kimi
```

Complete variable list:

| Variable | Required | Purpose | Default |
| --- | --- | --- | --- |
| `KIMI_MODEL_NAME` | Yes (also the enable switch) | Model id sent to the API | — |
| `KIMI_MODEL_API_KEY` | Yes | API key | — |
| `KIMI_MODEL_PROVIDER_TYPE` | No | Provider type: `kimi`, `anthropic`, `openai` | `kimi` |
| `KIMI_MODEL_BASE_URL` | No | API base URL | Each type has its own default |
| `KIMI_MODEL_MAX_CONTEXT_SIZE` | No | Maximum context length (tokens) | `262144` (256 K) |
| `KIMI_MODEL_CAPABILITIES` | No | Comma-separated capability tags, unioned with auto-detected capabilities | `image_in,thinking` |
| `KIMI_MODEL_DISPLAY_NAME` | No | Name shown in `/model` | Falls back to `KIMI_MODEL_NAME` |
| `KIMI_MODEL_MAX_OUTPUT_SIZE` | No | Per-request output cap (`anthropic` only); when set, overrides the built-in Claude ceiling | Model default |
| `KIMI_MODEL_REASONING_KEY` | No | Reasoning field name override (`openai` only) | Auto-detected |
| `KIMI_MODEL_THINKING_EFFORT` | No | Thinking effort level: `low`/`medium`/`high`/`xhigh`/`max` | — |
| `KIMI_MODEL_ADAPTIVE_THINKING` | No | Force adaptive thinking on or off (`anthropic` only) | Inferred from model name |

If `KIMI_MODEL_NAME` is set but a required variable is missing, startup fails immediately with a clear error message.

## Environment switches

Switches that control the behavior of subsystems such as telemetry, background tasks, and the plugin marketplace:

| Variable | Purpose | Valid values |
| --- | --- | --- |
| `KIMI_DISABLE_TELEMETRY` | Disable anonymous telemetry reporting | `1`, `true`, `yes`, `y` (case-insensitive) |
| `KIMI_LANG` | Pin the terminal UI language that startup would otherwise auto-detect; only the detection step reads it, and a `locale` set in `tui.toml` still wins | `zh`, `en` |
| `KIMI_CODE_PASSWORD` | Parallel auth credential for `kimi web`, recommended when binding beyond loopback (see [Security notes](../guides/web.md#security-notes)) | Any non-empty string; when unset, only the token is valid |
| `KIMI_CODE_SESSION_IDLE_RECLAIM_MS` | How long (ms) a `kimi web` session may stay idle before it is unloaded from memory; the session resumes transparently on next access (default `1800000`; `0` = never unload) | Non-negative integer; invalid values fail fast |
| `KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT` | Keep background tasks when the session closes; higher priority than `config.toml` (default: stop them on exit) | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_BACKGROUND_MAX_RUNNING_TASKS` | Cap on concurrently running background tasks and Tower workers/reviewers; overrides `[task]` and legacy `[background]` `max_running_tasks`; Tower defaults to 256 when no value is configured | Positive integer; invalid values are ignored |
| `KIMI_CODE_BACKGROUND_BASH_TASK_TIMEOUT_S` | Default timeout (seconds) for background `Bash` tasks, also used to re-arm foreground commands moved to the background; higher priority than `[task] bash_task_timeout_s` (`0` = no timeout) | Non-negative integer; invalid values are ignored |
| `KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE` | What `kimi -p` does while background tasks are still pending after the main turn; higher priority than `[task] print_background_mode` | `exit`, `drain`, or `steer`; invalid values are ignored |
| `KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S` | Wall-clock ceiling (seconds) for the print-mode drain/steer wait; higher priority than `[task] print_wait_ceiling_s` | Positive integer; invalid values are ignored |
| `KIMI_CODE_BACKGROUND_PRINT_MAX_TURNS` | Max number of new turns triggered by background-task completions in print mode; higher priority than `[task] print_max_turns` | Positive integer; invalid values are ignored |
| `KIMI_IMAGE_MAX_EDGE_PX` | Longest-edge ceiling (px) for image compression; higher priority than `[image] max_edge_px` (default `2000`) | Positive integer; invalid values are ignored |
| `KIMI_IMAGE_READ_BYTE_BUDGET` | Per-image byte budget for model-initiated image reads; higher priority than `[image] read_byte_budget` (default `262144`) | Positive integer; invalid values are ignored |
| `KIMI_CODE_PLUGIN_MARKETPLACE_URL` | Override the marketplace JSON loaded by `/plugins`; default `https://code.kimi.com/kimi-code/plugins/marketplace.json` | Also accepts `http://`, `file://` URLs, and local paths |
| `KIMI_CODE_SEARCH_H3` | Fetch web-search pages over HTTP/3 (QUIC) on Bun; an origin that fails over HTTP/3 is marked dead and skipped afterwards | `0` disables; unset keeps it on |
| `KIMI_CODE_SEARCH_ENGINE` | Preferred local web-search engine; `bing` is used when unset or when the name is not a registered engine | A registered engine name: `baidu`, `bing`, `brave`, `csdn`, `duckduckgo`, `exa`, `juejin`, `linuxdo`, `sogou`, `startpage`, `zhihu` |
| `KIMI_CODE_ALLOWED_SEARCH_ENGINES` | Comma-separated allowlist of local web-search engines tried in order; the preferred engine always goes first | Comma-separated engine names; unset or empty means every registered engine |
| `KIMI_CODE_SEARCH_RESULTS` | How many results a local web search returns (default `10`) | Integer 1–20; anything else falls back to `10` |
| `KIMI_KNOWLEDGE_DB` | Path to the SQLite database backing the `Knowledge` tool, overriding the default location | Absolute path |
| `KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY` | Cap on AgentSwarm subagents running concurrently during the initial ramp; unset = no cap | Positive integer; invalid values fail fast |
| `KIMI_CODE_SUBAGENT_SCOPE_CACHE_SIZE` | How many completed subagent scopes stay resident for fast resume; older ones are evicted and rebuilt from persisted state on demand (default `32`; `0` or negative = never evict) | Integer; invalid values fail fast |
| `KIMI_CODE_SUBAGENT_SCOPE_EVICT_TIMEOUT_MS` | Max wall-clock time (ms) a single subagent scope eviction may take before the eviction queue skips it and moves on (default `15000`) | Positive integer; invalid values fail fast |
| `KIMI_SUBAGENT_TIMEOUT_MS` | Max wall-clock time (ms) a single `Agent` subagent may run; higher priority than `[subagent] timeout_ms` | Positive integer; invalid values fall back to the config or default |
| `KIMI_CODE_SWARM_TIMEOUT_MS` | Max wall-clock time (ms) an `AgentSwarm` subagent may run; higher priority than `[swarm] timeout_ms` | Positive integer; invalid values fall back to the config or default |
| `KIMI_CODE_SWARM` | Start new sessions with swarm mode on (including `kimi -p`); you can still turn it off per session with `/swarm off` | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off`; unset or other values keep it off |
| `KIMI_CODE_IDENTITY_NAME` | Name the agent calls itself in the system prompt; higher priority than `[identity] name`, never written back | Any non-empty string; blank values read as unset |
| `KIMI_CODE_IDENTITY_SLUG` | `User-Agent` product token and MCP client name; higher priority than `[identity] slug`; derived from the name when unset | Any non-empty string; normalized to lowercase with non-alphanumeric runs folded to `-` |
| `KIMI_CODE_BUILTIN_PRODUCT_SKILLS` | Offer the built-in skills documenting Kimi Code itself to the model; higher priority than `builtin_product_skills` | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_REPEAT_BREAKER` | Whether repeating the same tool call many times in a row injects reminders and eventually force-stops the turn. Unset keeps this on | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off`; any other value is ignored |
| `KIMI_CODE_SESSION_LOCK` | Whether this process takes the cross-process session lock that stops two Kimi Code processes from writing the same session at once. Unset keeps it on. A lock recorded under a different hostname is reclaimed automatically. When sharing a session directory across machines or containers, allow only one instance to write or turn this setting off; turning it off brings back pre-lock behavior, so concurrent writers can interleave the session history | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off`; any other value is ignored |
| `KIMI_CODE_TEST_SCOPE_GUARD` | Whether running the full test suite from the repository root injects a reminder to run the tests covering the current change first. On by default; a falsy value stops the injection | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_PERMISSION_MODE_REMINDER` | Whether the automatic permission-mode reminder is injected into the model context; `0` stops the injection | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_GUARDIAN` | Enable the guardian safety review: an independent model reviews tool executions before approval. Off by default, so nothing changes without it | `1` to enable |
| `KIMI_CODE_TUI_FULL_SCREEN` | Override `tui_mode` in `tui.toml` for this process | Truthy (`1`/`true`/`yes`/`on`) for `fullscreen`, falsy (`0`/`false`/`no`/`off`) for `regular` |
| `KIMI_CODE_EXPERIMENTAL_GIT_MEMORY` | Enable experimental Git Memory, distilling local git history into structured facts for the agent context. This variable applies per process and does not carry across windows. For persistent cross-window use, set `[experimental] git_memory = true` in the global `config.toml`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it. Available only inside a git repository directory; otherwise a one-time warning is shown | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_ASSOCIATIVE_MEMORY` | Enable the experimental associative memory: notes you write are encoded into atomic units, associations between them are learned, and related memories are injected into the context on each turn. Per-process; the persistent equivalent is `[experimental] associative_memory = true` in the global `config.toml`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it. Read and write it through the `MemoryGraph` tool | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_ASSOCIATIVE_MEMORY_EMBEDDINGS_URL` | Base URL of an OpenAI-compatible embeddings endpoint used to enrich the associative memory with dense vectors. Requires the API key below; leaving it unset keeps the memory on local term vectors | Base URL, for example `https://api.example.com/v1` |
| `KIMI_CODE_ASSOCIATIVE_MEMORY_EMBEDDINGS_API_KEY` | API key for that embeddings endpoint | Any non-empty string |
| `KIMI_CODE_ASSOCIATIVE_MEMORY_EMBEDDINGS_MODEL` | Embeddings model name; defaults to `text-embedding-3-small` | Model name |
| `KIMI_CODE_EXPERIMENTAL_TOWER` | Enable experimental [Tower multi-agent coordination](../guides/tower.md) and the `/tower` command; set it before launch. The persistent equivalent is `[experimental] tower = true` in `config.toml`; changing that setting in a running CLI requires a restart. `KIMI_CODE_EXPERIMENTAL_FLAG=1` enables Tower only when `[experimental] tower` is not set in `config.toml`; an explicit `tower = false` takes precedence over the master flag, while this per-feature variable overrides the config | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_SUPERAGENT` | Enable the experimental [SuperAgent mode](../guides/superagent.md) and the `/superagent` command inside `kimi web`; set it before the server starts. The persistent equivalent is `[experimental] superagent = true` in `config.toml`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_SUPERAGENT_WORKSPACE_ID` | Workspace the SuperAgent runtime attaches to; higher priority than `[superagent] workspace_id` | Non-empty string |
| `KIMI_SUPERAGENT_ACCEPT_MODE` | SuperAgent admission mode; higher priority than `[superagent] accept_mode` | `off`, `observe`, or `auto`; other values are ignored |
| `KIMI_SUPERAGENT_MAX_WORKERS` | Worker-session cap; higher priority than `[superagent] max_workers` | Positive integer; other values are ignored |
| `KIMI_SUPERAGENT_REVIEW_READY` | Require the coordinator to accept a `ready` report; higher priority than `[superagent] review_ready` | Truthy: `1`/`true`; falsy: `0`/`false` |
| `KIMI_SUPERAGENT_ROUTER_MODEL` | Model alias bound to router sessions; higher priority than `[superagent] router_model` | Non-empty string |
| `KIMI_SUPERAGENT_WORKER_MODEL` | Model alias bound to worker sessions; higher priority than `[superagent] worker_model` | Non-empty string |
| `KIMI_SUPERAGENT_INBOX_DIR` | Local inbox directory; higher priority than `[superagent] inbox_dir` | Non-empty path |
| `KIMI_SUPERAGENT_GITHUB_REPO` | GitHub source repository in `owner/name` form; higher priority than `[superagent.github] repo` | Non-empty string |
| `KIMI_SUPERAGENT_GITHUB_TOKEN_ENV` | Name of the environment variable that holds the GitHub token; higher priority than `[superagent.github] token_env` | Environment variable name |
| `KIMI_SUPERAGENT_GITHUB_COMMENTS` | Poll issue and pull request comments; higher priority than `[superagent.github] comments` | Truthy: `1`/`true`; falsy: `0`/`false` |
| `KIMI_CODE_EXPERIMENTAL_MICRO_COMPACTION` | Experimental micro compaction: after a prompt-cache miss, old oversized tool results in the outgoing request are replaced with a marker so the rebuilt prefix stays small. Per-process; the persistent equivalent is `[experimental] micro_compaction = true`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_OPERATION_LOG` | Experimental Operation Log: record foreground tool operations in local Git repositories, enable `/operation`, and restore repository views from `/undo`. Per-process; the persistent equivalent is `[experimental] operation_log = true`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_OPERATION_LOG_MAX_OPERATIONS` | Maximum operation count; higher priority than `[operationLog] maxOperations` (default `1000`). Appending beyond the limit fails instead of evicting history | Positive integer; invalid values are ignored |
| `KIMI_CODE_OPERATION_LOG_MAX_AGE_MS` | Maximum age of existing operations when appending; higher priority than `[operationLog] maxAgeMs` (default `2592000000`, 30 days) | Non-negative integer; invalid values are ignored |
| `KIMI_CODE_OPERATION_LOG_MAX_TOTAL_BYTES` | Maximum total bytes of operation records and views; higher priority than `[operationLog] maxTotalBytes` (default `1073741824`, 1 GiB) | Positive integer; invalid values are ignored |
| `KIMI_CODE_EXPERIMENTAL_LSP` | Experimental `lsp` tool: go-to-definition, find-references, implementation and hover queries through the language servers configured in the `[lsp]` section. Per-process; the persistent equivalent is `[experimental] lsp = true`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER` | Experimental `NotifyUser` tool: live progress updates from the main agent and subagents, shown in the TUI Updates panel and as progress rows in desktop and web. Per-process; the persistent equivalent is `[experimental] notify_user = true`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_PROMPT_OPTIMIZER` | Experimental prompt optimizer: the input box rewrites a drafted prompt through the current model, reached from the TUI shortcut and the session API. Per-process; the persistent equivalent is `[experimental] prompt_optimizer = true`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_SUBAGENT_BACKENDS` | Experimental external subagent backends for the `Agent` tool: `claude-code`, `codex` and `acp` spawn external agent CLIs instead of in-process subagents. Per-process; the persistent equivalent is `[experimental] subagent_backends = true`; `KIMI_CODE_EXPERIMENTAL_FLAG=1` also enables it | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_WAIT_FOR` | Experimental `WaitFor` tool: let the model wait for background tasks inside the current turn instead of ending the turn and being re-invoked. On by default, so this variable is how you turn it off; the persistent equivalent is `[experimental] wait_for = false` | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_WATCH` | Attach filesystem watchers that reload config and workspace files; higher priority than `[watch] enabled` (default `true`) | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_GLOBAL_SEARCH` | Build the global full-text search index and serve `POST /api/v1/search`; higher priority than `[database] global_search` (default `false`) | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_SEARCH_WORKER` | With global search enabled, run the index in a dedicated worker thread; higher priority than `[database] search` (default `true`) | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_CODE_PERSISTENCE_MINIDB_READMODEL` | Use the minidb-backed read model for session indexing; higher priority than `[database] base` (default `true`) | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_MCP_STARTUP_TIMEOUT_MS` | Global default connection timeout (ms) for MCP servers; overrides the config file, but `mcp.json` `startupTimeoutMs` still wins | Integer from `1` to `2147483647`; invalid values are ignored |
| `KIMI_MCP_STARTUP_WAIT_MS` | Maximum time (ms) session initialization waits for initial MCP discovery before proceeding without terminating pending servers; overrides `[mcp] startup_wait_ms` (default `2000`, `0` skips waiting) | Integer from `0` to `2147483647`; invalid values are ignored |
| `KIMI_MCP_TOOL_TIMEOUT_MS` | Global default single tool-call timeout (ms) for MCP servers; overrides the config file, but `mcp.json` `toolTimeoutMs` still wins | Integer from `1` to `2147483647`; invalid values are ignored |
| `KIMI_MCP_AUTO_DEFER_TOOL_THRESHOLD` | Automatically defer MCP servers with at least this many enabled tools unless the server sets an explicit `deferred` value; `0` disables auto-defer; overrides the config file | Integer from `0` to `1000000`; invalid values are ignored |
| `KIMI_MCP_RECONNECT_INITIAL_DELAY_MS` | Initial delay (ms) before the first automatic reconnect attempt for an MCP server that is retrying a connection; overrides the config file | Integer from `1` to `2147483647`; invalid values are ignored |
| `KIMI_MCP_RECONNECT_MAX_DELAY_MS` | Cap (ms) for the automatic reconnect backoff delay of MCP servers; overrides the config file | Integer from `1` to `2147483647`; invalid values are ignored |
| `KIMI_CODE_TRUST_WORKSPACE` | Mark the current project as trusted, equivalent to choosing "Trust and continue" at the interactive trust prompt; takes effect per process and does not write a persistent trust record. This is independent of [`[workspace] require_trust`](./config-files.md#workspace-trust); a falsy value does not re-enable trust when that setting is `false` | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_LOOP_MAX_STEPS_PER_TURN` | Max Agent steps per turn; higher priority than `[loop_control] max_steps_per_turn` (`0` = unlimited) | Non-negative integer; invalid values are ignored |
| `KIMI_LOOP_MAX_ATTEMPTS_PER_STEP` | Max total attempts for a failing step (including the first); higher priority than `[loop_control] max_attempts_per_step` | Non-negative integer; invalid values are ignored |
| `KIMI_CODE_INFINITE_RETRY` | Retry failed LLM requests indefinitely; exponential backoff (32 s cap) honoring `Retry-After`; aborting still cancels immediately | Truthy: `1`/`true`/`yes`/`on`; falsy: `0`/`false`/`no`/`off` |
| `KIMI_TOKEN_COUNTING_STRATEGY` | Context token count reported externally; higher priority than `[token_counting] strategy` | `measured+estimated`, `measured`, `estimated` (case-insensitive); invalid values are ignored |
| `KIMI_WEB_SEARCH_BASE_URL` | Web search (`WebSearch`) service API URL; higher priority than the config file; credentials and custom headers not forwarded | Non-blank string; blank values are ignored |
| `KIMI_WEB_SEARCH_API_KEY` | Web search (`WebSearch`) service API key; replaces both the configured key and the OAuth credential | Non-blank string; blank values are ignored |
| `KIMI_WEB_FETCH_BASE_URL` | Web fetch (`FetchURL`) service API URL; higher priority than the config file; credentials not forwarded. Without an endpoint, signed-in users get the managed Kimi OAuth fetch service before direct local requests | Non-blank string; blank values are ignored |
| `KIMI_WEB_FETCH_API_KEY` | Web fetch (`FetchURL`) service API key; replaces both the configured key and the OAuth credential | Non-blank string; blank values are ignored |
| `KIMI_CODE_EXPERIMENTAL_FLAG` | Enable all registered experimental features for this process | `1`, `true`, `yes`, `on` |
| `KIMI_SHELL_PATH` | Override the Git Bash path on Windows (used when auto-detection fails) | Absolute path |
| `KIMI_PWSH_PATH` | Pin the `pwsh.exe` the `PowerShell` tool uses on Windows (higher priority than system PowerShell and the bundled pwsh payload) | Absolute path |
| `KIMI_DOWNLOAD_MIRROR` | GitHub release mirror prefix used by `kimi shells provision` downloads (same effect as `--mirror`) | Non-blank URL prefix |
| `KIMI_MODEL_MAX_COMPLETION_TOKENS` | Hard cap on `max_completion_tokens` per LLM step; applies to the `kimi` provider only. `KIMI_MODEL_MAX_TOKENS` is an equivalent alias, read only when this one is unset | Positive integer; `0` or negative disables clamping |
| `KIMI_MODEL_TEMPERATURE` | Sampling temperature for every request; `kimi` provider only (global, independent of `KIMI_MODEL_NAME`) | Number, e.g. `0.3` |
| `KIMI_MODEL_TOP_P` | Nucleus-sampling `top_p` for every request; `kimi` provider only (global) | Number, e.g. `0.95` |
| `KIMI_MODEL_THINKING_EFFORT` | Force a thinking effort (`thinking.forced_effort`), bypassing the model's declared `support_efforts`; `kimi` provider only | An effort value, e.g. `max` |
| `KIMI_MODEL_THINKING_KEEP` | Preserved-thinking passthrough: `thinking.keep` on `kimi`, a `clear_thinking_20251015` edit on `anthropic`; overrides `[thinking] keep` | A value the API accepts, e.g. `all`; an off-value (`false`/`0`/`no`/`off`/`none`/`null`) disables it |
| `KIMI_CODE_LLM_HEADERS_TIMEOUT_MS` | Max time (ms) an LLM request on any protocol may wait for the response headers (first byte). The request layer enforces it, so a stream that never starts is bounded on every runtime — including Bun, whose `fetch` ignores an HTTP dispatcher — while Node additionally gets the undici headers timeout. Raise it for long non-streaming thinking; unset starts no watchdog and keeps the runtime default | Positive integer no greater than 2147483647; invalid values fail the request |
| `KIMI_CODE_LLM_BODY_TIMEOUT_MS` | Max time (ms) an LLM request on any protocol may wait between two streamed chunks. The request layer enforces it, so a stalled stream fails on every runtime, including Bun, where the HTTP dispatcher is inert; Node additionally gets the undici body timeout. `0` disables the watchdog; unset starts no watchdog and keeps the runtime default | Integer between 0 and 2147483647; invalid values fail the request |
| `KIMI_CODE_NO_AUTO_UPDATE` | Fully disable the update preflight: no check, background install, or prompt. Legacy alias `KIMI_CLI_NO_AUTO_UPDATE` also honored | Truthy: `1`/`true`/`yes`/`on` |
| `KIMI_CODE_CLIPBOARD_OSC52` | Also copy through your terminal (OSC 52); try it when copying does not work over a remote connection. In tmux, also add `set -g set-clipboard on` | `1` to enable |
| `KIMI_CODE_TUI_ANIMATION_FPS` | Frame rate of the shimmer on in-progress titles in the terminal UI | Integer from `1` to `60`; invalid values are ignored with a notice at startup |
| `KIMI_CODE_UPDATE_CHANNEL` | Release channel the update preflight and `kimi upgrade` follow: `stable` or `canary`. Unset follows the channel of the installed build, so a canary build keeps updating from canary; an unusable value warns and keeps the installed channel | `stable` or `canary` |
| `KIMI_DISABLE_CRON` | Disable the scheduled-task tool (`CronCreate` rejects new schedules; existing tasks do not fire) | `1` to disable |
| `KIMI_CRON_DEBUG` | Write cron scheduler diagnostics to stderr | `1` enables |
| `KIMI_CRON_NO_JITTER` | Turn off the anti-congestion jitter on scheduled fire times | `1` disables |
| `KIMI_CRON_NO_STALE` | Stop marking repeated tasks stale, so they do not expire after 7 days | `1` disables staleness |
| `KIMI_CRON_MANUAL_TICK` | Drive the scheduler from an external tick instead of its own timer | `1` enables |
| `KIMI_CRON_CLOCK` | Replace the scheduler's wall clock; `system` (default) uses the real clock, `file:<path>` reads a Unix millisecond timestamp from the first line of a file | `system` or `file:<path>`; other values fall back to the system clock |
| `KIMI_CRON_POLL_INTERVAL_MS` | Scheduler poll interval (ms, default `1000`); `null` or `0` turns polling off | Non-negative integer or `null`; invalid values are ignored |
| `KIMI_CODE_DANGEROUS_COMMAND_GUARD` | Toggle the built-in dangerous-command policy; higher priority than `[permission] dangerous_command_guard` in `config.toml` (default `true`) | `true` or `false`; other values are ignored |
| `KIMI_CODE_SEARCH_SYNC_SESSION_CAP` | Maximum sessions written to the search index per sync pass; higher priority than `[database] search_sync_session_cap` (default `500`) | Integer; invalid values are ignored |
| `KIMI_CODE_SEARCH_SYNC_DEBOUNCE_MS` | Debounce before a pending search-index sync starts (ms); higher priority than `[database] search_sync_debounce_ms` (default `2000`) | Integer; invalid values are ignored |
| `KIMI_LLM_REQUEST_BYTE_BUDGET` | Byte budget for a single LLM request body; higher priority than `[llm_requester] request_byte_budget` (default `33554432`, i.e. 32 MB) | Positive integer; invalid values are ignored |
| `KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS` | Provider model catalog refresh interval (ms); higher priority than `[model_catalog] refresh_interval_ms` (default `21600000`, i.e. 6 hours); `0` turns scheduled refresh off. Read by the server process (`kimi web`) | Non-negative number; invalid values fall back to the config or default |
| `KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START` | Whether to refresh the provider model catalog at startup; higher priority than `[model_catalog] refresh_on_start` (on by default). Read by the server process (`kimi web`) | `1`, `true` or `yes` enables; other values disable |

The `KIMI_CODE_INFINITE_RETRY`, `KIMI_CODE_IDENTITY_*`, and `KIMI_CODE_BUILTIN_PRODUCT_SKILLS` variables are read by the `agent-core-v2` engine.

## Diagnostic logs

These variables control log level and file rotation, read once at process startup:

| Variable | Purpose | Default |
| --- | --- | --- |
| `KIMI_LOG_LEVEL` | Log level: `off`, `error`, `warn`, `info`, `debug` | `info` |
| `KIMI_LOG_GLOBAL_MAX_BYTES` | Maximum bytes per global log file | `6291456` (6 MB) |
| `KIMI_LOG_GLOBAL_FILES` | Number of global log files to retain | `5` |
| `KIMI_LOG_SESSION_MAX_BYTES` | Maximum bytes per session log file | `5242880` (5 MB) |
| `KIMI_LOG_SESSION_FILES` | Number of session log files to retain | `3` |

While the interactive TUI is running, unexpected background diagnostic output is kept out of the rendered screen and captured in the diagnostic log when logging is enabled. Background warnings and errors update a single notice; if the log cannot be written, the notice reports that the diagnostic log is unavailable.

## System environment variables

The CLI also reads several standard system variables to detect the runtime environment; it does not modify them:

- `HOME`: used to resolve the default data path
- `VISUAL`, `EDITOR`: external editor command (`VISUAL` takes precedence)
- `PATH`: used to locate dependencies such as `rg`, `fd`, `fdfind`, and `git`; on Windows, Git Bash detection checks each `git.exe` found on `PATH`, including package-manager shims such as Scoop
- `NO_COLOR`, `FORCE_COLOR`: control color output (following the [no-color.org](https://no-color.org) convention)
- `CI`: when non-empty and not `"0"`, disables theme detection and falls back to the dark theme
- `TERM_PROGRAM`, `TERM`, `TMUX`: detect terminal features and notification support
- `DISPLAY`, `WAYLAND_DISPLAY`, `XDG_SESSION_TYPE`: detect Linux graphical sessions (for clipboard and image features)
- `WSL_DISTRO_NAME`, `WSLENV`: detect WSL for the clipboard PowerShell bridge
- `LOCALAPPDATA`: used on Windows as a fallback when probing for the Git Bash installation path

## HTTP proxy

Kimi Code honors the standard proxy environment variables for all outbound traffic: model API calls, MCP servers, web tools, telemetry, sign-in, and update checks:

- `HTTP_PROXY` / `http_proxy`: proxy for `http://` requests
- `HTTPS_PROXY` / `https_proxy`: proxy for `https://` requests
- `ALL_PROXY` / `all_proxy`: fallback proxy used when the scheme-specific variable is unset; this is where a SOCKS proxy is usually set
- `NO_PROXY` / `no_proxy`: comma-separated hosts that bypass the proxy

### Proxy types and precedence

Both HTTP(S) and SOCKS proxies are supported. A SOCKS proxy is recognized by its scheme: `socks5://`, `socks5h://`, `socks4://`, or `socks://` (an alias for `socks5://`). It is typically set via `ALL_PROXY` (the form used by tools like Clash and V2RayN). An HTTP(S) proxy takes precedence over `ALL_PROXY` for HTTP/HTTPS traffic.

### Activation conditions and loopback addresses

The proxy is applied only when one of these variables is set; otherwise connections are made directly. Loopback hosts (`localhost`, `127.0.0.1`, `::1`) always bypass the proxy, so a local server such as a localhost MCP server keeps working when a proxy is configured. Add your own internal hosts to `NO_PROXY` to exempt them too.

### MCP child processes

Stdio MCP servers that run as Node child processes honor `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` automatically when the child's Node version supports `NODE_USE_ENV_PROXY` (Node ≥ 22.21 or ≥ 24.5); SOCKS proxying applies to Kimi Code's own traffic only.

## Next steps

- [Config overrides](./overrides.md) — how environment variables, CLI options, and the config file interact by priority
- [Data locations](./data-locations.md) — directory structure affected by `KIMI_CODE_HOME`
- [Providers and models](./providers.md) — full connection examples per provider type
