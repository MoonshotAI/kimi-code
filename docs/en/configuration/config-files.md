# Configuration files

Kimi Code CLI writes all long-term preferences into TOML (plain-text configuration) files under `~/.kimi-code/`: runtime settings live in `config.toml`, and terminal-UI preferences live in a companion `tui.toml`.

## Config file location

The CLI reads configuration from `~/.kimi-code/config.toml`, created automatically on first run. To relocate the data directory, override it with the `KIMI_CODE_HOME` environment variable:

```sh
export KIMI_CODE_HOME=/path/to/kimi-home
```

The config file path then becomes `$KIMI_CODE_HOME/config.toml`. Regardless of where the directory lives, the file name is always `config.toml`.

::: tip
TOML field names always use snake_case, for example `default_model` and `max_context_size`. If a key contains `.`, you must quote it (for example `[models."gpt-4.1"]`); otherwise TOML treats `.` as a nested table separator.
:::

## Complete example

The following example covers the most commonly used configuration fields. You can copy it and adjust as needed:

```toml
default_model = "kimi-code/k3"
default_permission_mode = "manual"
default_plan_mode = false
merge_all_available_skills = true
telemetry = true

[providers."managed:kimi-code"]
type = "kimi"
base_url = "https://api.kimi.com/coding/v1"
api_key = ""

[models."kimi-code/k3"]
provider = "managed:kimi-code"
model = "k3"
max_context_size = 1048576
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]
display_name = "K3"
support_efforts = [ "low", "high", "max" ]
default_effort = "max"

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
max_context_size = 262144
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]

[models."kimi-code/kimi-for-coding-highspeed"]
provider = "managed:kimi-code"
model = "kimi-for-coding-highspeed"
max_context_size = 262144
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]

[thinking]
enabled = true
effort = "high"
keep = "all"

[loop_control]
max_attempts_per_step = 10
reserved_context_size = 50000

[task]
max_running_tasks = 4
keep_alive_on_exit = false

[services.moonshot_search]
base_url = "https://api.kimi.com/coding/v1/search"
api_key = ""

[services.moonshot_fetch]
base_url = "https://api.kimi.com/coding/v1/fetch"
api_key = ""

[[permission.rules]]
decision = "allow"
pattern = "Read"

[[permission.rules]]
decision = "deny"
pattern = "Bash(rm -rf*)"

[[hooks]]
event = "PreToolUse"
matcher = "Bash"
command = "bun ~/.kimi-code/hooks/check-bash.mjs"
timeout = 5
```

## Top-level fields

