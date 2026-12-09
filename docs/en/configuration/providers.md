# Providers and models

Kimi Code CLI supports connecting to multiple LLM platforms simultaneously: one-click login via the Kimi Code managed service, connecting Claude with an Anthropic API key, or connecting third-party inference services via the OpenAI-compatible protocol. Each provider corresponds to a specific API protocol; models are declared on top of providers with their own name, context length, and capabilities. This page explains how to configure each type of provider in `config.toml`.

## Supported provider types

The `type` field in the `providers` table determines which protocol implementation to use:

| Type | Protocol | Typical use |
| --- | --- | --- |
| [`kimi`](#kimi) | OpenAI-compatible | Kimi Code managed service, Kimi Platform API key |
| [`anthropic`](#anthropic) | Anthropic Messages | Claude model family |
| [`openai`](#openai) | OpenAI Chat Completions | OpenAI and compatible services, DeepSeek, Qwen, etc. |
| [`openai_responses`](#openai-responses) | OpenAI Responses API | OpenAI's newer Responses interface |
| [`bedrock`](#bedrock) | Anthropic Messages / OpenAI-compatible (per model) | Amazon Bedrock |
| [`google-genai`](#google-genai) | Google GenAI | Gemini API |
| [`google-ai-plan`](#google-ai-plan) | Google Interactions (per-user quota) | Google AI Pro/Ultra plan (experimental) |
| [`vertexai`](#vertexai) | Google GenAI on Vertex | Google Cloud Vertex AI |

All providers communicate with models in streaming mode by default. Capabilities such as thinking, vision, and tool use are matched automatically by model name prefix, so you typically do not need to declare them manually.

`deepseek` is not a separate type: it is a provider id that the CLI already knows, registered over the `openai` protocol. See [`deepseek`](#deepseek).

**Credential priority**: `api_key` or `api_key_env` (mutually exclusive alternatives — set exactly one) > `[providers.<name>.env]` sub-table key (only when neither is present) > if all are absent, startup fails with an error. Except for the explicitly declared `api_key_env`, the CLI does not fall back to shell environment variables for credentials. See [Config overrides: provider credentials](./overrides.md#provider-credentials).

## `/provider` — interactive provider management

Prefer not to edit TOML by hand? Type `/provider` in the TUI to open the **provider manager**, where you can interactively add, edit or remove providers.

![The /provider provider manager](../../media/provider-manager.jpg)

The manager displays providers as a list of entries grouped by source. Navigation:

- ↑/↓ to move the cursor, ←/→ to page
- `E` to edit the current provider, renaming included
- `d` to delete the current provider (with `[y/N]` confirmation)
- Press Enter on the `[ Add New Platform ]` row to add a new provider

Two import paths when adding (the third is manual entry, covered in the next section):

- **Known third-party provider**: fetches the model catalog from [models.dev](https://models.dev/), select a provider → enter an API key → select a default model. Vendors whose protocol the catalog does not declare (e.g. xai, openrouter, and other vendor-specific SDKs) are imported as OpenAI-compatible with a "guessed" note; when the catalog provides no usable endpoint, a base URL prompt appears first; proprietary protocols (Amazon Bedrock, Cohere) and unrecognized explicit protocols are refused. Deprecated and alpha-status models are excluded from the import list. If the public catalog is unreachable, the CLI falls back to a built-in snapshot of the catalog, so the import still works offline or in blocked networks
- **Custom registry (api.json)**: paste a custom registry URL and, for private registries, a Bearer token; the CLI automatically creates the `providers` / `models` entries. When a registry entry declares the `env` field (the name of the environment variable holding the API key), the CLI prints it as a hint — set `api_key_env` in `config.toml` yourself to use it. The binding is never automatic: the registry chooses both the variable name and the endpoint the credential is sent to, so it must not decide which of your secrets is read. For private registries the Bearer token itself is still stored as `source.apiKey` so the registry can be refetched on refresh. On later startup, providers from the same registry URL are refreshed together, so upstream provider additions, removals, and model metadata changes are synced.

  A registry model may also declare an `upgrade` object. `model` selects the replacement model in the same provider, `migration_markdown` supplies the explanation shown during migration (`{model_from}` and `{model_to}` in it are replaced with the model ids on import), and `retirement_at` is an optional RFC3339 timestamp or `null`. The field is stored on the corresponding model alias and returned by `GET /api/v1/models`, so clients can recover migration guidance whenever they reload the catalog. Refreshing syncs or removes this metadata and leaves the default model alone while the registry still lists it. When the registry drops the default model, the default moves to the `upgrade` target that model declared if the target still exists, keeping your thinking setting; otherwise the default and the thinking setting are cleared. Open sessions still using the dropped model switch to that target too, keeping their thinking level when the target supports it. To retire a model, declare `upgrade` on it first and keep it listed long enough for clients to refresh at least once, then remove it from the registry.

  On startup, the TUI prompts when the current model has a valid upgrade target, including after choosing a session to resume. The explanation is rendered as Markdown. The prompt waits until the editor is empty and no turn or dialog is active; if an approval or question interrupts it, it returns when the editor is idle again. Confirm with `Enter`; `Space` does not accept a migration. Accepting switches the model and keeps the current effort when the previous model supports thinking and the target supports that effort, otherwise the target's default effort is used; keeping the current model records the choice so that migration is not shown again. When the startup refresh finds that the registry dropped the default model, the TUI shows a warning and, if the current session uses that model, switches it to the replacement with the same effort rule, without asking.

  A registry provider entry may also declare optional `search_url` and `feedback_url` strings (stored as `search_url` and `feedback_url` on `[providers.<id>]`). When non-empty, `WebSearch` and `/feedback` for models under that provider send requests to those URLs authenticated with the provider's credential instead of requiring a managed Kimi Code OAuth login; omitting or removing a field disables it on the next refresh.

  These fields are a Kimi registry extension, not part of the models.dev schema:

  ```json
  {
    "search_url": "https://registry.example.com/v1/search",
    "feedback_url": "https://registry.example.com/v1/feedback",
    "models": {
      "current-model": {
        "id": "current-model-id",
        "upgrade": {
          "model": "new-model-id",
          "migration_markdown": "We recommend switching from {model_from} to {model_to}.",
          "retirement_at": "2027-01-01T00:00:00Z"
        }
      }
    }
  }
  ```

::: warning
Kimi Code OAuth managed accounts logged in via `/login` do not appear in `/provider`. Use `/login` and `/logout` to manage them.
:::

The same operations are also available in non-interactive environments via the shell command: [`kimi provider`](../reference/kimi-command.md#kimi-provider).

## Add or edit a provider manually with `/provider`

The two import paths above need a catalog or a registry. The third path fills the fields in directly: an internal gateway or a self-hosted inference service that [models.dev](https://models.dev/) does not list is fastest to set up here, and it needs no network.

In the `/provider` manager, move the cursor to the `[ Add New Platform ]` row and press Enter, then choose "Enter provider details manually". The fields match the official web UI:

| Field | Description |
| --- | --- |
| Provider ID | The key written to `[providers.<id>]`. Must start with a letter or number, and may only contain letters, numbers, spaces, hyphens and underscores |
| API protocol | One of the six types: `kimi`, `openai`, `openai_responses`, `anthropic`, `google-genai`, `vertexai`, listed under [Supported provider types](#supported-provider-types) |
| API key | Required when adding; written to `api_key`. When editing, the field is prefilled with the stored key, and clearing it deletes the stored credential (written as `api_key = ""`) |
| Base URL | Written to `base_url`; it cannot be empty. Switching the protocol to `anthropic` strips a trailing `/v1` |
| Models | At least one row. Each row carries the model ID (the alias in `[models."<id>/<model>"]`), context size (a positive integer written to `max_context_size`), display name (optional, written to `display_name`), and nine optional fields: `max_input_tokens`, `max_output_tokens`, `capabilities`, `support_efforts`, `default_effort`, `off_effort`, `adaptive_thinking`, the per-model `protocol` and the per-model endpoint `base_url` (blank inherits the provider endpoint). Optional fields are only written when you set them: leaving one blank omits the key rather than writing an empty value, and editing a row leaves fields the form does not present exactly as they were |

Keys and interaction:

- `Tab` / `Shift-Tab` / `↑` / `↓` move focus between Provider ID → API protocol → API key → Base URL → Models → Save, and `Enter` moves to the next item (inside the models list it edits the selected row, and on Save it submits)
- On the API protocol field, `←` / `→` or space cycles through the six types
- Inside the models list, `A` appends a row, `D` deletes the selected row (the last remaining row cannot be deleted), and `E` or `Enter` opens the row editor (model ID → context size → max input tokens → max output tokens → display name → capabilities → thinking efforts → default thinking effort → off effort → adaptive thinking; `Enter` on the last field writes the row back, `Esc` discards that row's edits). In the capabilities field `←` / `→` pick a name and space toggles it; on adaptive thinking space toggles directly
- The API key is masked by default; `Ctrl-R` reveals it
- `Esc` cancels the form without writing anything

Validation is the same rule set the CLI uses: an invalid provider ID, a missing key when adding, an empty base URL, no model rows at all, a context size that is not a positive integer, two rows sharing a model ID, a capability name outside the eight the engine knows, or a default thinking effort that is not in that row's `support_efforts` each show an inline message, keep everything you typed, and write nothing to the configuration file. The eight capability names are `image_in`, `video_in`, `audio_in`, `pdf_in`, `thinking`, `always_thinking`, `tool_use` and `dynamically_loaded_tools`; declaring `always_thinking` implies `thinking`. `support_efforts` is comma-separated and its **order is meaningful** — the default effort is the middle entry and the persistence ceiling is derived from the index — so the order you type is the order that is written, with duplicates collapsed. A blank `max_input_tokens` follows the context window rather than meaning "unlimited".

Saving writes `[providers.<id>]` and one alias per model in a single write, refreshes the runtime, and then opens the same default-model selector the catalog import uses (press `Esc` to skip it: the provider stays saved with no default model chosen). A newly created model alias carries `capabilities = [ "tool_use", "thinking" ]` and writes no `adaptive_thinking` — omitting it lets the engine infer adaptive thinking from the model name, which is what an anthropic-profile model already does, whereas forcing it on was wrong for the budget-style gateways people add by hand. A blank display name writes no `display_name`.

**Editing and renaming**: move the cursor to the provider's row in the manager list and press `E`. The form is prefilled from the last saved configuration, API key included. Saving **removes the old record first, then writes the new one** — that is what keeps a rename or a deleted row from leaving residue behind: the old model aliases and any dangling `default_model` / `default_provider` are cascaded away by the removal, and pointers that referenced this provider migrate to the new id as it is written. Fields outside the form (`env`, `custom_headers`, `source`, and per-row `overrides`, `reasoning_key`, `beta_api`, …) keep their values; a rename does not rewrite the references inside [`[secondary_model]`](./config-files.md#secondary_model).

A write is refused, with a message and no change to the configuration file, when the new provider ID is already taken by another provider or when a new alias would take over another provider's model. The form only knows the six protocols: a provider whose stored type is outside them reports an unsupported protocol and cannot be edited here.

A provider with a non-empty `oauth` (a Kimi Code managed account) renders read-only, with the footer saying it is managed by Kimi Code and cannot be edited here; use `/login` and `/logout` for those.

## Add or update a provider with `kimi provider create/update`

The shell equivalent of the same path: `kimi provider create` adds a provider by hand, and `kimi provider update` changes an existing one. Both share the field rules, validation and write logic with the form above, so a failure reads the same way and exits with status 1, leaving the configuration file untouched.

Every `create` option:

| Option | Description |
| --- | --- |
| `--id <id>` | Provider ID, same rule as the form |
| `--type <wire>` | API protocol, one of six: `kimi`, `openai`, `openai_responses`, `anthropic`, `google-genai`, `vertexai` |
| `--api-key <key>` | Credential, written to `api_key` |
| `--base-url <url>` | Endpoint, written to `base_url` |
| `--model <model>` | Model ID; the alias becomes `<id>/<model>` |
| `--max-context-size <tokens>` | Context window for that model, a positive integer written to `max_context_size` |
| `--display-name <name>` | Optional display name for the model |
| `--max-input-size <tokens>` | Optional prompt/input cap written to `max_input_tokens`; blank follows `max_context_size` |
| `--max-output-size <tokens>` | Optional output cap written to `max_output_tokens` |
| `--capabilities <list>` | Optional comma-separated capabilities; one of `image_in`, `video_in`, `audio_in`, `pdf_in`, `thinking`, `always_thinking`, `tool_use`, `dynamically_loaded_tools` |
| `--support-efforts <list>` | Optional comma-separated thinking efforts, weakest first (the order is written as given) |
| `--default-effort <name>` | Optional default effort; must be one of `--support-efforts` |
| `--off-effort <name>` | Optional effort value that means "thinking off" on the wire |
| `--adaptive-thinking` / `--no-adaptive-thinking` | Optional — write `adaptive_thinking = true`, or omit it; without either flag a new row omits it |
| `--clear-adaptive-thinking` | Optional — delete the stored `adaptive_thinking` key; wins over the two above |
| `--protocol <wire>` | Optional — per-model wire override: `none` drops the stored one back to the provider's type, the other two values write it; omitted keeps what was stored |
| `--beta-api` / `--no-beta-api` | Optional — write `beta_api = true` or `false`; omitted keeps the stored value. Only the Anthropic transport reads it, so the shared rules refuse `true` under any other protocol |
| `--clear-beta-api` | Optional — delete the stored `beta_api` key; wins over the two above |
| `--reasoning-key <key>` | Optional — name the wire field carrying reasoning content; an explicitly blank value clears it |
| `--model-base-url <url>` | Optional — override this model's endpoint; an explicitly blank value clears it |
| `--clear-overrides` | Optional — drop the alias's stored `overrides`, which the engine applies over every field above |
| `--api-key-env <name>` | Optional — store the NAME of the environment variable holding the credential instead of an inline key; an explicit empty value drops it. Cannot be combined with `--api-key` |
| `--provider-default-model <modelId>` | Optional — point this provider's own default at one of its model rows, written as `${id}/${model}` and refused when it names no row; an explicit empty value drops it. The top-level `default_model` is `--default`'s field |
| `--custom-header <k=v>` | Optional, repeatable — extra header, merged over the stored map, so naming one keeps every header this line does not mention; `--clear-custom-headers` drops the map |
| `--env <k=v>` | Optional, repeatable — extra environment variable, merged the same way; `--clear-env` drops the map |
| `--default` | Optional — also set `default_model` to `<id>/<model>` |
| `--json` | Optional — print the resulting `providers` and `models` as JSON, with API key plaintext stripped |

There is no "leave it blank and get a default" here: `--api-key`, `--base-url`, `--model` and `--max-context-size` must all be given explicitly. Any missing one ends the command with an error rather than guessing an endpoint or a context budget.

```sh
kimi provider create \
  --id demo \
  --type openai \
  --api-key YOUR_API_KEY \
  --base-url https://api.example.com/v1 \
  --model gpt-4.1 \
  --max-context-size 128000
```

On success it prints `Provider "demo" added.` plus that provider's model aliases. `create` does not set a default model unless you pass `--default`; you can also pick one later with `/model` in the TUI.

Every `update <providerId>` option:

| Option | Description |
| --- | --- |
| `<providerId>` | Positional — the provider id to change |
| `--new-id <id>` | Rename the provider |
| `--type <wire>` | Change the protocol; omitted, the stored value is kept |
| `--api-key <key>` | Change the credential; omitted, the stored key is kept (there is no flag to clear it) |
| `--base-url <url>` | Change the endpoint; omitted, the stored value is kept |
| `--model <model>` | Add or overwrite one model row: an existing row keeps the context size and display name you leave out, while a new model ID needs `--max-context-size` |
| `--max-context-size <tokens>` | Used together with `--model` |
| `--display-name <name>` | Used together with `--model`; omitted, the row keeps its current name |
| `--max-input-size <tokens>` | Used together with `--model`; an explicitly blank value clears `max_input_tokens` |
| `--max-output-size <tokens>` | Used together with `--model`; an explicitly blank value clears `max_output_tokens` |
| `--capabilities <list>` | Used together with `--model`; replaces the row's capabilities |
| `--support-efforts <list>` | Used together with `--model`; replaces the row's efforts, order as written |
| `--default-effort <name>` | Used together with `--model`; must be one of the row's `--support-efforts` |
| `--off-effort <name>` | Used together with `--model` |
| `--adaptive-thinking` / `--no-adaptive-thinking` | Used together with `--model`; `--no-adaptive-thinking` omits the key |
| `--default` | Point `default_model` at this run's model (the first row when `--model` is omitted) |
| `--json` | Print the resulting configuration as JSON, with API key plaintext stripped |

**Fields you leave out keep their stored values**; only `--model` changes the set of models. A model-row option that names optional fields without `--model` is an error rather than a silent drop, and a row option whose value is explicitly blank clears that key. A rename or a removed row goes through the same write path as the form: the old id is removed first (cascading its old aliases and dangling default pointers), then the new record is written, migrating `default_model` / `default_provider` to the new id while fields outside the form (`env`, `custom_headers`, `source`, `max_output_size`, …) survive.

```sh
# Rename and change the endpoint, keeping every other field
kimi provider update demo --new-id demo2 --base-url https://api2.example.com/v1

# Add (or update) one model row and make it the default model
kimi provider update demo2 --model gpt-4.1-mini --max-context-size 128000 --default
```

> `--type` accepts the six values above only; when it is omitted the stored type is kept as-is.

## `kimi`

For connecting to Moonshot AI's OpenAI-compatible interface, including the Kimi Code managed service and Kimi Platform API keys.

- Default `base_url`: `https://api.moonshot.ai/v1`
- Credential key names: `KIMI_API_KEY`, `KIMI_BASE_URL`
- Additional capability: supports video upload

```toml
[providers.kimi]
type = "kimi"
base_url = "https://api.moonshot.ai/v1"
api_key = "sk-xxxxx"
```

> When using the Kimi Code managed service, running `/login` automatically configures `base_url` and credentials, so no manual setup is needed.

## `anthropic`

For connecting to the Claude API. Standard Claude models automatically enable vision, tool use, and Thinking (where supported); custom or uncovered models need `capabilities` declared explicitly on `[models.<alias>]`.

- Default `base_url`: follows Anthropic SDK default
- Credential key names: `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`
- Default `max_tokens`: inferred per model. To override, set `max_output_size` on the model alias

```toml
[providers.anthropic]
type = "anthropic"
api_key = "sk-ant-xxxxx"

[models."claude-opus-4-7"]
provider = "anthropic"
model = "claude-opus-4-7"
max_context_size = 200000
# max_output_size = 32000  # optional; omit to use the model-inferred default
```

## `openai`

For connecting to the OpenAI Chat Completions protocol, as well as any third-party service compatible with that protocol (override `base_url` as needed).

Third-party reasoning models (DeepSeek, Qwen, One API, etc.) work out of the box: the CLI automatically handles native reasoning fields and `reasoning_effort` injection. If a compatible gateway returns reasoning in a non-standard field, set `reasoning_key` on the model alias to override. If a provider places reasoning in ordinary text using `<think>` or `<thinking>` tags, the CLI separates that block from the answer and applies the transcript's thinking display settings; literal tags inside JSON or code blocks remain text.

- Default `base_url`: `https://api.openai.com/v1`
- Credential key names: `OPENAI_API_KEY`, `OPENAI_BASE_URL`

```toml
[providers.openai]
type = "openai"
base_url = "https://api.openai.com/v1"
api_key = "sk-xxxxx"
```

## `deepseek`

A first-class provider for DeepSeek's own endpoint. It speaks the OpenAI Chat Completions protocol (so `type` is `openai`), but registering it under its own id gives the CLI the DeepSeek model family: the family output ceilings, the reasoning-replay rule, the ignored sampling parameters, and the family guidance. Without this entry those behaviours still apply by model name, but the endpoint has no declared default and you have to write `base_url` yourself.

- Default `base_url`: `https://api.deepseek.com`
- Credential key names: `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`
- Definition selection: the provider **id** `deepseek` selects this entry, so `type` stays `openai`. Omitting `base_url` falls back to `DEEPSEEK_BASE_URL` in the env table, then to the declared default.
- Family detection: any model id whose segment starts with `deepseek` (longest prefix wins), including provider-qualified and gateway shapes such as `deepseek/deepseek-v4` and `vendor/deepseek-proxy/foo`

```toml
[providers.deepseek]
type = "openai"
base_url = "https://api.deepseek.com"
api_key = "sk-xxxxx"

[models.deepseek-v4.1-flash]
provider = "deepseek"
model = "deepseek-v4.1-flash"
```

Requests to this family carry an explicit output ceiling when you set none (8192, or 65536 with thinking, or 131072 at `max` effort), so an endpoint whose own default is lower cannot silently truncate the answer. Set `max_output_size` on the model alias to override it.

## `openai_responses`

Corresponds to OpenAI's newer Responses API, always operating in streaming mode. Configuration is the same as `openai`.

- Default `base_url`: `https://api.openai.com/v1`
- Credential key names: `OPENAI_API_KEY`, `OPENAI_BASE_URL`

```toml
[providers.openai-responses]
type = "openai_responses"
base_url = "https://api.openai.com/v1"
api_key = "sk-xxxxx"
```

## `google-genai`

For connecting directly to the Google Gemini API. Thinking, vision, and multimodal capabilities are auto-detected by model name.

- Credential key name: `GOOGLE_API_KEY`

```toml
[providers.gemini]
type = "google-genai"
api_key = "xxxxx"
```

To route through a Gemini-compatible proxy or gateway, set `base_url` (or the `GOOGLE_GEMINI_BASE_URL` env var); when omitted, the SDK default `https://generativelanguage.googleapis.com` is used.

A trailing `/v1beta` is stripped before the request. The SDK then appends the API version and path itself (e.g. `/v1beta/models/<model>:generateContent`).

```toml
[providers.gemini]
type = "google-genai"
api_key = "xxxxx"
base_url = "https://your-gateway.example"
```

## `google-ai-plan`

Experimental. Signs in with a Google account that has an eligible Google AI Pro/Ultra plan and uses Google's per-user quota Interactions endpoint instead of a Gemini API key.

In the TUI, run `/login` and choose Google AI Pro/Ultra. From the CLI, run:

```sh
kimi login --provider google-ai-plan
```

The command writes a `google-ai-plan` provider and the `gemini-4-hydrogen` (default), `gemini-4-neon`, and `gemini-4-carbon` models, then sets Hydrogen as the default model. Thinking levels: Hydrogen and Neon accept `low`, `medium`, `high`, and `xhigh`; Carbon accepts up to `high`; thinking cannot be disabled. Google returns plan and daily-quota errors as normal provider failures, so an ineligible account fails at the first request rather than at login.

The provider is experimental and requires network access to `generativelanguage.googleapis.com`.

## `bedrock`

For connecting to Amazon Bedrock. One `bedrock` provider can serve models over the Anthropic Messages API or the OpenAI-compatible APIs — the wire protocol is inferred per model from the Bedrock model ID, so Claude, GPT, and Kimi models can share a single provider entry.

### Authentication

Providers with `type = "bedrock"` can use the standard [AWS CLI credential chain](https://docs.aws.amazon.com/cli/latest/userguide/cli-chap-configure.html) to generate short-lived bearer tokens from your ambient AWS credentials (from SSO, instance roles, environment variables, shared config, and so on). Just specify your AWS region and optionally a named [profile](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html#cli-configure-files-using-profiles):

```toml
[providers.bedrock]
type = "bedrock"

[providers.bedrock.env]
AWS_REGION = "us-east-1"
# AWS_PROFILE = "my-profile"   # optional named AWS CLI profile
```

Alternatively, you can use an [Amazon Bedrock API key](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html) instead by configuring it through `api_key`, `api_key_env`, or the `AWS_BEARER_TOKEN_BEDROCK` key in the `[providers.bedrock.env]` sub-table. However, for security AWS generally advises against using long-lived API keys. A configured key always takes precedence over the ambient credential chain.

The region must be resolvable from `AWS_REGION` or `AWS_DEFAULT_REGION` (in the sub-table or exported in the shell). Inferring a default region from `~/.aws/config` is not currently supported.

### Endpoint URLs

The base URL defaults to the regional `bedrock-runtime.<region>.amazonaws.com` endpoint — set `base_url` (or the `AWS_BEDROCK_BASE_URL` env key) only when you need a custom endpoint such as `bedrock-mantle`, a proxy, or a FIPS/dual-stack hostname. A custom `base_url` is the complete URL: it must include the wire path (`/anthropic` or `/openai/v1`) of the protocol your models serve, and the CLI uses it verbatim without appending a protocol suffix.

### Models and wire protocol

Bedrock model IDs use the form `<vendor>.<model>`, optionally with a cross-region inference profile prefix (`global.`, `us.`, `eu.`, …). The CLI infers the wire protocol from the model ID after stripping that prefix, choosing the API each model family actually serves on `bedrock-runtime`:

- `anthropic.*` → Anthropic Messages API
- `openai.gpt-oss*` → OpenAI Chat Completions API (the only OpenAI API these open-weight models serve on `bedrock-runtime`)
- other `openai.*` → OpenAI Responses API (the only API GPT-6 / GPT-5.6 models serve; OpenAI's preferred direction)
- `moonshotai.*` / `moonshot.*` → OpenAI Chat Completions API (recommended on the Kimi model cards)

Any other prefix defaults to the OpenAI Chat Completions API. To pick a different API for a model that serves more than one, set `protocol` on the model alias explicitly:

```toml
[models."sonnet"]
provider = "bedrock"
model = "global.anthropic.claude-sonnet-4-6"
max_context_size = 200000

[models."gpt-6"]
provider = "bedrock"
model = "global.openai.gpt-6-astra"   # infers the OpenAI Responses API
max_context_size = 1050000

[models."gpt-oss"]
provider = "bedrock"
model = "openai.gpt-oss-120b-1:0"     # infers the OpenAI Chat Completions API
max_context_size = 128000

[models."kimi-k3-responses"]
provider = "bedrock"
model = "global.moonshotai.kimi-k3"
protocol = "openai_responses"         # explicit override: Kimi K3 also serves the Responses API
max_context_size = 1000000
```

Most current Bedrock models require an inference profile ID (the `global.` / `us.` / … prefix) rather than the base model ID; check the [model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards.html) for your target models for full details of supported APIs and inference profiles.

## `vertexai`

Shares the same implementation as `google-genai`; setting `type = "vertexai"` switches to the Vertex AI access path.

Authentication follows the standard Google Cloud ADC flow (`gcloud auth application-default login` or a `GOOGLE_APPLICATION_CREDENTIALS` service account JSON); this part is unrelated to Kimi Code. **The project ID and region must be written in the `[providers.vertexai.env]` sub-table**. Simply `export GOOGLE_CLOUD_PROJECT` in the shell will not be read by the CLI.

```toml
[providers.vertexai]
type = "vertexai"

[providers.vertexai.env]
GOOGLE_CLOUD_PROJECT = "my-gcp-project"
GOOGLE_CLOUD_LOCATION = "us-central1"
```

```sh
gcloud auth application-default login   # one-time authentication
kimi
```

To route Vertex requests through a custom (e.g. proxied) endpoint, set `base_url` (or the `GOOGLE_VERTEX_BASE_URL` env var); when omitted, the SDK default regional `*-aiplatform.googleapis.com` host is used. A trailing `/v1beta1` is stripped before the request. The SDK appends `/v1beta1/publishers/google/models/…` itself.

## OAuth and credential injection

The Kimi Code managed service uses OAuth rather than static API keys. After running `/login`, the built-in authentication toolchain automatically writes and refreshes credentials, so no manual configuration is needed in `config.toml` for this.

## Next steps

- [Configuration files](./config-files.md) — full field reference for the `providers` and `models` tables
- [Config overrides](./overrides.md) — credential resolution priority rules for providers
- [Environment variables](./env-vars.md) — credential key names per provider type
