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

### When a section is invalid

If a section fails validation, for example `rules` under `[permission]` is a string instead of a list of rules, Kimi Code ignores what that whole section now says and keeps running. Which values apply depends on when the section broke: if it was already invalid at startup, the section uses its defaults; if you break a section that was valid while Kimi Code is running, it keeps using the last valid version of that section until you fix the file. After a restart, a section that is still invalid uses its defaults. A warning names the section and the key at fault, such as `Ignored invalid config section [permission]: rules[0]: Invalid input: expected object, received string`. The terminal UI prints it in the conversation at startup and when you break the file while it is running; the desktop app and the web UI show it as a notice that stays until you close it; with `kimi acp`, your editor shows it in each session.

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
command = "node ~/.kimi-code/hooks/check-bash.mjs"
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
| `cloud_instructions` | `boolean` | `true` | Whether the main agent, on a Kimi Code model you are signed in to in the CLI or the desktop app, uses built-in instructions tuned for that model and delivered from the cloud in place of the bundled ones when such instructions exist; set to `false` to always use the bundled instructions. A `SYSTEM.md` or agent file that does not reference `${base_prompt}` keeps its own text either way |
| `telemetry` | `boolean` | `true` | Whether anonymous telemetry is enabled; disabled only when explicitly set to `false` |
| `auto_session_title` | `boolean` | `true` | Whether clients may automatically generate session titles; disabled only when explicitly set to `false` |
| `disable_feedback_survey` | `boolean` | `false` | Turn off the occasional session rating prompt in the CLI and the desktop app |
| `update_channel` | `"latest" \| "canary" \| "stable"` | — | Update channel; `stable` receives verified releases on a slower cadence and never downgrades automatically when the installed version is newer |
| [`providers`](#providers) | `table` | `{}` | API provider table |
| [`models`](#models) | `table` | — | Model alias table |
| [`thinking`](#thinking) | `table` | — | Default parameters for Thinking mode |
| [`loop_control`](#loop-control) | `table` | — | Agent loop control parameters |
| [`auto_review`](#auto-review) | `table` | — | Experimental LLM review in Ask When Needed and Never Ask modes |
| [`prompt_prediction`](#prompt-prediction) | `table` | `{ enabled: true }` (TUI / web / desktop only) | Next-prompt suggestions shown as an input-box placeholder |
| [`task`](#task) | `table` | — | Background task and Tower agent runtime parameters; `background` is the legacy section name |
| [`tools`](#tools) | `table` | — | Global tool switch |
| [`skills`](#skills) | `table` | — | Disable Skills by name or path |
| [`image`](#image) | `table` | — | Image compression parameters |
| [`workspace`](#workspace-trust) | `table` | — | Workspace settings, including the trust gate |
| [`services`](#services) | `table` | — | Built-in external service configuration |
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
| `api_key` | `string` | No | API key, written in plain text in the config file |
| `api_key_env` | `string` | No | Name of a shell environment variable to read the API key from instead of storing it in the config file; re-read on every request. Mutually exclusive with `api_key` and `oauth`; an unset or empty variable fails the request with an error naming the variable |
| `base_url` | `string` | No | API base URL |
| `search_url` | `string` | No | Optional `WebSearch` endpoint URL for models under this provider (authenticated with this provider's credential) |
| `feedback_url` | `string` | No | Optional `/feedback` endpoint URL for models under this provider (authenticated with this provider's credential) |
| `oauth` | `table` | No | OAuth credential reference (`storage` and `key` fields); injected automatically by the login flow, so you normally never write this by hand |
| `env` | `table<string, string>` | No | Fallback source for provider credentials; see the `env` sub-table |
| `custom_headers` | `table<string, string>` | No | Custom HTTP headers attached to each request |
| `registry` | `string` | No | Id of the [`provider_registries`](#provider-registries) entry this provider was imported from. Written by the api.json import; the provider then reads its credential from that registry. Its own `api_key` and `api_key_env` are only a copy for older versions and are ignored; it must not set `oauth` |

**`env` sub-table**: You can write provider-conventional key names (such as `KIMI_API_KEY`) inside `[providers.<name>.env]` as a fallback source for `api_key` / `base_url`. This sub-table is **read only from the config file** and does not modify the shell environment:

```toml
[providers.kimi.env]
KIMI_API_KEY = "sk-xxx"
KIMI_BASE_URL = "https://api.moonshot.ai/v1"
```

Priority: `api_key` or `api_key_env` (mutually exclusive alternatives — set exactly one) > `env` sub-table key (only when neither is present) > if all are absent, startup fails with an error. During a `/models` refresh, a provider whose declared variable is unset or empty is reported as failed without affecting other providers.

## `provider_registries`

Each entry describes one custom registry (an `api.json` document listing several providers) imported with `kimi provider add`, the TUI or the desktop settings. The import creates the entry and points every provider it lists at it through `registry`. The registry key here is the one that counts, so rotating it once updates every provider of the registry. Importing, refreshing and changing the key in the desktop settings also copy the same key onto each provider's `api_key` (or `api_key_env`) for older versions that have not been upgraded; the current version ignores that copy, so editing it by hand has no effect.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `url` | `string` | Yes | Registry URL. Importing the same URL again reuses this entry |
| `api_key` | `string` | No | Key sent as a Bearer token when fetching the registry, and used by every provider of the registry for requests |
| `api_key_env` | `string` | No | Name of a shell environment variable to read that key from instead. Mutually exclusive with `api_key` |
| `exclude` | `string[]` | No | Ids of providers you deleted from this registry; refreshes skip them. Importing the same URL again clears the list |

```toml
[provider_registries.llm-corp-example-com]
url = "https://llm.corp.example.com/api.json"
api_key = "sk-xxx"

[providers.corp-openai]
type = "openai"
base_url = "https://llm.corp.example.com/openai/v1"
registry = "llm-corp-example-com"
```

The entry id is derived from the registry host. Deleting one provider of a registry in the desktop settings adds it to `exclude`; deleting its last provider, or choosing **Remove api.json source**, removes the whole entry together with its providers. Configurations written by earlier versions, where each imported provider carried its own `api_key` and a `source` table, are migrated to this layout automatically on the next startup or refresh. Earlier versions cannot read the migrated layout; after downgrading, import the registry again.

## `models`

Each entry in the `models` table defines a model alias (the name used in `default_model` or the `-m` flag), keyed by a unique name.

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `provider` | `string` | Yes | Name of the provider to use; must be defined in `providers` |
| `model` | `string` | Yes | Model identifier sent to the server when calling the API |
| `max_context_size` | `integer` | Yes | Maximum context length in tokens; must be at least 1 |
| `max_input_size` | `integer` | No | Declared per-request input limit; compaction, context-overflow checks, and usage ratios prefer it, completion budgeting keeps the total window |
| `max_output_size` | `integer` | No | Per-request output token cap (maps to `max_tokens`); currently only the `anthropic` provider reads it |
| `capabilities` | `array<string>` | No | Capability tags added explicitly: `thinking`, `always_thinking`, `image_in`, `video_in`, `audio_in`, `tool_use`, `dynamically_loaded_tools`; only ever added, never removed |
| `support_efforts` | `array<string>` | No | Thinking effort levels the model accepts; unsupported values fall back to `default_effort`, out-of-list values fail; managed refreshes may rewrite it (pin via overrides) |
| `default_effort` | `string` | No | Default thinking effort for the model; managed and open-platform refreshes may rewrite it. Pin via [model overrides](#model-overrides) |
| `off_effort` | `string` | No | Effort value sent on the wire to disable thinking (e.g. `none` for xai grok); the only way to actually stop reasoning on models that reason by default |
| `fold` | `boolean` | No | When `true`, groups the model under the More models entry in the model selector and keeps it searchable; defaults to `false`, managed refreshes rewrite it |
| `upgrade` | `object` | No | Custom-registry upgrade declaration (`model`, `migration_markdown`, and optional `retirement_at`); managed refreshes rewrite it |
| `base_url` | `string` | No | Per-model endpoint override (written by catalog imports); takes precedence over the provider's `base_url`, only effective together with `protocol` |
| `display_name` | `string` | No | Name shown in the UI; falls back to `model` when unset |
| `reasoning_key` | `string` | No | `openai` provider only; set when the gateway returns reasoning content under a non-standard field name (`reasoning_content` and friends are auto-detected) |
| `adaptive_thinking` | `boolean` | No | `anthropic` provider only; force adaptive thinking on or off, omit to infer from the model name (Claude ≥ 4.6 uses adaptive) |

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

Subagents inherit the model the main agent is running by default. The `[secondary_model]` section makes this configurable: pin all subagents to one model, or offer a pool of candidate models for the main agent to pick from on each spawn. Typically that is a cheaper model for subtasks that do not need the main model's capability.

### Subagent model pool

The pool is always available and needs no opt-in; with no `[secondary_model]` keys configured, subagents simply inherit the caller's model.

The minimal configuration lists a single entry in `[secondary_model.models]`, pinning every subagent to that model:

```toml
[secondary_model.models]
"kimi-code/kimi-for-coding-highspeed" = ""
```

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `models` | `table<string, string \| table>` | — | Candidate models with their selection hints and efforts; each key is the alias of a configured [`[models]`](#models) entry, each value a hint string or a `{ description, effort }` inline table |
| `providers` | `string[]` | — | Add every model currently configured under these providers in [`[models]`](#models) to the candidates, following provider catalog refreshes automatically; an alias also listed in `models` uses its `models` entry |
| `follow_main` | `boolean` | — | When `true`, the reserved candidate `inherit` joins the pool; a subagent that picks it inherits the caller's current model and thinking effort |
| `rule` | `string` | — | Overall selection rule, injected into the main agent's context alongside the available model list when there are at least two candidates |

Constraints between the fields:

- The candidates are the `models` keys and every configured model under `providers`; with `follow_main`, the reserved candidate `inherit` joins them. The available model list shows candidates in the order of their [`[models]`](#models) entries (`inherit` first, aliases that are not configured in `[models]` last), regardless of the order they are written in this section.
- `models`: a string value is shorthand for `description` and may be Chinese or English; an empty string lists the alias with no hint. Entries without `effort` are still written as plain strings on save; only entries with an explicit `effort` are written as `{ description, effort }` tables. The inline form and a `[secondary_model.models."<alias>"]` sub-table are equivalent.
- `providers`: expands dynamically to the `[models]` entries under each listed provider ID; when a provider refresh adds or retires models, the available model list updates on the next turn. A provider with no configured models contributes no candidates; if every source expands to zero candidates and `follow_main` is not enabled, spawning fails with a configuration error instead of silently inheriting the main model. Listing one of its models in `models` overrides that model's description or `effort` without copying the whole group.
- `follow_main`: takes effect only alongside pool entries (`models` or `providers`); `follow_main = true` on its own is the same as leaving the section unset.
- `rule`: not injected while there is only one candidate, because the main agent has nothing to choose between; the rule stays in the configuration and applies again once there are two or more candidates.
- Per-entry `effort`: every candidate model must support the effort written on its own entry; a model without an entry `effort` uses its own default effort.

The following configuration adds every configured model from the Kimi subscription to the candidates and writes a custom hint for one of them:

```toml
[secondary_model]
follow_main = true
providers = ["managed:kimi-code"]
rule = "Prefer lightweight models for routine search and summaries, and higher-tier models for complex tasks."

[secondary_model.models]
"kimi-code/kimi-for-coding-highspeed" = "Fast, good for small edits and summaries."
```

Pool aliases and `providers` reference the current provider and `[models]` configuration: if a provider is later deleted or logged out, or its refreshed model list no longer contains an alias listed in `models`, sessions still start and the main agent keeps working, but every spawn that binds the broken alias fails with a configuration error naming it; when it is the only candidate, that is every spawn. Fix or remove the entry to recover. The `[secondary_model]` section itself is never rewritten automatically. In the Desktop or Web settings, a model that no longer resolves is marked Unavailable and a deleted provider stays listed under Available models, so either can be removed there.

In the interactive TUI, the [`/secondary-model`](../reference/slash-commands.md) command (alias `/subagent-model`) makes subagents use a single model: run it with no argument or a model alias to open the model selector; picking a model sets `[secondary_model.models]` to that model alone and removes the other candidates (with their descriptions), `providers`, and `follow_main`. The picked model's own description and effort and the `rule` are kept. When several candidates are configured, the selector title warns that picking one replaces the candidate pool, and Esc cancels. Run `/secondary-model follow` (synonyms `reset`, `clear`, `off`) to clear the section and follow the primary model.

In Desktop or Web settings under "Agent & Sessions → Subagents", the "Available models" multi-select lets you check "Follow current session" (which maps to `follow_main`) together with concrete models. Each provider group also has an "All models" option: checking it adds the provider's current and future refreshed models to the candidates and checks every model in that group. You can still edit a row's description and thinking effort (saved as an override in `models`); unchecking "All models" removes all models in that provider group. Removing one model of an "All models" provider (with a confirmation prompt when removing from the list below for a multi-model provider) turns the provider checkbox indeterminate and keeps its other models selected individually with their descriptions and efforts, while models the provider adds later are no longer included automatically. Each concrete model row lets you pick the effective thinking effort (models without Thinking support show "Thinking not supported"; single-effort models show a static effort label; a row without its own effort shows the model's own default). Removing a model or a provider group takes effect immediately and removes its descriptions with it; removing the last concrete model from the list below switches back to following the current session only and keeps an existing rule, while inside the dropdown you can uncheck every item before picking new candidates (pressing Esc or leaving the tab while nothing is checked discards the empty state and keeps the previous selection). Description and rule edits are saved when the editor loses focus or the settings close; press Esc or click Cancel to discard them. The peer "Model selection rule" card is always visible and editable, so you can add, click to edit, or clear the rule at any time; the rule takes effect when at least two candidates are selected (including "Follow current session" plus one concrete model). When SSH hosts are configured, the section notes that these settings apply to projects on this machine only. Changes take effect immediately for the next spawn in the current session, with no restart needed.

Once a pool is configured, subagents only run on the candidates: when there is only one effective candidate, new subagents bind that model automatically, and the system reminder only tells the main agent which model that is (with its description and effort) without asking for `model`; when there are two or more candidates, the available models are injected into context via a system reminder and the main agent must name one through the `model` parameter of `Agent`, `AgentSwarm` (with `items`), and Tower's `tower.spawn` (inside `TowerExec`, for workers) for every new subagent (Tower reviewers may omit `model` and then inherit Tower's current model). In the system reminder, `follow_main` is listed as the `inherit` entry (naming the main agent's current model), per-entry efforts are marked `[effort: ...]`, and `rule` is appended under `Selection rule:`, keeping tool definitions static when `[secondary_model]` changes mid-session. Pool keys can only reference configured [`[models]`](#models) entries. The `kimi-code/*` aliases below are provisioned by `/login`:

```toml
[secondary_model]
follow_main = true
rule = "Prefer lightweight models for search, reading, summaries, and small edits; keep the main model for complex reasoning, architecture, and deep debugging."
[secondary_model.models]
"kimi-code/kimi-for-coding-highspeed" = "Fast but priced higher. Good for latency-sensitive tasks: daily refactoring, code explanation, small edits, and summaries."
"kimi-code/kimi-for-coding" = "A balanced coding workhorse. Good for most feature development and code-change tasks."
```

Rules for the `model` parameter:

- Without a pool, subagents inherit the caller's model and thinking, no model list is announced, and passing any `model` is rejected.
- With a single candidate, the system reminder only names that model, and omitting `model` binds that sole candidate automatically (passing that candidate's alias explicitly is also accepted; Tower reviewers still inherit Tower's current model when `model` is omitted).
- With two or more candidates, only the candidates are accepted, and omitting `model` fails the spawn with an error listing them. With `follow_main`, `inherit` is always one of the candidates, and passing it inherits the main session's current model and live thinking effort. Passing a pool alias always binds the pool entry's own effort, even when that alias is the main session's current model. Without `follow_main`, the main agent's own model is not a candidate: to let hard subtasks run on the main model, enable `follow_main` or list that model's alias in the pool.
- Binding a pool alias uses the entry's `effort` as the thinking effort. When it is not set, the bound model's own default applies (its declared `default_effort` when listed in `support_efforts`, else the middle of `support_efforts`). The global `[thinking]` section, both `enabled` and `effort`, applies only to the main agent and does not affect pool models; to turn Thinking off for a pool model, set `effort = "off"` on its entry.
- Any value outside the available subagent models fails the spawn with an error listing the available choices. Passing `model` when resuming an existing subagent or calling `AgentSwarm` without `items` also fails with an error.

### Different thinking efforts per pool entry

Write a pool entry as a `{ description, effort }` inline table to pin a thinking effort on a single model. Entries without `effort` use the bound model's own default effort:

```toml
[secondary_model.models]
"kimi-code/kimi-for-coding-highspeed" = "Everyday search and small edits."
"kimi-code/k3" = { description = "Hardest subtasks, pinned to max effort.", effort = "max" }
```

An entry's `effort` must be one of the model's `support_efforts` (or `off` for models whose Thinking can be disabled); under `managed:kimi-code`, only the k3 family currently declares `support_efforts`. A spawn that binds an entry with an unsupported `effort` fails with an error naming the alias; the other pool entries are unaffected.

If you want to package an effort level as a standalone alias shared by both the main agent and subagents, you can still register a "variant" entry for the same underlying model, so the main agent picks the thinking level together with the alias:

1. Register a second entry for the same underlying model in [`[models]`](#models), overriding only `default_effort` via [`[models."<alias>".overrides]`](#model-overrides).
2. List both the original alias and the variant alias in the pool.

```toml
# "kimi-code/k3" is provisioned by /login (default: high); this registers
# a max-effort variant of the same model
[models.k3-max]
provider = "managed:kimi-code"
model = "k3"
max_context_size = 1048576
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]
support_efforts = [ "low", "high", "max" ]

[models.k3-max.overrides]
default_effort = "max"

[secondary_model.models]
"kimi-code/k3" = "Default high effort. Good for most implementation, analysis, and multi-turn interaction tasks."
k3-max = "The same model at max thinking effort. Good for the hardest subtasks."
```

Two prerequisites for variants:

- The underlying model must declare `support_efforts`.
- The variant is a standalone entry and does not inherit fields from the entry it points at: copy `capabilities`, `support_efforts`, and the other metadata over in full, otherwise `default_effort` has no effect (it must be a member of `support_efforts`).

Note the asymmetry between the main agent and pool-bound subagents: for the main agent, a configured global `[thinking].effort` overrides the variant's `default_effort`; for pool-bound subagents, the global `[thinking]` section does not apply, and the effort comes only from the entry's `effort` or the variant's own `default_effort`. Value and fallback rules follow the [`[models]` entry's `default_effort`](#models).

::: warning Note
Configuration errors fail loudly instead of falling back silently. They do not block creating, resuming, or forking a session; a spawn fails with a configuration error naming the entry when:

- The alias it binds does not resolve to a configured [`[models]`](#models) entry.
- The model it binds does not support the `effort` written on that entry.
- The reserved alias `inherit` becomes a pool candidate (written in `models` or expanded from `providers`).
- `follow_main` is not enabled and `models` and `providers` expand to zero candidates (for example, every selected provider currently has no configured models); the error names any `providers` entry that is not a configured provider.

Every spawn checks the current configuration, so an edit made mid-session applies from the next spawn. A `providers` entry that is not a configured provider is otherwise skipped; in the Desktop or Web settings it stays listed under Available models so it can be unchecked.
:::

## `model_overrides`

`model_overrides` overrides request parameters for the active model across every request sent to it (chat turns, subagents, context compaction, and so on); unset fields keep their defaults. Writing the table as `[modelOverrides]` is equivalent.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `temperature` | `number` | — | Sampling temperature for every request |
| `top_p` | `number` | — | Nucleus-sampling `top_p` for every request |
| `thinking_keep` | `string` | — | Preserved-thinking policy for subsequent requests; overrides `[thinking] keep` |
| `max_completion_tokens` | `integer` | — | Hard cap on completion tokens per request |
| `stream` | `boolean` | `true` | Whether to stream model requests; set to `false` for non-streaming requests (each request waits for one complete response instead of incremental chunks) on the OpenAI, Anthropic, OpenAI Responses, and Google GenAI protocols |

```toml
[model_overrides]
stream = false
```

Each field has a higher-priority environment-variable counterpart: `stream` maps to `KIMI_CODE_MODEL_STREAM`, and the rest map to `KIMI_MODEL_TEMPERATURE`, `KIMI_MODEL_TOP_P`, `KIMI_MODEL_THINKING_KEEP`, and `KIMI_MODEL_MAX_COMPLETION_TOKENS` — see [Environment variables](./env-vars.md#environment-switches).

::: warning Note
The official Anthropic SDK rejects non-streaming requests expected to run longer than 10 minutes (for example when `max_tokens` exceeds roughly `21333` or the model's non-streaming limit). When enabling `stream = false` for the Anthropic protocol, keep the output budget within the allowed range via the model's `max_output_size` or `max_completion_tokens`; for long thinking requests, also see `KIMI_CODE_LLM_HEADERS_TIMEOUT_MS`.
:::

## `thinking`

`thinking` sets the global default behavior for Thinking mode.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Whether Thinking is enabled by default for new sessions; set to `false` to force Thinking off |
| `effort` | `string` | — | Thinking effort: `low` / `medium` / `high` / `xhigh` / `max`; falls back to the model default when not in its supported list |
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
| `reserved_context_size` | `integer` | — | Tokens reserved for model output. Applies only to positive values smaller than the window |
| `compaction_trigger_ratio` | `number` | `0.85` | Context usage ratio that triggers automatic compaction; accepts values from `0.5` to `0.99` inclusive |
| `compaction_max_attempts` | `integer` | `5` | Maximum total attempts for a failing compaction request, including the initial attempt |

By default, automatic compaction starts when context usage reaches 85% of the window. If you also set `reserved_context_size`, compaction starts when usage reaches the ratio or the remaining space falls to the reserve, whichever happens first. To keep the previous 50,000-token reserve, set `reserved_context_size = 50000` under `[loop_control]`.

`max_steps_per_turn` can be overridden by the `KIMI_LOOP_MAX_STEPS_PER_TURN` environment variable, `max_attempts_per_step` by `KIMI_LOOP_MAX_ATTEMPTS_PER_STEP`, and `compaction_trigger_ratio` by `KIMI_LOOP_COMPACTION_TRIGGER_RATIO`; all take higher priority than the config file. The former `KIMI_LOOP_MAX_RETRIES_PER_STEP` variable is deprecated but still honored (with a startup warning) when the new one is unset.

Retries only apply to transient failures: connection errors, timeouts, HTTP 429 rate limits, and 5xx server errors. A 429 caused by an exhausted quota or insufficient account balance is not retried and fails immediately, since it cannot succeed until the account is recharged. If nothing answers at a provider address you configured and that address has not answered since Kimi Code started, the request also fails immediately, because the address may be wrong. Once the address has answered, losing the connection is treated as a network outage and retried.

## `auto_review`

`auto_review` configures experimental tool approval review for `Bash` and MCP tool calls in Ask When Needed and Never Ask modes. It is disabled by default. Set `KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW=1`, set `auto_review = true` under `[experimental.cli]` / `[experimental.desktop]`, or turn on **Tool approval review** in `/lab` or Settings > Lab to enable it.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `model` | `string` | Managed review model / Main model | Model alias used for independent review requests (uses the managed Kimi Code review model when signed in, otherwise follows the main model) |
| `effort` | `string` | — | Thinking effort for review requests; must be an effort the review model supports, or a configuration error is reported |
| `timeout_ms` | `integer` | `30000` | Review deadline in milliseconds, from `1000` to `120000` |

When no explicit permission rule applies, [trusted read-only MCP tools](../customization/mcp.md#trusting-read-only-tools) skip model review. The built-in desktop browser also skips review for device profiles, browser and tab state, and page text, element, and visual snapshots. Navigation, clicks, typing, uploads, browsing history, and download records still go through review.

Only `Bash` and MCP tool calls that no explicit rule approves and static analysis cannot prove safe are reviewed, including unmatched dangerous commands and ordinary write commands; other built-in tools such as `Edit` and `Write` skip review and keep the current permission mode's static result. Calls approved by your `allow` rules, approved for this session, allowed by organization-managed policy, or statically proven read-only `Bash` commands run directly without built-in guard prompts or review. Organization-managed `ask` rules always prompt you directly and are never delegated to the reviewer. Your explicit `ask` rules also prompt you directly in Ask When Needed mode (even for dangerous commands); in Never Ask mode they are delegated to the reviewer instead. A reviewer `allow` lets the call run, and a reviewer `deny` rejects the call without running in both Ask When Needed and Never Ask modes so the main agent can continue. A reviewer `escalate` (when user intent or action scope is ambiguous), a configuration or authentication error, or a review model blocked by [managed policy](./managed-policy.md) asks for your confirmation in Ask When Needed mode; in Never Ask mode the tool returns an error without running so the main agent can choose a safer alternative or ask in its reply. If the review times out, Kimi Code silently falls back to each mode's normal permission handling (for example, `kimi -p` runs the call as usual); if the reviewer is temporarily unavailable due to rate limits, service errors, invalid output, or a request that exceeds the model window, Kimi Code shows a warning and falls back to each mode's normal permission handling.

The reviewer receives the current organization-managed instructions in its system prompt, the current working directory, the current AGENTS.md snapshot, the user and parent instructions still in context after compaction (each user instruction carries up to the last 2,000 characters of the agent reply it answers), compaction summaries (used only to retain explicit boundaries, never to grant authorization), completed prior tool calls (including whether you approved them; `Edit` `old_string` values are capped at 3,000 characters while `new_string` is kept in full), and the pending tool's complete arguments and target Git working-tree status (probed only within the workspace and approved additional directories). Tool output text and media are not sent. A request that exceeds the model window fails that review.

Review requests resolve thinking effort independently of the main loop and global `[thinking]` settings, and do not borrow `[secondary_model]`. When `effort` is set, reviews use it. Otherwise, a thinking-capable review model defaults to its lowest non-`off` effort (`on` for toggle-only models, `off` for models without thinking), unaffected by `[thinking].enabled = false` or `[thinking].effort`. Higher efforts take longer; lower `effort` or raise `timeout_ms` if reviews time out.

```toml
[auto_review]
model = "kimi-code/kimi-for-coding-highspeed"
timeout_ms = 30000
```

## `prompt_prediction`

`prompt_prediction` controls next-prompt suggestions after a main agent turn completes normally (shown as a placeholder in an empty input box). It is enabled by default only in the TUI, desktop app, and web UI. Over ACP (`kimi acp`) and in the VS Code extension, it is disabled by default because those clients do not display suggestions yet; set `enabled = true` explicitly to opt in. In the TUI press `Tab` or `→` to insert a suggestion; in the desktop app and web UI you can also toggle it under **Settings > Agent & Sessions > Composer** (same setting, applied immediately). Non-interactive mode (`kimi -p`) and cancelled, failed, or blocked turns do not produce suggestions.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` (`false` over ACP and VS Code unless explicitly set) | Whether to predict the next prompt once a turn finishes and the session is idle; set to `false` to turn it off |

```toml
[prompt_prediction]
enabled = false
```

## `token_counting`

`token_counting` selects which context token count is reported externally, the value behind the context-size display. Internal logic (automatic compaction triggers, budgets, and overflow backoff) always uses both provider-reported usage and estimates, regardless of this setting.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `strategy` | `"measured+estimated" \| "measured" \| "estimated"` | `"measured+estimated"` | `measured+estimated` combines measured usage with an estimate of the unmeasured tail; `measured` reports provider usage alone, updated when a request completes; `estimated` is a pure estimate, for providers that do not report usage |

`strategy` can be overridden by the `KIMI_TOKEN_COUNTING_STRATEGY` environment variable, which takes higher priority than `config.toml`.

<a id="background"></a>

## `task`

`task` controls the concurrency behavior of background tasks (launched via the `Bash` tool or the `Agent` tool's `run_in_background=true` parameter). The legacy `background` section accepts the same fields. When both sections are present, a field set in `task` overrides the corresponding `background` value; fields omitted from `task` continue to use the legacy values.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `keep_alive_on_exit` | `boolean` | `false` | Whether to keep background `Bash` commands that are still running on this machine when the session closes or Kimi Code exits. Background subagents and commands in remote environments always stop. Kimi Code no longer manages a kept command: it shows as lost when you reopen the session, and you stop it yourself. In print mode, also a fallback when `print_background_mode` is unset (`true` = `drain`) |
| `kill_grace_period_ms` | `integer` | `5000` | Grace period in milliseconds after a task is asked to terminate; still-running tasks are force-stopped when it elapses |
| `bash_task_timeout_s` | `integer` | `0` | Default timeout (seconds) for background `Bash` tasks when the call omits `timeout`, also used to re-arm foreground commands moved to the background; unset or `0` (default) means no timeout, so tasks run until they finish on their own or are stopped manually. Explicit per-call `timeout` values are unaffected |
| `print_background_mode` | `"exit" \| "drain" \| "steer"` | `"steer"` | Print mode only: how pending background tasks are handled when the main agent's turn ends; `"exit"` exits immediately, `"drain"` waits for terminal states without feeding results back, `"steer"` injects completions as synthetic user messages steering new turns until none are pending |
| `print_wait_ceiling_s` | `integer` | `2147483` | Wall-clock ceiling (seconds) for the print-mode wait/steer loop; no effect outside print mode or with `"exit"` |
| `print_max_turns` | `integer` | `100000` | Maximum number of new turns triggered by background-task completions in `"steer"` mode; keeps the steering loop bounded |

`keep_alive_on_exit` can be overridden by the `KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT` environment variable, `bash_task_timeout_s` by `KIMI_CODE_BACKGROUND_BASH_TASK_TIMEOUT_S`, and `print_background_mode`, `print_wait_ceiling_s`, and `print_max_turns` by `KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE`, `KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S`, and `KIMI_CODE_BACKGROUND_PRINT_MAX_TURNS`; all take higher priority than either configuration section.

In print mode (`kimi -p "<prompt>"`), Kimi Code stays alive after the main agent's turn as long as background tasks are still pending: each completion is fed back to the main agent as a synthetic user message, steering it into a new turn (`print_background_mode = "steer"` by default), and the run exits once a turn ends with nothing pending. The loop is bounded by `print_wait_ceiling_s` and `print_max_turns`, both effectively unbounded by default. Background work is never killed by a wall-clock cap in print mode either: background `Bash` tasks default to no timeout (`bash_task_timeout_s = 0`), and subagents run without a timeout (`[subagent] timeout_ms` and `[swarm] timeout_ms` both default to `0` unless explicitly set), so only the model itself stops a task. Set `print_background_mode` to `"drain"` to wait for tasks without feeding results back, or `"exit"` to end the run as soon as the main agent finishes.

## `subagent`

`subagent` controls how subagents spawned by the `Agent` tool run.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `timeout_ms` | `integer` | `7200000` (2 hours) | Maximum wall-clock time (milliseconds) a single `Agent` subagent may run before it is settled as `timed_out`; `0` means no timeout |

`timeout_ms` can be overridden by the `KIMI_SUBAGENT_TIMEOUT_MS` environment variable, which takes higher priority than `config.toml`.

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
| `max_stdio_message_bytes` | `integer` | `33554432` (32 MiB) | Maximum size in bytes of a single newline-delimited message from a stdio MCP server; larger messages or unterminated streams close the connection and stop the server. Accepts `1` to `536870888`; applies to new connections |
| `default_deferred` | `boolean` | `true` | Global default for [loading tools on demand](../customization/mcp.md#loading-tools-on-demand): every MCP server's tools load on demand unless the server sets `deferred: false` in `mcp.json`, which always wins |
| `reconnect_initial_delay_ms` | `integer` | `5000` (5 seconds) | Initial delay in milliseconds before the first automatic reconnect attempt for an MCP server that is retrying a connection; the delay doubles after each failed attempt and starts over from this value only after a connection stays up for 60 seconds |
| `reconnect_max_delay_ms` | `integer` | `300000` (5 minutes) | Cap in milliseconds for the automatic reconnect backoff delay of MCP servers |

`startup_timeout_ms`, `startup_wait_ms`, `tool_timeout_ms`, and `max_stdio_message_bytes` can be overridden by the `KIMI_MCP_STARTUP_TIMEOUT_MS`, `KIMI_MCP_STARTUP_WAIT_MS`, `KIMI_MCP_TOOL_TIMEOUT_MS`, and `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES` environment variables respectively, which take higher priority than `config.toml`. See [MCP](../customization/mcp.md) for the full MCP server configuration.

`reconnect_initial_delay_ms` and `reconnect_max_delay_ms` can likewise be overridden by the `KIMI_MCP_RECONNECT_INITIAL_DELAY_MS` and `KIMI_MCP_RECONNECT_MAX_DELAY_MS` environment variables. Automatic reconnect applies to HTTP/SSE startup failures and to unexpected drops of established connections; stdio servers that fail their initial startup stay `failed` until manually reconnected. See [MCP](../customization/mcp.md).

## `skills`

Use `skills` to disable discovered Skills without editing or deleting their `SKILL.md` files. Declare one rule per `[[skills.config]]` entry:

```toml
[[skills.config]]
name = "review-pr"
enabled = false

[[skills.config]]
path = "/Users/me/.agents/skills/deploy/SKILL.md"
enabled = false
```

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | `string` | Either `name` or `path` | Matches by Skill name (case-insensitive) and disables every Skill with that name; plugin Skills can be written as `plugin:skill` |
| `path` | `string` | Either `name` or `path` | Matches a single Skill file by the absolute path to its `SKILL.md` (or flat `.md` file) |
| `enabled` | `boolean` | Yes | Set to `false` to disable; when multiple rules match the same Skill, the last matching rule wins |

Disabled Skills are omitted from the model context, slash-command completion, and client Skill lists, and cannot be invoked via `/skill:<name>` or the API. Changes take effect in the current session immediately; content already loaded into the conversation history is not removed. To only block automatic model invocation while keeping manual invocation, set `disableModelInvocation: true` in the `SKILL.md` frontmatter instead — see [Agent Skills](../customization/skills.md#disabling-a-skill).

## `identity`

Customizes how the agent identifies itself. Leave it unset and nothing changes.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | `string` | — | Display name the agent calls itself in the built-in system prompt (fills `${product_name}` in the built-in template; custom `SYSTEM.md` and agent files do not expand `${product_name}`) |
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

`disabled` can also be set via the `KIMI_CODE_TOOLS_DISABLED` environment variable (comma-separated, same semantics); when set it replaces this field wholesale and is never written back to the config file — handy for containers and CI where editing config is inconvenient. See [Environment variables](./env-vars.md#environment-switches).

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

`image` controls how images are compressed before being sent to the model, across every ingestion point (pasted or attached images, `Read` reads, images in MCP tool results, and so on). Images are stored losslessly when they enter the session and fitted once from the original when each model request is built for its delivery channel.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `max_edge_px` | `integer` | `2000` | Longest-edge ceiling in pixels; larger images scale down proportionally. Raising it preserves more detail at the cost of larger request bodies |
| `read_byte_budget` | `integer` | `512000` (500 KB) | Per-image byte budget when images are sent inline (base64-encoded in the request body); larger images are compressed before sending. Images uploaded to the model as files (for example with Kimi models) do not count toward the request body, so they are exempt and bounded only by `max_edge_px`; images read with `ReadMediaFile`'s `full_resolution` (available only in sessions created before media reading moved into [`Read`](../reference/tools.md#file-tools)) skip default fitting and are omitted with cropping guidance if they exceed the provider inline byte limit (or `read_byte_budget` when configured higher), or uploaded as-is when file upload is used |

Images that cannot be re-encoded (such as GIF, animated WebP, or images the decoder cannot read) skip compression and are sent inline as-is up to the provider's inline byte limit, regardless of `read_byte_budget`.

`max_edge_px` can be overridden by the `KIMI_IMAGE_MAX_EDGE_PX` environment variable and `read_byte_budget` by `KIMI_IMAGE_READ_BYTE_BUDGET`; both take higher priority than `config.toml`.

## `database`

`database` controls the embedded storage engine behind session indexing. Session indexing uses a single SQLite backend built on Node.js `node:sqlite` (stored at `database/session-index-v5.sqlite`) and is on by default. If the index is unavailable, Kimi Code automatically falls back to reading session files directly.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `base` | `boolean` | `true` | Use the built-in `node:sqlite` derived read model for session indexing; `false` reads session metadata files directly |

`base` can be overridden by the `KIMI_CODE_PERSISTENCE_MINIDB_READMODEL` environment variable, which takes higher priority than `config.toml`. Set `KIMI_CODE_SESSION_INDEX_WAL=0` to disable SQLite WAL mode (for example on network filesystems) and use rollback-journal mode with full synchronization instead.

The removed global-search keys `global_search`, `search`, `search_sync_session_cap`, and `search_sync_debounce_ms` are ignored with a warning. The same applies to `KIMI_CODE_GLOBAL_SEARCH`, `KIMI_CODE_SEARCH_WORKER`, `KIMI_CODE_SEARCH_SYNC_SESSION_CAP`, and `KIMI_CODE_SEARCH_SYNC_DEBOUNCE_MS` in the environment.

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

## `experimental`

`experimental` stores persistent overrides for Beta and Experimental features, isolated by host profile so CLI and Desktop toggles do not overwrite each other:

- `[experimental.cli]` — shared by the CLI TUI (`kimi`), `kimi web`, and `kimi rc`.
- `[experimental.desktop]` — shared by the Kimi Code desktop app and its Remote Control web session.

Within either sub-table, `beta = true` enables all `Beta`-stage features for that profile without overwriting individual boolean entries; `Experimental`-stage features must be enabled individually.

```toml
[experimental.cli]
beta = true
notify_user = true
tower = true

[experimental.desktop]
beta = false
notify_user = true
```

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
base_url = "https://api.moonshot.cn/v1/search"
api_key = "sk-xxx"

[services.moonshot_fetch]
base_url = "https://api.moonshot.cn/v1/fetch"
api_key = "sk-xxx"
```

## `permission`

`permission` sets permission rules that are automatically loaded when a session starts, controlling whether the Agent needs user confirmation before calling a tool. Rules are written as a `[[permission.rules]]` array of tables. Matching `deny` rules take precedence over matching `ask` rules, which take precedence over matching `allow` rules. Explicit `allow` rules and exact calls remembered via "Approve for this session" take precedence over built-in guards (dangerous commands, sensitive files, and git control paths) and run without guard prompts; in Never Ask mode, your own `ask` rules are overridden by automatic approval.

User rules are loaded from the user `config.toml` at session startup. For compatibility, legacy `turn-override` and `session-runtime` rules in the user config are silently ignored without a warning.

If the user `config.toml` cannot be read, parsed, or validated, sessions continue with default or last-known-good validated values, and error or warning diagnostics remain visible in config diagnostics and non-interactive outputs. Config writes remain blocked while the file cannot be read or parsed.

Project rules are read from `.kimi-code/local.toml` only in the local environment when the workspace is trusted, with an omitted `scope` defaulting to `project`. Remote project rules are not supported. Project rule changes take effect in a new session and are not hot-reloaded.

You can also set `dangerous_command_guard = false` under `[permission]` to turn off every built-in guard confirmation policy entirely: dangerous commands, access to sensitive files such as `.env` or `id_rsa`, and access to git control paths no longer ask for confirmation in Always Ask and Ask When Needed mode (these policies are never active in Never Ask mode); the default is `true`. An environment variable `KIMI_CODE_DANGEROUS_COMMAND_GUARD=false` overrides the file setting. With all built-in guards off, only `ask` rules you configured yourself can still prompt in Ask When Needed mode; in Always Ask mode, tools that are not auto-approved continue to prompt as before. The hard block that stops `Read`/`Write`/`Edit` from touching secret files stays in effect. Use this switch only for environments that already gate commands outside the agent.

To turn on the sensitive-file confirmation policy, set `sensitive_file_guard = true` under `[permission]` (default `false`, overridden by `KIMI_CODE_SENSITIVE_FILE_GUARD`). When enabled (and `dangerous_command_guard` is not `false`), direct file tools and Bash commands with literal sensitive operands or redirection targets (such as `cat .env` or `echo TOKEN=x > ~/.ssh/id_rsa`) ask for confirmation in Always Ask and Ask When Needed mode; explicit `allow` rules still take precedence. By default (or when set to `false`), these sensitive-file prompts are disabled while dangerous-command and git-control-path guards stay active, and the hard block that stops `Read`/`Write`/`Edit` from touching secret files stays in effect.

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

### Rules for files

The patterns of `Read`, `Write`, and `Edit` rules are paths. Relative patterns start at the working directory, and `~` is your home folder. To keep the Agent away from a folder, deny each tool that could touch it:

```toml
[[permission.rules]]
decision = "deny"
pattern = "Read(secrets/**)"

[[permission.rules]]
decision = "deny"
pattern = "Write(secrets/**)"

[[permission.rules]]
decision = "deny"
pattern = "Edit(secrets/**)"
```

- **Hidden files**: in `deny` and `ask` rules, `*` and `**` also match names that start with a dot. `Read(secrets/**)` covers `secrets/.token`, and `Write(**)` covers `.github/workflows/ci.yml`. In `allow` rules they do not, so write the dot yourself, for example `Write(.github/**)`. The same applies to rules for other tools: `Bash(rm *)` as a `deny` rule also covers `rm .env`.
- **Searches**: files covered by a `deny` rule for `Read` with a path are left out of `Grep` and `Glob` results. A `deny` rule for `Glob`, such as `Glob(secrets/**)`, leaves the file names out of `Glob` results only. `ask` rules do not affect search results.
- **Symbolic links**: `deny` and `ask` rules check both the path the Agent uses and the file it leads to. `allow` rules check only the path the Agent uses. If Kimi Code cannot tell where a path leads, for example because the target of a link is missing, every `deny` or `ask` rule with a path applies to it. If a pattern has a wildcard before a symbolic link, also add a rule with the real path.
- **Hard links**: a second name for the same file, made with a command such as `ln`, is not recognized. Add a rule for that name too.

::: warning Note
File rules do not apply to `Bash`. With the rules above, a command such as `cat secrets/token` or a script can still read the folder. MCP tools, custom tools, and hooks are not covered either. To keep files from commands as well, deny or ask about `Bash`, or run Kimi Code where those files are not accessible.
:::

::: tip
MCP server declarations are configured in `~/.kimi-code/mcp.json` or the project-local `.kimi-code/mcp.json`, not in `config.toml`. The interactive configuration entry point is `/mcp-config`; see [Model Context Protocol](../customization/mcp.md).
:::

## `environments`

`environments` declares remote environments — SSH hosts, Docker-compatible containers, or custom launcher commands — that sessions can bind to so the agent's tools execute in the target environment. See [Remote environments](../guides/remote-environment.md) for the feature walkthrough, boundaries, and limitations.

Each entry is keyed by its environment id: at most 64 characters, no leading or trailing whitespace, and `local` and `default` are reserved words. Within one entry, `type` and `command` are mutually exclusive.

Remote working directories must be absolute POSIX paths or Windows drive paths; relative paths and `~` are not expanded. See [Windows targets](../guides/remote-environment.md#windows-targets) for the Git Bash and launcher requirements.

The optional top-level `default` names the environment a session binds to when creation does not specify one. It must reference a configured entry, and that entry must set `defaultCwd` — a binding pairs an environment with a working directory, so a default without one would dangle. Without a `default`, those sessions start on the `local` environment. A TUI `/new` does not use this default: it keeps the current environment. See [Remote environments](../guides/remote-environment.md).

If the environment section is invalid, implicit session creation uses the last valid declarations when available instead of failing, or falls back to the local environment with a warning otherwise. This can change where commands run; check config diagnostics before relying on a configured remote environment.

### SSH entries

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `type` | `string` | Yes | `"ssh"` |
| `host` | `string` | Yes | SSH host; spawned through the system `ssh`, so `~/.ssh/config` (user, port, key, `ProxyJump`, `ControlMaster`) applies |
| `remoteBin` | `string` | No | Path to `kimi` on the target. Supports absolute paths with spaces, `~/` paths under the target account's home, or bare names on the target's `PATH`, such as `kimi`. When unset on POSIX, checks `~/.kimi-code/bin/kimi`, `command -v kimi`, and common install directories in one SSH pass and caches the working path. On Windows it defaults to `~/.kimi-code/bin/kimi.exe` |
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

## When configuration changes take effect

Different settings take effect at different times. With file watching enabled (the default: `[watch] enabled = true` and `KIMI_CODE_WATCH` not set to `false`), automatically detected changes apply without running `/reload`; when watching is disabled, run `/reload` after editing files externally. In all cases, the session's frozen top-level tool list and system prompt prefix are never rewritten in place; runtime tool and content changes are surfaced through reminders and on-demand `select_tools` loading.

| Tier | Settings | How it applies |
| --- | --- | --- |
| On save (reconciled immediately) | `[[hooks]]`, `mcp.json` and plugin MCP toggles, `AGENTS.md`, skill directories, subagent `.md` files, `[permission]`, `default_permission_mode`, `[tools]`, `[watch]` | Applies automatically on save when watching is enabled. Hooks use the new index on the next trigger; MCP servers connect/disconnect automatically and announce tool changes on the next step; `AGENTS.md`, skill, and subagent changes notify the model on the next step (newly spawned subagents use the latest definitions); once a capability such as KimiCU finishes installing, its previously failed plugin MCP servers reconnect automatically |
| Next step or next operation | `[mcp]` (timeouts and retry delays), `[loop_control]`, `[autoReview]`, `[token_counting]`, `[task]`, `[read]`, `[image]`, `[skills]`, `[subagent]`, `[swarm]` | Read at the next step's compaction check, the next connect/reconnect attempt, review, file read, image processing, or subagent dispatch |
| New session (or explicit switch) only | `default_model`, `[providers]`, `[models]`, `[secondary_model]`, `[thinking]`, `defaultCwd`, plugin `sessionStart` hooks, and experimental flags scoped to new sessions | Used by newly created sessions. Existing sessions keep the model and working directory bound at startup; switch models explicitly with `/model`. Plugin `sessionStart` hooks run only in a new session |
| Process restart required | `[database]`, `[services]`, runtime bindings in `[environments]`, and experimental flags that require a restart | Initialized when the process starts; exit and relaunch Kimi Code CLI after editing |

## `tui.toml`

Alongside `config.toml`, the CLI keeps terminal-UI and client preferences in a companion `tui.toml` in the same directory (`~/.kimi-code/tui.toml`, or `$KIMI_CODE_HOME/tui.toml` when overridden). It is created with defaults on first run, and the interactive commands `/config`, `/theme`, and `/editor` write to it for you, so you rarely need to edit it by hand. If the file is malformed, the CLI falls back to defaults and shows a notice instead of failing to start.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `theme` | `string` | `auto` | Color theme: `auto`, `dark`, `light`, or the name of a [custom theme](../customization/themes.md) |
| `language` | `string` | `en` | Language of the terminal UI: `en` (English) or `zh` (Simplified Chinese) |
| `tui_mode` | `string` | `fullscreen` | UI layout: `regular` renders into the terminal scrollback; `fullscreen` makes parts of the UI mouse-interactive for a smoother experience |
| `copy_on_select` | `boolean` | `true` | Fullscreen mode only: copy text as soon as you select it; you can also press `Ctrl+C` to copy |
| `wheel_scroll_lines` | `"auto" \| integer` | `"auto"` | Fullscreen mode only: lines scrolled per mouse-wheel event (`"auto"` or a positive integer); `"auto"` speeds up automatically when scrolling fast |
| `render_latex` | `boolean` | `true` | Render LaTeX math expressions in Markdown messages as Unicode text; `false` keeps the raw source |
| `disable_paste_burst` | `boolean` | `false` | Disable the non-bracketed paste-burst fallback that keeps rapid multi-line pastes from submitting line by line |
| `cache_expiry_hint` | `boolean` | `true` | On resume or when submitting after a long idle stretch, warn that the context cache may have expired and offer to compact or start a new session (v2 engine only) |
| `auto_session_title` | `boolean` | `true` | Let the TUI automatically generate a session title after the first completed turn; `false` opts out the TUI only, without affecting the global `auto_session_title` gate in `config.toml` |
| `follow_up_behavior` | `string` | `queue` | Whether `Enter` queues follow-ups (`queue`) or steers them into the running turn (`steer`) while the agent is working |
| `[editor].command` | `string` | `""` | External editor command for composing long input; empty falls back to `$VISUAL` / `$EDITOR` |
| `[notifications].enabled` | `boolean` | `true` | Whether desktop notifications are sent |
| `[notifications].notification_condition` | `string` | `unfocused` | When to notify: `unfocused` (only when the terminal is not focused) or `always` |
| `[upgrade].auto_install` | `boolean` | `true` | Whether new versions are installed automatically |
| `[transcript].tool_call_density` | `string` | `compact` | Tool call density in `fullscreen` mode: `compact`, `balanced`, or `detailed` |
| `[transcript].thinking` | `string` | `grouped` | Thinking folding in `fullscreen` mode: `grouped` or `ungrouped` |
| `[status_line].items` | `string[]` | `[]` | Built-in slots on the first footer line and their order: `mode`, `goal`, `model`, `tasks`, `cwd`, `git`, `tips`; unknown ids are skipped with a warning |
| `[status_line].command` | `string` | `""` | Custom status line command: its first stdout line replaces the footer, and a JSON snapshot is passed on stdin; capped at 300ms, throttled to once per second, failures fall back to the built-in layout |

<details>
<summary>Fields in the stdin JSON snapshot</summary>

Model, cwd, git branch, permission mode, plan mode, context usage, session id, version.

</details>

```toml
# ~/.kimi-code/tui.toml
theme = "auto" # "auto" | "dark" | "light" | custom theme name
# language = "en" # "en" | "zh"
# tui_mode = "fullscreen" # "fullscreen" | "regular"
copy_on_select = true # fullscreen only: false copies only when you press Ctrl-C
# wheel_scroll_lines = "auto" # fullscreen only: "auto" or lines per wheel event (e.g. 1, 2, 3, 5, 10)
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

[transcript] # fullscreen mode only
tool_call_density = "compact" # "compact" | "balanced" | "detailed"
thinking = "grouped" # "grouped" | "ungrouped"

# [status_line]
# items = ["mode", "goal", "model", "tasks", "cwd", "git", "tips"]
# command = "~/.kimi-code/statusline.sh"
```

Changes apply on the next start, or immediately with `/reload-tui` (which reloads only `tui.toml`). `/reload` reloads `config.toml` and the session without applying `tui.toml`.

## Project-local configuration

In addition to the user-level files under `~/.kimi-code`, Kimi Code reads a project-local configuration file at `<project-root>/.kimi-code/local.toml`. It holds settings that are specific to one project checkout and typically should not be shared with teammates.

Earlier versions of [`/add-dir`](../reference/slash-commands.md) wrote remembered directories to this file; current versions write them to the workspace registry in `~/.kimi-code/projects.json` instead, and `local.toml` is now a read-only legacy field that nothing writes to. Implicit workspaces are entered by directory in the terminal, and their sessions still merge `additional_dir` into the additional directories. Explicitly created managed workspaces no longer read it. To move legacy entries into the registry, use the import action in the client's create/edit workspace dialog. This action is backed by the local server's `GET /api/v1/workspaces/project-config-dirs`; imported entries are registry-managed and removals take effect immediately.

### `[workspace]`

The `[workspace]` table groups project-level workspace settings:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `additional_dir` | `array<string>` | No | Additional workspace directories (absolute paths, legacy compatibility field); written by older versions of `/add-dir` and never written by current versions; still merged for implicit-workspace sessions and ignored by managed workspaces |

```toml
[workspace]
additional_dir = ["/absolute/path/to/shared"]
```

If a path is missing or no longer points to a directory, Kimi Code skips it and shows a warning. You can still open the session and use the other directories. The path stays in `local.toml`. Reload the project after restoring the directory. Before importing the list manually, fix any invalid paths.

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