Fields in the config file fall into two categories: **top-level scalars** that directly control default behavior, and **nested tables** (`providers`, `models`, `thinking`, etc.) that each have their own structure, described individually in the sections below.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `default_model` | `string` | — | Default model alias; must be defined in `models` |
| `default_permission_mode` | `string` | `manual` | Default permission mode for new sessions: `manual`, `yolo`, or `auto`. See [the three permission modes](../guides/interaction.md#the-three-permission-modes) |
| `default_plan_mode` | `boolean` | `false` | Whether new sessions start in [Plan mode](../guides/interaction.md#plan-mode) by default. Not applied in non-interactive mode (`kimi -p`) |
| `merge_all_available_skills` | `boolean` | `true` | Whether to merge Agent Skills from all available directories |
| `extra_skill_dirs` | `array<string>` | — | Extra skill search directories, layered on top of the default directories |
| `extra_agent_dirs` | `array<string>` | — | Extra custom agent search directories, layered on top of the default directories |
| `builtin_product_skills` | `boolean` | `true` | Whether the built-in skills that document Kimi Code itself are offered to the model |
| `telemetry` | `boolean` | `true` | Whether anonymous telemetry is enabled; disabled only when explicitly set to `false` |
| `auto_session_title` | `boolean` | `true` | Whether clients may automatically generate session titles; disabled only when explicitly set to `false` |
| `disable_feedback_survey` | `boolean` | `false` | Turn off the occasional session rating prompt in the CLI and the desktop app |
| [`providers`](#providers) | `table` | `{}` | API provider table |
| [`models`](#models) | `table` | — | Model alias table |
| [`secondary_model`](#secondary-model) | `table` | — | Subagent model pool and default binding |
| [`advisor`](#advisor) | `table` | — | Advisor Mode configuration (second-opinion reviewer model) |
| [`prompt_optimizer`](#prompt-optimizer) | `table` | — | The Ctrl+P rewrite: thinking effort and time budget |
| [`thinking`](#thinking) | `table` | — | Default parameters for Thinking mode |
| [`loop_control`](#loop-control) | `table` | — | Agent loop control parameters |
| [`token_counting`](#token-counting) | `table` | — | Which context token count is reported externally |
| [`task`](#task) | `table` | — | Background task runtime parameters (legacy name: `[background]`) |
| [`subagent`](#subagent) | `table` | — | `Agent` subagent runtime parameters |
| [`subagent_backend`](#subagent-backend) | `table` | — | Experimental external subagent backends |
| [`swarm`](#swarm) | `table` | — | `AgentSwarm` subagent runtime parameters |
| [`mcp`](#mcp) | `table` | — | Global MCP connection and tool-call timeouts |
| [`tools`](#tools) | `table` | — | Global tool switch |
| [`image`](#image) | `table` | — | Image compression parameters |
| [`read`](#read) | `table` | — | `Read` tool character budgets |
| [`database`](#database) | `table` | — | Embedded storage engines behind session indexing and search |
| [`watch`](#watch) | `table` | — | Filesystem watchers for config and workspace files |
| [`llm_requester`](#llm-requester) | `table` | — | Byte budget for a single LLM request body |
| [`model_catalog`](#model-catalog) | `table` | — | Provider-model catalog refresh schedule |
| [`model_overrides`](#model-overrides) | `table` | — | Default sampling and completion limits applied to every request |
| [`operationLog`](#operationlog) | `table` | — | Operation Log retention limits |
| [`experimental`](#experimental) | `table` | — | Persistent overrides for experimental-feature flags |
| [`services`](#services) | `table` | — | Built-in external service configuration |
| [`github`](#github) | `table` | — | Built-in GitHub tools |
| [`github_proxy`](#github_proxy) | `table` | — | Proxy and mirror acceleration scoped to GitHub traffic |
| [`permission`](#permission) | `table` | — | Initial permission rules |
| [`environments`](#environments) | `table` | — | Remote environment declarations |
| [`hooks`](../customization/hooks.md) | `array<table>` | — | Lifecycle hooks |
| [`identity`](#identity) | `table` | — | Custom agent identity |

## `providers`

Each entry in the `providers` table defines an API provider, keyed by a unique name. The CLI reads credentials only from here. It does **not** fall back to shell environment variables automatically: running `export KIMI_API_KEY` in the terminal does not give any provider its key; you must write it explicitly in the config file, or point `api_key_env` at a variable name yourself (see [Config overrides](./overrides.md#provider-credentials)).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `type` | `string` | Yes | Provider type: `kimi`, `anthropic`, `openai`, `openai_responses`, `bedrock`, `google-genai`, `vertexai` |
| `display_name` | `string` | No | Name shown in the desktop app, Web, TUI and VS Code; the key is shown when unset. Renaming a provider in the desktop settings changes only this name, so the key and the model aliases stay the same |
| `model_source` | `string` | No | Where the provider's model list comes from: `static`, `discover`, or `oauth-catalog`. Written by the CLI when the provider is added; you rarely set it by hand |
| `api_key` | `string` | No | API key, written in plain text in the config file |
| `api_key_env` | `string` | No | Name of a shell environment variable to read the API key from instead of storing it in the config file; re-read on every request. Mutually exclusive with `api_key` and `oauth`; an unset or empty variable fails the request with an error naming the variable |
| `base_url` | `string` | No | API base URL |
| `search_url` | `string` | No | Optional `WebSearch` endpoint URL for models under this provider (authenticated with this provider's credential) |
| `feedback_url` | `string` | No | Optional `/feedback` endpoint URL for models under this provider (authenticated with this provider's credential) |
| `default_model` | `string` | No | Model alias this provider selects by default. Written by the CLI when the provider is added |
| `oauth` | `table` | No | OAuth credential reference (`storage`, `key`, and an optional `oauth_host`); injected automatically by the login flow, so you normally never write this by hand |
| `env` | `table<string, string>` | No | Fallback source for provider credentials; see the `env` sub-table |
| `custom_headers` | `table<string, string>` | No | Custom HTTP headers attached to each request |
| `tool_message_conversion` | `string` | No | Wire format for tool results: `extract_text` flattens the tool result to plain text, `keep_parts` keeps structured content blocks. The protocol picks the default (`openai_responses` sends structured blocks, `openai` sends plain text); set this when the upstream only accepts one of the two shapes |
| `source` | `table` | No | Bookkeeping for providers imported from a custom registry (registry URL and so on), written by the CLI; not meant to be edited by hand |

**`env` sub-table**: You can write provider-conventional key names (such as `KIMI_API_KEY`) inside `[providers.<name>.env]` as a fallback source for `api_key` / `base_url`. This sub-table is **read only from the config file** and does not modify the shell environment:

```toml
[providers.kimi.env]
KIMI_API_KEY = "sk-xxx"
KIMI_BASE_URL = "https://api.moonshot.ai/v1"
```

Priority: `api_key` or `api_key_env` (mutually exclusive alternatives — set exactly one) > `env` sub-table key (only when neither is present) > if all are absent, startup fails with an error. During a `/models` refresh, a provider whose declared variable is unset or empty is reported as failed without affecting other providers.

## `models`

Each entry in the `models` table defines a model alias (the name used in `default_model` or the `-m` flag), keyed by a unique name.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `provider_id` | `string` | No | Provider id this model belongs to; an alternative to `provider`, written by catalog imports |
| `provider` | `string` | Yes | Name of the provider to use; must be defined in `providers` |
| `model` | `string` | Yes | Model identifier sent to the server when calling the API |
| `name` | `string` | No | Model name sent on the wire; falls back to `model` |
| `aliases` | `array<string>` | No | Extra names that also resolve to this entry |
| `api_key` | `string` | No | Per-model API key, overriding the provider's; mutually exclusive with `oauth` |
| `oauth` | `table` | No | Per-model OAuth credential reference, same structure as `providers.*.oauth` |
| `protocol` | `string` | No | Protocol spoken to the endpoint: `anthropic`, `openai`, `openai_responses`, `google-genai`, or `antigravity`. Required when the model declares no `provider` |
| `max_context_size` | `integer` | Yes | Maximum context length in tokens; must be at least 1 |
| `max_input_size` | `integer` | No | Declared per-request input limit; compaction, context-overflow checks, and usage ratios prefer it, completion budgeting keeps the total window |
| `max_output_size` | `integer` | No | Per-request output token cap (maps to `max_tokens`); every protocol encodes it as the single-request output ceiling |
| `capabilities` | `array<string>` | No | Capability tags added explicitly: `thinking`, `always_thinking`, `image_in`, `video_in`, `audio_in`, `tool_use`, `dynamically_loaded_tools`; only ever added, never removed |
| `support_efforts` | `array<string>` | No | Thinking effort levels the model accepts; unsupported values fall back to `default_effort`, out-of-list values fail; managed refreshes may rewrite it (pin via overrides) |
| `default_effort` | `string` | No | Default thinking effort for the model; managed and open-platform refreshes may rewrite it. Pin via [model overrides](#model-overrides) |
| `off_effort` | `string` | No | Effort value sent on the wire to disable thinking (e.g. `none` for xai grok); the only way to actually stop reasoning on models that reason by default |
| `upgrade` | `object` | No | Custom-registry upgrade declaration (`model`, `migration_markdown`, and optional `retirement_at`); managed refreshes rewrite it |
| `base_url` | `string` | No | Per-model endpoint override (written by catalog imports); takes precedence over the provider's `base_url`, only effective together with `protocol` |
| `display_name` | `string` | No | Name shown in the UI; falls back to `model` when unset |
| `reasoning_key` | `string` | No | `openai` provider only; set when the gateway returns reasoning content under a non-standard field name (`reasoning_content` and friends are auto-detected) |
| `adaptive_thinking` | `boolean` | No | `anthropic` provider only; force adaptive thinking on or off, omit to infer from the model name (Claude ≥ 4.6 uses adaptive) |
| `beta_api` | `boolean` | No | `anthropic` protocol only; route requests to the beta Messages API base URL. Set automatically when preserved thinking is in play |

When an alias contains `.`, use a quoted key:

```toml
[models."gpt-4.1"]
provider = "openai"
model = "gpt-4.1"
max_context_size = 1047576
```

### Model overrides

Use `[models."<alias>".overrides]` for user overrides that must survive provider-model refreshes. Environment consumers read the effective value: the override when present, otherwise the top-level field.

```toml
[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
max_context_size = 262144

[models."kimi-code/kimi-for-coding".overrides]
max_context_size = 131072
display_name = "Kimi for Coding (custom)"
```

`[models."<alias>".overrides]` accepts ordinary model fields such as `max_context_size`, `max_input_size`, `max_output_size`, `capabilities`, `display_name`, `reasoning_key`, `adaptive_thinking`, `support_efforts`, `default_effort`, and `off_effort`. It does not accept identity / routing fields (`provider`, `model`, `protocol`, `beta_api`, and `base_url`) or registry-managed `upgrade` metadata.

You can also switch models temporarily without touching the config file: setting `KIMI_MODEL_*` environment variables synthesizes a temporary provider in memory that does not persist after restart. See [Define a model from environment variables](./env-vars.md#define-a-model-from-environment-variables-kimi-model).

## `secondary_model`

Subagents inherit the model the main agent is running by default. The `[secondary_model]` section makes this configurable: it offers subagents a pool of candidate models plus a default binding. Typically that is a cheaper model for subtasks that do not need the main model's capability.

### Subagent model pool

The pool is always available and needs no opt-in; with no `[secondary_model]` keys configured, subagents simply inherit the caller's model.

The minimal configuration is one line. A lone `default_model` is a pool with a single entry:

```toml
[secondary_model]
default_model = "kimi-code/kimi-for-coding-highspeed"
```

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `default_model` | `string` | — | The default model for subagents |
| `model` | `string` | — | Legacy alias for `default_model`, read as a fallback when `default_model` is unset |
| `models` | `table<string, string>` | — | Subagent model pool; each key is the alias of a configured [`[models]`](#models) entry, each value a selection hint |
| `default_effort` | `string` | — | The thinking effort every spawned subagent binds with; outranks the bound model entry's own `default_effort` |

The section is shared with the legacy engine, whose `[secondary_model]` recipe reads `model` as the pointer and treats every other model field (`max_context_size`, `max_input_size`, `max_output_size`, `capabilities`, `display_name`, `reasoning_key`, `adaptive_thinking`, `support_efforts`, `off_effort`) as a subagent-only patch. The v2 engine accepts those fields but does not apply them; only the keys above take effect.

Constraints between the fields:

- `default_model`: required when a `models` table is configured, and must be one of its keys.
- `models`: values may be Chinese or English; an empty string lists the alias with no hint.
- `default_effort` is section-wide: every spawn binds it regardless of the chosen pool entry. For per-entry efforts, leave it unset and use model variants (see below).

Pool aliases reference the current `[models]` table: if a provider is later deleted or logged out, or its refreshed model list no longer contains an alias, session startup fails with a configuration error naming the broken alias. Fix or remove the entry to recover. The `[secondary_model]` section itself is never rewritten automatically.

In the interactive TUI, the [`/secondary-model`](../reference/slash-commands.md) command (alias `/subagent-model`) opens a model selector: the choice is written to `default_model` (when a models table exists and the picked alias is not in it, an entry with an empty description is added), and newly spawned subagents pick up the new default immediately, no session restart needed.

When `[secondary_model]` is configured, subagents only run on models listed in the pool. A lone `default_model` (or a `models` table with a single entry) pins every subagent to that model, except Tower reviewers: they inherit Tower's current model by default, and passing the pool alias explicitly keeps the pool model. A pool with two or more entries lets the main agent choose per spawn via the `model` parameter on `Agent`, `AgentSwarm`, and `TowerSpawn`: the available models (with the default marked `[default]`) are injected into context via a system reminder, keeping tool definitions static when `[secondary_model]` changes mid-session. Pool keys can only reference configured [`[models]`](#models) entries. The `kimi-code/*` aliases below are provisioned by `/login`:

```toml
[secondary_model]
default_model = "kimi-code/kimi-for-coding-highspeed"
[secondary_model.models]
"kimi-code/k3" = "Pick this for hard problems. Strong at complex reasoning, algorithm design, deep debugging, math, and systematic challenges."
"kimi-code/kimi-for-coding-highspeed" = "Fast but priced higher. Good for latency-sensitive tasks: daily refactoring, code explanation, small edits, and summaries."
"kimi-code/kimi-for-coding" = "A balanced coding workhorse. Good for most feature development and code-change tasks."
```

A spawn resolves the subagent's model in this order:

1. An explicit `model` passed in the tool call
2. `default_model`

Rules for the `model` parameter:

- When `[secondary_model]` is configured, it accepts pool aliases only. The main agent's own model is not an implicit choice: to let it run hard subtasks on the main model, list that model's alias in the pool explicitly.
- When neither `default_model` nor `models` is configured, subagents inherit the caller's model and thinking, no model list is announced, and passing any `model` is rejected.
- Binding a pool alias does not inherit the caller's thinking effort, even when the alias is the caller's own model. The section's `default_effort` wins when set. Otherwise, `[thinking].enabled = false` keeps Thinking off; when Thinking is enabled, resolution continues with the bound model entry's `default_effort`, the global `[thinking].effort`, then the middle of the bound model's `support_efforts`.
- Any value outside the available subagent models fails the spawn with an error listing the available choices. Passing `model` when resuming an existing subagent (or calling `AgentSwarm` without `items`) also fails with an error.

The former `force` key has been removed: a lone `default_model` already pins every subagent to one model. A configuration that still sets `force` loads with a warning and the key is ignored.

### Different thinking efforts per pool entry

Binding a pool alias lands the subagent on the bound model's default effort. You can exploit this by registering a "variant" entry for the same underlying model, so the main agent picks the thinking level together with the alias:

1. Register a second entry for the same underlying model in [`[models]`](#models), overriding only `default_effort` via [`[models."<alias>".overrides]`](#model-overrides).
2. List both the original alias and the variant alias in the pool.

```toml
# "kimi-code/k3" is provisioned by /login (default: high); this registers a max-effort variant of the same model
[models.k3-max]
provider = "managed:kimi-code"
model = "k3"
max_context_size = 1048576
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]
support_efforts = [ "low", "high", "max" ]

[models.k3-max.overrides]
default_effort = "max"

[secondary_model]
default_model = "kimi-code/k3"
[secondary_model.models]
"kimi-code/k3" = "Default high effort. Good for most implementation, analysis, and multi-turn interaction tasks."
k3-max = "The same model at max thinking effort. Good for the hardest subtasks."
```

Two prerequisites:

- The underlying model must declare `support_efforts` (under `managed:kimi-code` only the k3 family currently declares effort levels).
- The variant is a standalone entry and does not inherit fields from the entry it points at: copy `capabilities`, `support_efforts`, and the other metadata over in full, otherwise `default_effort` has no effect (it must be a member of `support_efforts`).

Note the asymmetry between the main agent and pool-bound subagents: for the main agent, a configured global `[thinking].effort` overrides the variant's `default_effort`; for subagents the variant's `default_effort` wins over the global value, and only `[secondary_model].default_effort` outranks it. Value and fallback rules follow the [`[models]` entry's `default_effort`](#models).

::: warning Note
Configuration errors fail loudly instead of falling back silently. Session creation, resume, and fork all fail at startup when:

- `default_model` is missing, is not a pool key, or a pool key does not resolve to a configured [`[models]`](#models) entry.
:::

## `advisor`

`advisor` configures Advisor Mode, letting the main agent call the zero-parameter `advisor` tool to consult an independent reviewer model at hard stops and before delivering a final answer. When disabled or when `model` is unset (or unavailable), the `advisor` tool is not exposed and never falls back silently to the main model. In the interactive TUI, [`/advisor`](../reference/slash-commands.md) opens a model selector or toggles `on` / `off` / `status`.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `false` | Whether Advisor Mode is active (requires a valid `model` alias) |
| `model` | `string` | — | Model alias from [`[models]`](#models) used for advisor consultations |
| `effort` | `string` | — | Thinking effort for advisor requests (`off` / `low` / `medium` / `high` / `xhigh` / `max`); defaults to the advisor model's default effort |
| `timeout_ms` | `integer` | `300000` | Single-consultation deadline in milliseconds |

## `prompt_optimizer`

`prompt_optimizer` configures the Ctrl+P prompt rewrite: the thinking effort of the throwaway agent that does the rewriting, and how long the whole rewrite may take. An out-of-the-box install sets neither and the rewrite follows the main agent.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `effort` | `string` | — | Thinking effort for the rewrite: `off` / `low` / `medium` / `high` / `xhigh` / `max`, as the current model supports. Unset means the rewrite runs at the main agent's current level; set it to pin the rewrite's reasoning independently of what the session is doing |
| `timeout_ms` | `integer` | `180000` | Whole-rewrite deadline in milliseconds. The rewrite is one or two full model round-trips, so a slow endpoint or a long draft can outgrow the default; raise it rather than retrying |

`/settings` → Prompt optimizer edits both fields; a timed-out rewrite also offers "retry with more time" in place, which re-runs once with a five-minute budget without touching this file.

## `thinking`

`thinking` sets the global default behavior for Thinking mode.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Whether Thinking is enabled by default for new sessions; set to `false` to force Thinking off |
| `effort` | `string` | — | Thinking effort: `low` / `medium` / `high` / `xhigh` / `max`; falls back to the model default when not in its supported list |
| `forced_effort` | `string` | — | Force a thinking effort for this session, overriding `effort` and bypassing the model's declared `support_efforts`; `kimi` provider only. Overridden by `KIMI_MODEL_THINKING_EFFORT` |
| `keep` | `string` | `"all"` | Preserved Thinking passthrough: `kimi` sends it as `thinking.keep`, `anthropic` as a `clear_thinking_20251015` edit (routes to the beta Messages API). An off-value disables it; overridden by `KIMI_MODEL_THINKING_KEEP`; injected only while Thinking is on |

<details><summary>Deprecated fields</summary>

| Field | Deprecated in | Description |
| --- | --- | --- |
| `default_thinking` | 0.21.0 | Top-level boolean, replaced by `[thinking] enabled`. Migrate `default_thinking = true` to `enabled = true`, and `default_thinking = false` to `enabled = false`. |
| `thinking.mode` | 0.21.0 | One of `auto` / `on` / `off`, replaced by `[thinking] enabled`. `mode = "off"` becomes `enabled = false`; `mode = "on"` and `mode = "auto"` are equivalent to `enabled = true` (the default) and can be removed. |
| `loop_control.max_retries_per_step` | 0.32.0 | Replaced by `loop_control.max_attempts_per_step` (the value was always a total-attempt limit, including the first try). The old key is ignored and reports a warning on startup; rename it in `config.toml`. |
| `loop_control.max_steps_per_run` | 0.32.0 | Replaced by `loop_control.max_steps_per_turn`. The old key is ignored and reports a warning on startup; rename it in `config.toml`. |

</details>

## `loop_control`

`loop_control` governs the step count limit, the per-step attempt limit, and the thresholds and attempt limit for automatic context compaction in the Agent execution loop.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `max_steps_per_turn` | `integer` | — | Maximum steps per turn; unset or `0` means unlimited |
| `max_attempts_per_step` | `integer` | `10` | Maximum total attempts for a failing step, including the initial attempt |
| `max_ralph_iterations` | `integer` | — | Accepted by the schema but not consumed by the v2 engine; `-1` means unlimited |
| `reserved_context_size` | `integer` | — | Number of tokens reserved for model output; automatic compaction is triggered when the remaining context window falls below this value |
| `compaction_trigger_ratio` | `number` | `0.85` | Fraction of the context window at which automatic compaction triggers; must be between `0.5` and `0.99` |
| `compaction_max_attempts` | `integer` | `5` | Maximum total attempts for a failing compaction request, including the initial attempt |

`max_steps_per_turn` can be overridden by the `KIMI_LOOP_MAX_STEPS_PER_TURN` environment variable, and `max_attempts_per_step` by `KIMI_LOOP_MAX_ATTEMPTS_PER_STEP`; both take higher priority than the config file. The former `KIMI_LOOP_MAX_RETRIES_PER_STEP` variable is deprecated but still honored (with a startup warning) when the new one is unset.

Retries only apply to transient failures: connection errors, timeouts, HTTP 429 rate limits, and 5xx server errors. A 429 caused by an exhausted quota or insufficient account balance is not retried and fails immediately, since it cannot succeed until the account is recharged.

## `token_counting`

`token_counting` selects which context token count is reported externally, the value behind the context-size display. Internal logic (automatic compaction triggers, budgets, and overflow backoff) always uses both provider-reported usage and estimates, regardless of this setting.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `strategy` | `"measured+estimated" \| "measured" \| "estimated"` | `"measured+estimated"` | `measured+estimated` combines measured usage with an estimate of the unmeasured tail; `measured` reports provider usage alone, updated when a request completes; `estimated` is a pure estimate, for providers that do not report usage |

`strategy` can be overridden by the `KIMI_TOKEN_COUNTING_STRATEGY` environment variable, which takes higher priority than `config.toml`.

## `task`

`task` controls the concurrency behavior of background tasks (launched via the `Bash` tool or the `Agent` tool's `run_in_background=true` parameter). `[background]` is the legacy name of this section: it is still accepted, and when both are present their keys are merged with `[task]` winning.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `max_running_tasks` | `integer` | — | Maximum number of background tasks running concurrently |
| `max_settled_tasks` | `integer` | `200` | Maximum number of finished tasks kept in memory per agent. Beyond it the oldest finished task is dropped from the live map: `TaskList`/`TaskOutput` can still answer for its id, but its output preview comes only from the persisted log file |
| `keep_alive_on_exit` | `boolean` | `false` | Whether to keep still-running background tasks when the session closes; in print mode only a fallback when `print_background_mode` is unset (`true` = `drain`) |
| `kill_grace_period_ms` | `integer` | `5000` | Grace period in milliseconds after a task is asked to terminate; still-running tasks are force-stopped when it elapses |
| `bash_auto_background_on_timeout` | `boolean` | `true` | Move a foreground `Bash` command to a background task on timeout instead of killing it; set to `false` to kill timed-out foreground commands instead |
| `bash_task_timeout_s` | `integer` | `600` | Default timeout (seconds) for background `Bash` tasks when the call omits `timeout`; `0` means no timeout. Explicit per-call `timeout` values are unaffected; print mode defaults to `0` |
| `print_background_mode` | `"exit" \| "drain" \| "steer"` | `"steer"` | Print mode only: how pending background tasks are handled when the main agent's turn ends; `"exit"` exits immediately, `"drain"` waits for terminal states without feeding results back, `"steer"` injects completions as synthetic user messages steering new turns until none are pending |
| `print_wait_ceiling_s` | `integer` | `2147483` | Wall-clock ceiling (seconds) for the print-mode wait/steer loop; no effect outside print mode or with `"exit"` |
| `print_max_turns` | `integer` | `100000` | Maximum number of new turns triggered by background-task completions in `"steer"` mode; keeps the steering loop bounded |

For Tower, `max_running_tasks` limits workers and reviewers together. If neither configuration section nor `KIMI_CODE_BACKGROUND_MAX_RUNNING_TASKS` sets a value, Tower uses a default combined limit of 256.

`keep_alive_on_exit` can be overridden by the `KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT` environment variable, `max_running_tasks` by `KIMI_CODE_BACKGROUND_MAX_RUNNING_TASKS`, `bash_task_timeout_s` by `KIMI_CODE_BACKGROUND_BASH_TASK_TIMEOUT_S`, and `print_background_mode`, `print_wait_ceiling_s`, and `print_max_turns` by `KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE`, `KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S`, and `KIMI_CODE_BACKGROUND_PRINT_MAX_TURNS`; all take higher priority than either configuration section.

In print mode (`kimi -p "<prompt>"`), Kimi Code stays alive after the main agent's turn as long as background tasks are still pending: each completion is fed back to the main agent as a synthetic user message, steering it into a new turn (`print_background_mode = "steer"` by default), and the run exits once a turn ends with nothing pending. The loop is bounded by `print_wait_ceiling_s` and `print_max_turns`, both effectively unbounded by default. Background work is never killed by a wall-clock cap in print mode either: background `Bash` tasks default to no timeout (`bash_task_timeout_s = 0`), and subagents run without a timeout (`[subagent] timeout_ms` and `[swarm] timeout_ms` both default to `0` unless explicitly set), so only the model itself stops a task. Set `print_background_mode` to `"drain"` to wait for tasks without feeding results back, or `"exit"` to end the run as soon as the main agent finishes.

## `subagent`

`subagent` controls how subagents spawned by the `Agent` tool run.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `timeout_ms` | `integer` | `7200000` (2 hours) | Maximum wall-clock time (milliseconds) a single `Agent` subagent may run before it is settled as `timed_out`; `0` means no timeout |

`timeout_ms` can be overridden by the `KIMI_SUBAGENT_TIMEOUT_MS` environment variable, which takes higher priority than `config.toml`.

## `subagent_backend`

`subagent_backend` configures the experimental external subagent backends the `Agent` tool can dispatch to instead of spawning an in-process subagent. The feature is off unless the `subagent_backends` flag is enabled (`KIMI_CODE_EXPERIMENTAL_SUBAGENT_BACKENDS=1`, or `[experimental] subagent_backends = true`).

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `claude_code.command` | `string` | `claude` (resolved on `PATH`) | Path to the claude CLI |
| `claude_code.model` | `string` | — | Model to run Claude Code with; defaults to the CLI's own |
| `codex.command` | `string` | `codex` (resolved on `PATH`) | Path to the codex CLI |
| `codex.model` | `string` | — | Model to run Codex with; defaults to the CLI's own |
| `acp.command` | `string` | — | **Required** for the `acp` backend: the command that starts the ACP server |
| `acp.args` | `array<string>` | — | Extra arguments passed to the ACP server command |
| `acp.env` | `object` | — | Extra environment variables merged into the ACP server process |

Selecting a backend that has no `command` configured is an error. A subagent dispatched to an external backend runs as a separate process outside the tool boundary, so `[sandbox]` refuses it outright unless `mode` is `off`.

## `swarm`

`swarm` controls how subagents launched by the `AgentSwarm` tool run, independently of `[subagent]`.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `timeout_ms` | `integer` | `7200000` (2 hours) | Maximum wall-clock time (milliseconds) a single `AgentSwarm` subagent may run; on timeout it is aborted and the aggregated report marks `Subagent timed out.`; `0` means no timeout |

`timeout_ms` can be overridden by the `KIMI_CODE_SWARM_TIMEOUT_MS` environment variable, which takes higher priority than `config.toml`.

## `mcp`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `startup_timeout_ms` | `integer` | `30000` (30 seconds) | Global default connection (startup + tool discovery) timeout in milliseconds for all MCP servers; a per-server `startupTimeoutMs` in `mcp.json` wins |
| `startup_wait_ms` | `integer` | `2000` (2 seconds) | How long session initialization waits in milliseconds for initial MCP discovery before starting with the tools already available; pending servers keep connecting in the background without being terminated. `0` skips the wait; accepts `0` to `2147483647` |
| `tool_timeout_ms` | `integer` | `60000` (60 seconds) | Global default single tool-call timeout in milliseconds for all MCP servers; a per-server `toolTimeoutMs` in `mcp.json` wins |
| `default_deferred` | `boolean` | `true` | Global default for [loading tools on demand](../customization/mcp.md#loading-tools-on-demand): every MCP server's tools load on demand unless the server sets `deferred: false` in `mcp.json`, which always wins |
| `auto_defer_tool_threshold` | `integer` | `24` | Automatically defer MCP servers with at least this many enabled tools unless the server sets an explicit `deferred` value; `0` disables auto-defer |
| `compact_tool_schemas` | `boolean` | `false` | Trim MCP parameter descriptions to their first sentence and drop schema titles and examples before tools enter the prompt; parameter types, required fields, enums, and constraints are preserved |
| `reconnect_initial_delay_ms` | `integer` | `5000` (5 seconds) | Initial delay in milliseconds before the first automatic reconnect attempt for an MCP server that is retrying a connection; the delay doubles after each failed attempt and starts over from this value only after a connection stays up for 60 seconds |
| `reconnect_max_delay_ms` | `integer` | `300000` (5 minutes) | Cap in milliseconds for the automatic reconnect backoff delay of MCP servers |

`startup_timeout_ms`, `startup_wait_ms`, `tool_timeout_ms`, and `auto_defer_tool_threshold` can be overridden by the `KIMI_MCP_STARTUP_TIMEOUT_MS`, `KIMI_MCP_STARTUP_WAIT_MS`, `KIMI_MCP_TOOL_TIMEOUT_MS`, and `KIMI_MCP_AUTO_DEFER_TOOL_THRESHOLD` environment variables respectively, which take higher priority than `config.toml`. See [MCP](../customization/mcp.md) for the full MCP server configuration.

`reconnect_initial_delay_ms` and `reconnect_max_delay_ms` can likewise be overridden by the `KIMI_MCP_RECONNECT_INITIAL_DELAY_MS` and `KIMI_MCP_RECONNECT_MAX_DELAY_MS` environment variables. Automatic reconnect applies to HTTP/SSE startup failures and to unexpected drops of established connections; stdio servers that fail their initial startup stay `failed` until manually reconnected. See [MCP](../customization/mcp.md).

## `identity`

Customizes how the agent identifies itself. Leave it unset and nothing changes.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | `string` | — | Display name the agent calls itself in the system prompt (fills the `${product_name}` slot, including in your own `SYSTEM.md` and agent files) |
| `slug` | `string` | derived from `name` | Machine identifier in protocol fields (`User-Agent` product token, MCP client name); derived from `name` when omitted: lowercased, non-alphanumeric runs folded to `-` |

```toml
[identity]
name = "Acme Dev Agent"
slug = "acme-dev"        # optional
```

Both fields can be set through the `KIMI_CODE_IDENTITY_NAME` and `KIMI_CODE_IDENTITY_SLUG` environment variables, which take higher priority than `config.toml` and are never written back to it, making them convenient for containers and CI, where writing a config file is awkward.

A name that contains no ASCII letters or digits (for example a purely Chinese name) leaves nothing to derive a slug from and falls back to `agent`; write `slug` explicitly if you need a specific protocol token.

The identity is resolved once at startup and holds for the life of the process: it is announced to MCP servers and providers when connections are made, so it cannot change midway. Edits to this section take effect on the next start, for new sessions: a resumed session keeps the system prompt it was recorded with, since its past turns already speak under that identity. Likewise, an MCP OAuth authorization keeps the client registration it was granted under; reset that server's authentication to register under the new identity.

This section is read by the `agent-core-v2` engine, which powers every Kimi Code surface.

## `tools`

`tools` is the global tool switch: it applies to every agent in all sessions and intersects with each agent's own `tools` / `disallowedTools` policy.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `array<string>` | — | Global allowlist: when non-empty, only the listed tools are available; omitting the field or setting an empty array imposes no constraint |
| `disabled` | `array<string>` | — | Global denylist, applied after `enabled` |

Name matching follows the same rules as the same-named fields in an agent file: built-in tools match by exact name (such as `Read`), and MCP tools match with globs (such as `mcp__github__*`). Three entry shapes never match anything and are reported with a warning: a wildcard outside an `mcp__` pattern (`enabled = ["*"]` disables every tool, `disabled = ["*"]` disables none), an `mcp__` literal missing the tool segment (`mcp__github`; use `mcp__github__*` for a whole server), and a name no registered or built-in tool has (matching is case-sensitive).

```toml
[tools]
disabled = ["WebSearch", "FetchURL", "mcp__github__*"]
```

::: warning Note
Like the `tools` / `disallowedTools` fields of an agent file, this section shapes the tools shown to the model and is enforced again before execution. [Permission rules](#permission) remain a separate control for operations that require approval.
:::

## `read`

`read` controls the character limits for the [`Read` tool](../reference/tools.md). The limit includes file content, line numbers, and the status block; it does not impose a separate line-count or UTF-8 byte limit.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `default_max_chars` | `integer` | `100000` | Character budget when the tool call omits `max_chars` |
| `max_chars` | `integer` | `100000` | Maximum character budget a tool call may request |

```toml
[read]
default_max_chars = 100000
max_chars = 100000
```

Both values must be positive integers. A call's `max_chars` overrides the default, but is capped at the configured maximum; the result reports the effective budget. If the configured default exceeds the maximum, the maximum also limits default reads. Each call also stops at about `max_chars` / 4 estimated tokens, counting one token per non-ASCII character and per four ASCII characters, so text with many non-ASCII characters, such as Chinese, returns fewer characters per call. Raise `max_chars` to let a call return more than 100000 characters or about 25000 tokens, and raise `default_max_chars` as well when you want larger documents to be returned in one call without the agent requesting a larger budget.

## `image`

`image` controls how images are compressed before being sent to the model, across every ingestion point (pasted images, `Read` media reads, images in MCP tool results, and so on).

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `max_edge_px` | `integer` | `2000` | Longest-edge ceiling in pixels; larger images scale down proportionally. Raising it preserves more detail at the cost of larger request bodies |
| `read_byte_budget` | `integer` | `262144` (256 KB) | Per-image byte budget for images the model reads for itself (`Read` default media reads); `region` and `full_resolution` read-backs are exempt |

`max_edge_px` can be overridden by the `KIMI_IMAGE_MAX_EDGE_PX` environment variable and `read_byte_budget` by `KIMI_IMAGE_READ_BYTE_BUDGET`; both take higher priority than `config.toml`.

## `lsp`

`lsp` configures the language servers behind the experimental [`lsp` tool](../reference/tools.md). The tool registers only while the `lsp` experimental flag is on; with no server configured for a file's extension, the tool reports how to configure one.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `servers` | `record<string, object>` | — | Language server table keyed by provider id |

Each entry under `servers` accepts:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `command` | `string` | Yes | Command that starts the language server over stdio (resolved on `PATH`) |
| `args` | `array<string>` | No | Extra arguments passed to the command, e.g. `["--stdio"]` |
| `env` | `record<string, string>` | No | Extra environment variables merged into the server process |
| `extensionToLanguage` | `record<string, string>` | Yes | File extension (without dot) to LSP `languageId`, e.g. `{ ts = "typescript" }` |
| `initializationOptions` | `unknown` | No | Arbitrary options forwarded in the initialize request |
| `shutdownTimeoutMs` | `integer` | No | Grace period for the shutdown request before force-killing (default `5000`) |
| `killGraceMs` | `integer` | No | Grace period after SIGTERM before SIGKILL (default `2000`) |
| `initializeTimeoutMs` | `integer` | No | Deadline for the initialize handshake before the server is killed (default `10000`) |
| `cancelGraceMs` | `integer` | No | Grace period after a cancelled request before the server process is killed (default `2000`) |

```toml
[lsp.servers.typescript]
command = "typescript-language-server"
args = ["--stdio"]
extensionToLanguage = { ts = "typescript", tsx = "typescriptreact" }
```

## `database`

`database` controls the embedded storage engines behind session indexing and global search. Session indexing is on by default; the global full-text search index is off by default and, once enabled, scans past sessions in the background and serves `POST /api/v1/search`.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `base` | `boolean` | `true` | Use the minidb-backed read model for session indexing; `false` falls back to reading session metadata directly |
| `global_search` | `boolean` | `false` | Build the global full-text search index and serve `POST /api/v1/search`; when off, no sessions are scanned, no search worker starts, and the search endpoint reports the index as unavailable |
| `search` | `boolean` | `true` | With global search enabled, run the index in a dedicated worker thread; `false` runs it in the server process |
| `search_sync_session_cap` | `integer` | `500` | Maximum number of sessions synced into the search index in one pass; the rest are picked up by a later pass |
| `search_sync_debounce_ms` | `integer` | `2000` | Debounce (milliseconds) before a pending search-index sync runs |

`base` can be overridden by the `KIMI_CODE_PERSISTENCE_MINIDB_READMODEL` environment variable, `global_search` by `KIMI_CODE_GLOBAL_SEARCH`, `search` by `KIMI_CODE_SEARCH_WORKER`, `search_sync_session_cap` by `KIMI_CODE_SEARCH_SYNC_SESSION_CAP`, and `search_sync_debounce_ms` by `KIMI_CODE_SEARCH_SYNC_DEBOUNCE_MS`; all take higher priority than `config.toml`.

## `watch`

`watch` controls filesystem watchers that reload local.toml, AGENTS.md, skills, MCP config, and `config.toml` itself. It defaults to on. Set `enabled` to `false` to start with no watchers; changing the file later will not be picked up until restart.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Attach filesystem watchers; `false` disables every `watch()` for the process |

`enabled` can be overridden by the `KIMI_CODE_WATCH` environment variable, which takes higher priority than `config.toml`.

## `workspace trust`

`workspace` groups workspace-related settings in the user-level `config.toml`. Its `require_trust` field controls whether Kimi Code asks for trust confirmation when an untrusted workspace is opened for the first time; confirmation is required by default.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `require_trust` | `boolean` | `true` | Require trust confirmation when first opening an untrusted workspace; `false` treats every workspace as trusted and skips the startup trust prompt |

```toml
[workspace]
require_trust = false
```

::: warning Note
Disabling the trust requirement loads project-level MCP servers and other trust-gated project configuration without confirmation. Use this setting only when every workspace is already trusted. Permission modes and the `dangerous_command_guard` setting are unchanged, but [project `allow` rules](#permission) loaded from `.kimi-code/local.toml` can suppress tool approval prompts, including sensitive-file and git-control-path guards.
:::

Changes take effect on `/reload`; a running TUI does not show a startup trust prompt retroactively. `KIMI_CODE_TRUST_WORKSPACE=1` remains an independent per-process trust override, and a falsy value does not restore the first-open requirement when `require_trust` is `false`. Existing trust records are preserved and used again if the requirement is re-enabled.

## `sandbox`

`sandbox` confines what agent tools may do to the machine. The mode is read once when an agent starts.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `mode` | `"off" \| "read-only" \| "workspace-write"` | `"off"` | Side-effect policy enforced at the tool-execution boundary |

- `off` — every tool runs as before; the policy hook is not even subscribed.
- `read-only` — only tools that declare no side effects run. Tools that write files or mutate state (Write, Edit, Memory, CronCreate, TaskStop, …) are refused, as are `run_code` and shell tools (Bash, PowerShell, Workflow), because a shell command cannot be proven write-free. MCP and plugin tools that do not declare a side-effect class are refused too (fail closed).
- `workspace-write` — read-only tools run; file-writing tools run only when every write target they declare is inside the workspace root, and out-of-workspace writes are refused. Tools that cannot declare their write targets, shell tools, and `run_code` are refused: confining arbitrary commands would need an OS-level sandbox backend, and none is available yet (fail closed).

```toml
[sandbox]
mode = "read-only"
```

Enforcement is a policy check at the tool boundary, not OS-level isolation. Approval prompts never override a sandbox refusal. Two explicit gaps: a subagent dispatched to an external backend (`[subagent_backend]`) runs as a separate process outside the tool boundary and is refused outright when `mode` is not `off`; and the plan file Kimi Code writes for its own bookkeeping in plan mode is exempt.

## `llm_requester`

`llm_requester` bounds the size of a single LLM request body. When the assembled request exceeds the budget, older content is trimmed before the request is sent.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `request_byte_budget` | `number` | `33554432` (32 MB) | Byte budget for a single request body; must be a positive integer |

`request_byte_budget` can be overridden by the `KIMI_LLM_REQUEST_BYTE_BUDGET` environment variable, which takes higher priority than `config.toml`.

## `model_catalog`

`model_catalog` controls how the provider-model catalog is refreshed. It is read by the server process (`kimi web`).

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `refresh_interval_ms` | `number` | `21600000` (6 hours) | How often to refresh the catalog, in milliseconds; `0` disables the interval refresh |
| `refresh_on_start` | `boolean` | `true` | Whether to refresh the catalog at startup |

Both fields can be overridden by `KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS` and `KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START`, which take higher priority than `config.toml`.

## `model_overrides`

`model_overrides` sets default sampling and completion limits that apply to every model request. A request can still override any of them per call.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `temperature` | `number` | — | Default sampling temperature |
| `top_p` | `number` | — | Default nucleus-sampling probability mass |
| `thinking_keep` | `string` | — | Default thinking-keep behaviour; takes precedence over `[thinking] keep` |
| `max_completion_tokens` | `integer` | — | Caps the completion length of every request |

`thinking_keep` resolves in this order: `model_overrides.thinking_keep`, then `[thinking] keep`, then `all` — and the value is ignored entirely when thinking effort is `off`.

## `experimental`

`experimental` stores persistent overrides for experimental-feature flags, keyed by flag id. Each entry is a boolean that turns the feature on or off for every session; the interactive entry point is the `/experiments` command, also reachable from `/settings`. A key that does not name a registered flag has no effect.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `micro_compaction` | `boolean` | `false` | After a prompt-cache miss, replace old oversized tool results in the outgoing request with a marker so the rebuilt prefix stays small |
| `operation_log` | `boolean` | `false` | Record foreground tool operations in local Git repositories and enable `/operation` plus repository restoration from `/undo`; see [Operation Log](../reference/slash-commands.md#operation-log-experimental) |
| `superagent` | `boolean` | `false` | Run the experimental [SuperAgent mode](../guides/superagent.md) inside `kimi web`; the runtime, its routes, and the `/superagent` command exist only when the flag is on at server startup |

## `superagent`

`superagent` configures the experimental [SuperAgent mode](../guides/superagent.md). The section is read when the runtime starts; changing it requires restarting the server. It takes effect only when `[experimental] superagent = true` (or `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`) is also set.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `workspace_id` | `string` | — | Workspace the runtime attaches to. When unset, the project containing the server's working directory is used, materialized from that directory when no record exists yet; starting does not fall back to another registered project |
| `accept_mode` | `string` | `observe` | `off` admits no inferred candidates, but explicit requests (an allowlisted sender addressing the agent, an explicitly configured admission cell, or an allowlisted sender continuing a participating thread) still pass; `observe` records would-accept candidates without creating tickets; `auto` lets an inferred candidate become a ticket when a rule matches |
| `max_workers` | `integer` | `3` | Maximum worker sessions running at once; a human message may take one extra slot |
| `review_ready` | `boolean` | `false` | When `true`, a `ready` report without a pull request does not complete the ticket; the ticket waits in review until the coordinator accepts it with `SuperAgentAccept`. When `false`, a `ready` report completes the ticket directly |
| `router_model` | `string` | — | Model alias (a key in `[models]`) bound to newly created router sessions; unset uses the default model |
| `worker_model` | `string` | — | Model alias bound to newly created worker sessions; unset uses the default model. The typical pairing is a stronger model for routing and coordination and a faster or cheaper model for execution |
| `poll_interval_ms` | `integer` | `30000` | Source poll cadence, at least `50` |
| `drain_interval_ms` | `integer` | `1000` | Effect-drain cadence, at least `20` |
| `source_stale_ms` | `integer` | `poll_interval_ms` × 3 | A source that has not polled within this window is reported unhealthy; at least `1` |
| `worker_inactive_ms` | `integer` | `900000` | A running worker that produces nothing for this long gets a pending question (`15` minutes); at least `1` |
| `attention_ttl_ms` | `integer` | `86400000` | How long a pending question stays answerable before it expires (`24` hours); at least `1` |
| `inbox_dir` | `string` | the state directory | Directory the local inbox source reads JSON trigger files from |
| `allowed` | `string[]` | `[]` | Actor ids allowed to request work on every source. An empty list removes the allowlist, but an explicitly configured admission cell, and — unless `accept_mode` is `off` — a listed bot or a non-direct follow-up in a participating thread can still originate work |
| `rules` | `table[]` | the built-in `copy` and `bug-report` rules | Proactive rules the model assessment judges; see [`superagent.rules`](#superagent-rules) |

The state directory is `<KIMI_CODE_HOME>/superagent/<workspace-id>/`.

### `superagent.rules`

`[[superagent.rules]]` adds a proactive rule. The assessment receives every enabled rule with the candidate, judges each one exactly once, and reports which rules matched. In `auto` mode a matched rule — together with settled direction and intent evidence — turns an inferred candidate into a ticket.

Without `rules` the two built-in rules apply: `copy` (explicit requests to correct a typo, wording, punctuation or an existing translation) and `bug-report` (a reproducible failure in this repository: reproduce it, find the cause, and prepare a fix or a precise diagnosis). Configuring `[[superagent.rules]]` **replaces** the built-in list; `rules = []` leaves no rules at all, so nothing can match and `auto` does not accept inferred candidates on its own. The default `accept_mode` is `observe`, so the built-in rules only produce would-accept records.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` | — | Rule id: a lowercase slug of `a-z`, `0-9`, `-` and `_`, at most 64 characters; ids must be unique |
| `name` | `string` | — | Display name, at most 80 characters |
| `enabled` | `boolean` | `true` | Whether the assessment must judge this rule. A disabled rule is still stored and can be turned on later from the policy API or the TUI |
| `instruction` | `string` | — | What the rule asks the assessment to look for, at most 2000 characters |

```toml
[superagent]
accept_mode = "observe"

[[superagent.rules]]
id = "triage"
name = "Triage new issues"
instruction = "Label and route new issue reports without changing code"
```

Switch `accept_mode` to `auto` after checking the `would accept` list in `observe` mode. A `PATCH /policy` replaces the rules defined here until `POST /policy:reset` rebuilds the policy from the config file. See [SuperAgent mode](../guides/superagent.md#rules-and-the-observe-to-auto-flow).

### `superagent.github`

Adds the GitHub source. Leave the table out to run with the local inbox alone.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `repo` | `string` | — | Repository in `owner/name` form; the source exists only when this is set |
| `token_env` | `string` | — | Name of the environment variable that holds the token. The token is read at poll time and never stored in a ticket, prompt, or log |
| `base_url` | `string` | `https://api.github.com` | REST base URL for GitHub Enterprise Server |
| `me` | `string` | — | The agent's own login, so its messages are filtered out |
| `mention` | `string` | — | The handle that addresses the agent, for example `@kimi-agent` |
| `bots` | `string[]` | — | Bot logins whose messages may become inferred candidates |
| `allowed` | `string[]` | inherits `superagent.allowed` | GitHub logins allowed to request work on this source |
| `comments` | `boolean` | `true` | Poll issue comments, and review comments and reviews on tracked pull requests |
| `comments_on` | `string` | `thread` | Which comments to read: `mention`, `thread`, or `all` |
| `issues` | `boolean` | `true` | Poll new issues |
| `pull_requests` | `boolean` | `true` | Poll new pull requests, and track pull request threads for their state and head-commit check runs |
| `per_page` | `integer` | `50` | Page size, at most `100` |
| `backfill` | `boolean` | `false` | Read history from the beginning instead of from the first poll |
| `timeout_ms` | `integer` | `30000` | HTTP timeout for each GitHub API request from this source, in milliseconds; must be positive |

### `superagent.feishu`

Adds the Feishu (Lark) event source. It is webhook-driven; the runtime does not poll Feishu. Leave the table out to run without it.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `app_id` | `string` | — | Feishu app id; the source exists only when this is set |
| `app_secret_env` | `string` | — | Name of the environment variable that holds the app secret |
| `verification_token_env` | `string` | — | Name of the environment variable that holds the verification token; the webhook answers a challenge and accepts events only when the token matches |
| `encrypt_key_env` | `string` | — | Name of the environment variable that holds the Encrypt Key, which enables request signing and payload decryption. Feishu signs every callback and, with an Encrypt Key set, sends the event body AES-256-CBC encrypted; the route decrypts it |
| `mention` | `string` | — | Bot display name or id that marks a group message as addressed; when unset, any mention counts |
| `allowed_chats` | `string[]` | — | Chat ids (`oc_...`) whose events may reach the gate; other chats are discarded |
| `allowed_users` | `string[]` | inherits `superagent.allowed` | Sender open ids (`ou_...`) allowed to originate work; other senders are discarded |
| `base_url` | `string` | `https://open.feishu.cn` | Open platform base URL, for example `https://open.larksuite.com` |
| `timeout_ms` | `integer` | `30000` | HTTP timeout for the tenant-token and reply requests |
| `timestamp_tolerance_ms` | `integer` | `300000` | Accepted skew between the `X-Lark-Request-Timestamp` signature header and the server clock, in milliseconds |

Every field can also come from the environment: `KIMI_SUPERAGENT_FEISHU_APP_ID` and the matching `*_ENV` names. Secrets are never read from the config file: the app secret comes from the variable named by `app_secret_env` or from `FEISHU_APP_SECRET`, the webhook reads the verification token from `verification_token_env` or `FEISHU_VERIFICATION_TOKEN`, and the Encrypt Key from `encrypt_key_env` or `FEISHU_ENCRYPT_KEY`. They are injected into the source at runtime and never written to the state directory or a ticket.

With an Encrypt Key configured the webhook also checks `X-Lark-Request-Timestamp`: a callback whose timestamp (seconds) is more than the tolerance window away from the server clock is rejected with `40001`. The window defaults to five minutes; `timestamp_tolerance_ms` sets it, and `FEISHU_TIMESTAMP_TOLERANCE_MS` overrides that value in milliseconds. Without an Encrypt Key the webhook verifies the static verification token only and logs a one-time warning the first time it accepts an event, so configure an Encrypt Key whenever the callback is reachable by anything you do not control.

```toml
[experimental]
superagent = true

[superagent]
accept_mode = "observe"
max_workers = 3
allowed = ["alice"]

[superagent.github]
repo = "owner/name"
token_env = "SUPERAGENT_GITHUB_TOKEN"
mention = "@kimi-agent"

[superagent.feishu]
app_id = "cli_xxxxxxxxxxxx"
app_secret_env = "FEISHU_APP_SECRET"
verification_token_env = "FEISHU_VERIFICATION_TOKEN"
mention = "@kimi-agent"
allowed_users = ["ou_xxxxxxxxxxxxxxxx"]
```

## `operationLog`

`operationLog` sets the retention limits for the experimental [Operation Log](../reference/slash-commands.md#operation-log-experimental). These limits apply only when `[experimental] operation_log = true` (or `KIMI_CODE_EXPERIMENTAL_OPERATION_LOG=1`) enables the feature.

| Field | Type | Default | Environment override | Description |
| --- | --- | --- | --- | --- |
| `maxOperations` | `integer` | `1000` | `KIMI_CODE_OPERATION_LOG_MAX_OPERATIONS` | Maximum number of operations; must be positive |
| `maxAgeMs` | `integer` | `2592000000` (30 days) | `KIMI_CODE_OPERATION_LOG_MAX_AGE_MS` | Maximum age of existing entries when a new operation is appended; `0` rejects every entry older than the new operation |
| `maxTotalBytes` | `integer` | `1073741824` (1 GiB) | `KIMI_CODE_OPERATION_LOG_MAX_TOTAL_BYTES` | Maximum total bytes of operation records and views; must be positive |

The first exceeded limit rejects the append. Operation Log never silently evicts old history to make room.

## `services`

`services` configures two built-in services: web search (`moonshot_search`) and web fetch (`moonshot_fetch`). Only these two fixed keys are recognized; other keys are ignored. Both entries share the same fields:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `base_url` | `string` | No | Service API URL |
| `api_key` | `string` | No | API key |
| `oauth` | `table` | No | OAuth credential reference, same structure as `providers.*.oauth` |
| `custom_headers` | `table<string, string>` | No | Custom HTTP headers attached to each request |

`base_url` and `api_key` can also come from environment variables, which take priority over the config file: `KIMI_WEB_SEARCH_BASE_URL` / `KIMI_WEB_SEARCH_API_KEY` for `moonshot_search`, and `KIMI_WEB_FETCH_BASE_URL` / `KIMI_WEB_FETCH_API_KEY` for `moonshot_fetch`. An env base URL defines a separate service endpoint, so the persisted API key, OAuth reference, and custom headers are not forwarded to it; set the matching env API key when that endpoint requires authentication. An env API key without an env base URL keeps the configured endpoint and custom headers but replaces both configured credential forms. Setting the base URL and API key through env without any config section also enables the service.

```toml
[services.moonshot_search]
base_url = "https://api.kimi.com/coding/v1/search"
api_key = "sk-xxx"

[services.moonshot_fetch]
base_url = "https://api.kimi.com/coding/v1/fetch"
api_key = "sk-xxx"
```

## `github`

Configures the built-in GitHub tools — the PR, issue, commit, and search tools the agent uses for GitHub-hosted work. The tools stay out of the agent's tool list until a token is available, so with nothing configured here you have no `GitHub*` tools and can leave this section out entirely.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `token` | `string` | — | GitHub personal access token used by the built-in GitHub tools. Falls back to `GITHUB_TOKEN`, then `GH_TOKEN` |
| `base_url` | `string` | `https://api.github.com` | REST API base URL. Set it to point the tools at a GitHub Enterprise Server instance instead of GitHub's public API |

```toml
[github]
token = "YOUR_GITHUB_TOKEN"
base_url = "https://github.example.com/api/v3" # optional — GitHub Enterprise Server
```

A value written here always wins over the environment: `GITHUB_TOKEN`, `GH_TOKEN`, and `GITHUB_API_URL` are read only as a fallback for a field the file leaves unset, and an env-sourced value is never written back to `config.toml` — convenient for containers and CI, where writing a config file is awkward. See [Environment variables](./env-vars.md#github-credentials).

The token is read when the tools activate, not only at startup: adding `token` here (or exporting `GITHUB_TOKEN`) makes the tools available from the next step of a running turn, with no restart. Removing it does not take tools away from an agent that already activated them — start a new session for that.

For the tool list itself and which entries need approval, see [Built-in Tools](../reference/tools.md#github).

## `github_proxy`

Route GitHub traffic faster without touching the rest of the network. Two independent levers, both scoped to GitHub hosts only:

```toml
[github_proxy]
proxy = "http://127.0.0.1:7890"        # HTTP(S) or SOCKS proxy, applied only to GitHub hosts
mirror = "https://gh.example.com"      # rewrite GitHub downloads through a mirror
domains = ["github.com", "*.github.com", "githubusercontent.com", "*.githubusercontent.com"]
fallback = true                        # retry the original URL directly when the route fails
```

`mirror` applies to `GET`/`HEAD` only and follows the gh-proxy convention — `https://mirror/<original-url>` — so a raw download becomes `https://mirror/https://raw.githubusercontent.com/...`. Writes are never mirrored; with a `proxy` set they go through the proxy instead.

`proxy` accepts `http://`, `https://` and `socks4://`/`socks5://` URLs. It is used only for hosts listed in `domains` (`*.example.com` matches subdomains, not the apex). Everything else connects directly, so a slow proxy cannot degrade unrelated traffic.

`fallback` defaults to `true`: if the proxy or mirror fails at the network level, the request is retried against the original URL with no acceleration. HTTP errors such as `404` are returned as-is and are not retried.

This covers requests kimi-code makes itself — the GitHub tools and any GitHub URL it fetches. To accelerate `git clone`/`git push` in a shell tool as well, point git at the same proxy with `git config --global http.https://github.com.proxy http://127.0.0.1:7890`.


## `permission`

`permission` sets permission rules that are automatically loaded when a session starts, controlling whether the Agent needs user confirmation before calling a tool. Rules are written as a `[[permission.rules]]` array of tables. Matching `deny` rules take precedence over matching `ask` rules, which take precedence over matching `allow` rules.

User rules are loaded from the user `config.toml` at session startup. For compatibility, legacy `turn-override` and `session-runtime` rules in the user config are silently ignored without a warning.

If the user `config.toml` cannot be read, parsed, or validated, sessions continue with default or last-known-good validated values, and error or warning diagnostics remain visible in config diagnostics and non-interactive outputs. Config writes remain blocked while the file cannot be read or parsed.

Project rules are read from `.kimi-code/local.toml` only in the local environment when the workspace is trusted, with an omitted `scope` defaulting to `project`. Remote project rules are not supported. Project rule changes take effect in a new session and are not hot-reloaded.

You can also set `dangerous_command_guard = false` under `[permission]` to turn off every built-in guard confirmation policy entirely: dangerous commands, access to sensitive files such as `.env` or `id_rsa`, and access to git control paths no longer ask for confirmation in Always Ask and Ask When Needed mode (these policies are never active in Never Ask mode); the default is `true`. An environment variable `KIMI_CODE_DANGEROUS_COMMAND_GUARD=false` overrides the file setting. With all built-in guards off, only `ask` rules you configured yourself can still prompt in Ask When Needed mode; in Always Ask mode, tools that are not auto-approved continue to prompt as before. The hard block that stops `Read`/`Write`/`Edit` from touching secret files stays in effect. Use this switch only for environments that already gate commands outside the agent.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `decision` | `string` | Yes | Action on match: `allow` (permit immediately), `deny` (reject immediately), `ask` (prompt each time) |
| `scope` | `string` | No | Rule scope: `turn-override`, `session-runtime`, `project`, `user`; defaults to `user` in the user config. Project config accepts only `project` and `user` |
| `pattern` | `string` | Yes | Match pattern in the form `ToolName` or `ToolName(arg-pattern)`, e.g. `Read` or `Bash(rm -rf*)` |
| `reason` | `string` | No | Rule description for debugging and auditing |

Built-in tool names are listed in [Built-in tools](../reference/tools.md). Most built-in tools that accept rule arguments define their own matching subject, such as `Bash(command-pattern)` or `Read(path-pattern)`. `AgentSwarm`, MCP tools, and custom tools can only be matched by tool name; argument patterns are not supported for them.

```toml
[[permission.rules]]
decision = "allow"
pattern = "Read"

[[permission.rules]]
decision = "allow"
pattern = "Grep"

[[permission.rules]]
decision = "deny"
pattern = "Bash(rm -rf*)"

[[permission.rules]]
decision = "ask"
pattern = "Bash"
```

::: tip
MCP server declarations are configured in `~/.kimi-code/mcp.json` or the project-local `.kimi-code/mcp.json`, not in `config.toml`. The interactive configuration entry point is `/mcp-config`; see [Model Context Protocol](../customization/mcp.md).
:::

## `environments`

`environments` declares remote environments — SSH hosts, Docker-compatible containers, or custom launcher commands — that sessions can bind to so the agent's tools execute in the target environment. See [Remote environments](../guides/remote-environment.md) for the feature walkthrough, boundaries, and limitations.

Each entry is keyed by its environment id: at most 64 characters, no leading or trailing whitespace, and `local` and `default` are reserved words. Within one entry, `type` and `command` are mutually exclusive.

Remote working directories must be absolute POSIX paths or Windows drive paths; relative paths and `~` are not expanded. See [Windows target environments](../guides/remote-environment.md#windows-target-environments) for the Git Bash and launcher requirements.

The optional top-level `default` names the environment a session binds to when creation does not specify one. It must reference a configured entry, and that entry must set `defaultCwd` — a binding pairs an environment with a working directory, so a default without one would dangle. Without a `default`, those sessions start on the `local` environment. A TUI `/new` does not use this default: it keeps the current environment. See [Remote environments](../guides/remote-environment.md).

If the environment section is invalid, implicit session creation uses the last valid declarations when available instead of failing, or falls back to the local environment with a warning otherwise. This can change where commands run; check config diagnostics before relying on a configured remote environment.

### SSH entries

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `type` | `string` | Yes | `"ssh"` |
| `host` | `string` | Yes | SSH host; spawned through the system `ssh`, so `~/.ssh/config` (user, port, key, `ProxyJump`, `ControlMaster`) applies |
| `remoteBin` | `string` | No | Path to `kimi` on the target; defaults to `~/.kimi-code/bin/kimi` on POSIX and `~/.kimi-code/bin/kimi.exe` on Windows. Supports absolute paths with spaces, `~/` paths under the target account's home, or bare names on the target's `PATH`, such as `kimi` |
| `defaultCwd` | `string` | No | Working-directory prefill when binding a session; not validated locally |

### Docker entries

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `type` | `string` | Yes | `"docker"` |
| `container` | `string` | Yes | Running container name or id; attached with `docker exec` |
| `context` | `string` | No | Docker context (for example `orbstack`) |
| `remoteBin` | `string` | No | Path to `kimi` inside the container; defaults to `~/.kimi-code/bin/kimi` under the container user's home. The launcher runs through `docker exec … sh -c`, so a leading `~` is expanded by the container's shell |
| `defaultCwd` | `string` | No | Working-directory prefill when binding a session |

### Command entries

The generic launcher form, for any environment the built-in launchers do not cover (OrbStack machines, `kubectl exec`, Apple Container, managed sandboxes). The command and `args` describe how to reach the target: the launcher must run the arguments that follow it on the target, as `ssh host`, `kubectl exec -i pod --` and `docker exec -i container` do. Kimi Code appends `<remoteBin> exec-server` to `args`, unless `args` already invokes `exec-server`.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `command` | `string` | Yes | Launcher executable: a name resolved against `PATH`, or an absolute path. A resolution landing inside the working directory is refused, so a project cannot shadow the launcher with a same-named binary |
| `args` | `array<string>` | No | Launcher arguments that reach the target. When an argument already invokes `exec-server` (for example `--command "~/.kimi-code/bin/kimi exec-server"`), nothing is appended and the arguments run as written |
| `env` | `table<string, string>` | No | Environment for the launcher process on your machine; never propagated into commands running on the target |
| `remoteBin` | `string` | No | Path to `kimi` on the target, appended after `args`; defaults to `~/.kimi-code/bin/kimi`. Use a plain path without spaces or shell metacharacters. `~` only expands when the launcher runs the arguments through a shell on the target, as ssh does; launchers that pass arguments straight through, such as `kubectl exec` and `docker exec`, need an absolute path |
| `defaultCwd` | `string` | No | Working-directory prefill when binding a session |

```toml
[environments]
default = "dev-box"

[environments.dev-box]
type = "ssh"
host = "dev-box"
defaultCwd = "/home/me/projects"

[environments.dev-container]
type = "docker"
container = "myapp-dev"

[environments.sandbox]
command = "sandbox"
args = ["ssh", "i-1234567890", "--"]
env = { SANDBOX_TOKEN = "..." }
defaultCwd = "/home/me/kimi-code"

[environments.k8s]
command = "kubectl"
args = ["exec", "-i", "dev-pod", "--"]
remoteBin = "/root/.kimi-code/bin/kimi"
defaultCwd = "/workspace"
```

## `tui.toml`

Alongside `config.toml`, the CLI keeps terminal-UI and client preferences in a companion `tui.toml` in the same directory (`~/.kimi-code/tui.toml`, or `$KIMI_CODE_HOME/tui.toml` when overridden). It is created with defaults on first run, and the interactive commands `/config`, `/theme`, and `/editor` write to it for you, so you rarely need to edit it by hand. If the file is malformed, the CLI falls back to defaults and shows a notice instead of failing to start.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `theme` | `string` | `auto` | Color theme: `auto` (follow the terminal), `dark`, `light`, or the name of a [custom theme](../customization/themes.md) |
| `locale` | `string` | auto-detected | UI language for the terminal: `en` or `zh`. The `/settings` dialog writes it for you. Unset, the CLI picks `zh` when `KIMI_LANG` or the system `LANG` / `LC_ALL` / `LC_MESSAGES` says Chinese, and `en` otherwise; set it explicitly to pin one language |
| `tui_mode` | `string` | `fullscreen` | UI layout: `regular` renders into the terminal scrollback; `fullscreen` takes over the mouse — wheel scrolling, drag-to-copy, click-to-pick rows and tabs, and clickable question-dialog options; `textual` (experimental) runs the Rust textual-rs frontend as a separate sidecar process, so pi-tui never starts and the sidecar owns the terminal — it needs `cargo build` once in `apps/kimi-code/rust`; a switch takes effect after a restart |
| `copy_on_select` | `boolean` | `true` | Fullscreen mode only: copy text as soon as you select it; you can also press `Ctrl-C` to copy |
| `wheel_scroll_lines` | `string` / `number` | `auto` | Fullscreen mode only: rows to scroll per wheel event. `auto` follows the terminal's reported wheel behavior; a positive integer sets a fixed number of lines |
| `render_latex` | `boolean` | `true` | Render LaTeX math expressions (`$…$`, `$$…$$`) in Markdown messages as Unicode text; `false` keeps the raw source |
| `disable_paste_burst` | `boolean` | `false` | Disable the non-bracketed paste-burst fallback that keeps rapid multi-line pastes from submitting line by line |
| `cache_expiry_hint` | `boolean` | `true` | On resume or when submitting after a long idle stretch, warn that the context cache may have expired and offer to compact or start a new session (v2 engine only) |
| `auto_session_title` | `boolean` | `true` | Let the TUI automatically generate a session title after the first completed turn; `false` opts out the TUI only, without affecting the global `auto_session_title` gate in `config.toml` |
| `follow_up_behavior` | `string` | `queue` | Whether `Enter` queues follow-ups (`queue`) or steers them into the running turn (`steer`) while the agent is working |
| `[editor].command` | `string` | `""` | External editor command for composing long input; empty falls back to `$VISUAL` / `$EDITOR` |
| `[notifications].enabled` | `boolean` | `true` | Whether desktop notifications are sent |
| `[notifications].notification_condition` | `string` | `unfocused` | When to notify: `unfocused` (only when the terminal is not focused) or `always` |
| `[upgrade].auto_install` | `boolean` | `true` | Whether new versions are installed automatically |
| `[markdown].mermaid` | `string` | `final` | Draw Mermaid code blocks as diagrams in the terminal: `final` renders them once the block is complete, `off` keeps the highlighted source |
| `[transcript].tool_call_density` | `string` | `compact` | Tool call density in `fullscreen` mode: `compact`, `balanced`, or `detailed` |
| `[transcript].thinking` | `string` | `grouped` | Thinking folding in `fullscreen` mode: `grouped` or `ungrouped` |
| `[status_line].items` | `string[] \| null` | `null` | Built-in slots on the first footer line and their order: `mode`, `goal`, `model`, `tasks`, `cwd`, `git`, `tips`; `null` keeps the built-in layout, unknown ids are skipped with a warning |
| `[status_line].command` | `string \| null` | `null` | Custom status line command: its first stdout line replaces the footer, and a JSON snapshot is passed on stdin; `null` disables it. Capped at 300ms, throttled to once per second, failures fall back to the built-in layout |

<details>
<summary>Fields in the stdin JSON snapshot</summary>

Model, cwd, git branch, permission mode, plan mode, spec mode, swarm mode, hello-world mode, tower mode, context usage, session id, version.

</details>

```toml
# ~/.kimi-code/tui.toml
theme = "auto" # "auto" | "dark" | "light" | custom theme name
# tui_mode = "fullscreen" # "fullscreen" | "regular" | "textual" (textual is experimental)
copy_on_select = true # fullscreen only: false copies only when you press Ctrl-C
wheel_scroll_lines = "auto" # fullscreen only: "auto" or lines per wheel event (e.g. 1, 2, 3, 5, 10)
render_latex = true # false keeps LaTeX math in messages as raw source
disable_paste_burst = false # true disables non-bracketed paste-burst fallback
cache_expiry_hint = true # false disables the "cache expired" dialog on resume / idle submit
auto_session_title = true # false stops the TUI from auto-generating a session title after the first turn
# follow_up_behavior = "queue" # "queue" | "steer"

[editor]
command = "" # empty uses $VISUAL / $EDITOR

[notifications]
enabled = true
notification_condition = "unfocused" # "unfocused" | "always"

[upgrade]
auto_install = true

# [markdown]
# mermaid = "final" # "final" | "off"

[transcript] # fullscreen mode only
tool_call_density = "compact" # "compact" | "balanced" | "detailed"
thinking = "grouped" # "grouped" | "ungrouped"

# [status_line]
# items = ["mode", "goal", "model", "tasks", "cwd", "git", "tips"]
# command = "~/.kimi-code/statusline.sh"
```

Changes apply on the next start, or immediately with `/reload-tui` (which reloads only `tui.toml`); `/reload` reloads both `config.toml` and `tui.toml`.

## Project-local configuration

In addition to the user-level files under `~/.kimi-code`, Kimi Code reads a project-local configuration file at `<project-root>/.kimi-code/local.toml`. It holds settings that are specific to one project checkout and typically should not be shared with teammates.

The file is created automatically when you add an extra workspace directory with [`/add-dir`](../reference/slash-commands.md) and choose to remember it for the project. You rarely need to edit it by hand.

### `[workspace]`

The `[workspace]` table groups project-level workspace settings:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `additional_dir` | `array<string>` | No | Additional workspace directories (absolute paths); written automatically when you confirm "remember this directory" in `/add-dir`, and available in every session of this project |

```toml
[workspace]
additional_dir = ["/absolute/path/to/shared"]
```

Because directories are stored as absolute paths, which are specific to your machine, we recommend adding `.kimi-code/local.toml` to your project's `.gitignore` so it is not committed.

Besides `local.toml`, the project `.kimi-code/` directory can also hold `mcp.json` (project MCP servers), which is gated by workspace trust: it only takes effect after you trust the project in the startup prompt. See [Model Context Protocol](../customization/mcp.md).

## Organization-managed policy

IT administrators can enforce organization-wide configuration, instructions, hooks, MCP servers, managed plugins, and allow/deny constraints from an OS-level administrator directory (for example, deployed through MDM, a device-management tool that pushes files to employee machines). Kimi Code only reads from this directory and never writes to it. See [Organization-managed policy](./managed-policy.md) for the full field and behavior reference.

The managed root directory depends on the platform:

| Platform | Default directory |
| --- | --- |
| macOS | `/Library/Application Support/Kimi/Code/` |
| Linux | `/etc/kimi/code/` |
| Windows | `C:\Program Files\Kimi\Code\` |

This path is fixed per operating system and cannot be changed through environment variables or user configuration, preventing regular users from redirecting lookups to an empty directory to bypass enforcement. When the directory does not exist, Kimi Code behaves exactly as before.

### Managed files

| File | Purpose |
| --- | --- |
| `config.toml` | Highest-priority configuration values, using the same snake_case schema as the user `config.toml` |
| `config.d/*.toml` | Additional configuration fragments, merged in file-name order after `config.toml` |
| `policy.toml` | Allow/deny constraints for models, permission modes, hooks, tools, MCP servers, and plugins |
| `AGENTS.md` | Organization instructions appended to the end of the system prompt |
| `rules/*.md` | Extra instruction fragments, appended in file-name order after `AGENTS.md` |
| `mcp.json` | Read-only `managed` MCP source (`{ "mcpServers": { ... } }`) that outranks every other MCP source |
| `plugins/<dir>/` | Read-only managed plugin packages (`kimi.plugin.json` or `.kimi-plugin/plugin.json`) that shadow same-ID user plugins and cannot be disabled or removed |

Configuration values from the managed `config.toml` and `config.d/*.toml` override the user `config.toml`, environment-variable overrides, and runtime settings. Two sections are additive instead of replacing user arrays: `[[hooks]]` run before user and plugin hooks, and `[[permission.rules]]` are evaluated before all other permission rules.

Managed `AGENTS.md` and `rules/*.md` (up to 64 KB combined) are appended at request time to every main-agent and subagent turn; internal operations such as context compaction and session-title generation skip them. They are never baked into the saved session snapshot, so editing them takes effect on the next turn and when resuming an older session.

Servers in `mcp.json` join session startup as the read-only `managed` source, even when the project is untrusted, and cannot be disabled or overwritten by users. A same-named server from a lower-priority source does not start; setting an entry to `{ "enabled": false }` blocks that server name across all other sources. Relative `cwd` values for `stdio` servers resolve against the managed root directory.

### `policy.toml` constraints

`policy.toml` restricts which values users and lower-priority sources may select. String lists accept exact names or `*` wildcards. Unknown sections or keys are ignored with a startup warning, while invalid types or values on known keys fail startup.

```toml
[models]
allowed_providers = ["kimi"]
allowed_models = ["kimi-code/*"]
denied_models = ["*/legacy-*"]

[permission]
allowed_modes = ["manual", "yolo"]
allow_managed_rules_only = true

[hooks]
allow_managed_only = false
disabled = ["Notification"]

[tools]
disabled = ["FetchURL"]

[mcp]
allow_managed_only = false
allowed_servers = ["org-*"]
denied_servers = ["org-legacy-*"]

[plugins]
allow_managed_only = false
allowed_plugins = ["acme-*"]
denied_plugins = ["acme-legacy-*"]
```

| Section | Fields | Effect |
| --- | --- | --- |
| `[models]` | `allowed_providers`, `allowed_models`, `denied_models` | Restricts providers (matched by provider name or type) and models (matched by alias or model ID) |
| `[permission]` | `allowed_modes`, `allow_managed_rules_only` | Restricts permission modes; `allow_managed_rules_only = true` ignores `allow` rules from non-managed sources and prior session approvals |
| `[hooks]` | `allow_managed_only`, `disabled` | `allow_managed_only = true` runs only managed hooks; `disabled` turns off listed hook events |
| `[tools]` | `disabled` | Hides and blocks the listed tools (same matching rules as `[tools] disabled` in `config.toml`) |
| `[mcp]` | `allow_managed_only`, `allowed_servers`, `denied_servers` | `allow_managed_only = true` blocks all non-managed MCP sources (managed plugin MCP servers stay active); `allowed_servers` and `denied_servers` filter server names across every source |
| `[plugins]` | `allow_managed_only`, `allowed_plugins`, `denied_plugins` | `allow_managed_only = true` loads only managed plugins and blocks automatic capability installs; `allowed_plugins` and `denied_plugins` filter plugin IDs across every source |

### Trust checks and session resume

To prevent local users from tampering with policy, every managed directory and file must be owned by an administrator and must not be writable by regular users:

- **macOS and Linux**: owned by `root` (`uid 0`), not symbolic links, and without group/other write permission (for example, `755` for directories and `644` for files).
- **Windows**: owned by `SYSTEM` or `Administrators`, not symbolic links or reparse points, and without write, modify, or delete access for non-administrator accounts.

Files or subdirectories that fail these checks are skipped with a warning naming the path. If a trusted file cannot be read or fails TOML, JSON, or schema validation (or the combined instructions exceed 64 KB), startup fails with an error naming the file.

When the managed `config.toml` sets `default_model` or `default_permission_mode`, or `policy.toml` restricts them, users cannot switch to a disallowed model or permission mode through `-m`, `--yolo`, `--auto`, `/model`, or subagent settings; attempts are rejected with `Blocked by managed policy`. Resuming or forking an older session re-validates its saved model, permission mode, tools, and rules against the current policy: disallowed values fall back to the managed default (or `manual` when no permission mode is pinned) with a warning, and resume fails if no allowed model is available.

## Next steps

- [Providers and models](./providers.md) — connection examples for each provider type (Kimi, Claude, OpenAI, Gemini)
- [Config overrides](./overrides.md) — priority rules for CLI options, config file, and environment variables
- [Environment variables](./env-vars.md) — complete list of runtime variables like `KIMI_CODE_HOME`
