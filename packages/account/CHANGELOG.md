# @moonshot-ai/kimi-code-oauth

## 0.8.0

### Minor Changes

- [#7005](https://github.com/MoonshotAI/kimi-code/pull/7005) [`fb1c989`](https://github.com/MoonshotAI/kimi-code/commit/fb1c989c11b1ab63532e93aa0b096217b3ca2106) Thanks [@7Sageer](https://github.com/7Sageer)! - Add `requestClientConfigs` for single and batch requests with custom headers, cancellation and error classification. Keep the existing single-config disk cache and custom endpoint support.

- [#7090](https://github.com/MoonshotAI/kimi-code/pull/7090) [`52cceb1`](https://github.com/MoonshotAI/kimi-code/commit/52cceb18d5c5e6e05b6b1a2d3fbd35fbcfd8f906) Thanks [@7Sageer](https://github.com/7Sageer)! - Apply cloud-provided default subagent model pools as an effective `secondary_model` configuration overlay for signed-in Kimi Code users without a local pool.

### Patch Changes

- [#6964](https://github.com/MoonshotAI/kimi-code/pull/6964) [`0b940fa`](https://github.com/MoonshotAI/kimi-code/commit/0b940fae04ba8a6c7e8db824388ccd34ebfac269) Thanks [@liruifengv](https://github.com/liruifengv)! - Resolve cloud configuration URLs through the caller using the same region snapshot as the memory and disk cache keys.

- [#7234](https://github.com/MoonshotAI/kimi-code/pull/7234) [`165e523`](https://github.com/MoonshotAI/kimi-code/commit/165e523a958f5cbb0d371a8fa83a84ba08624622) Thanks [@RealKai42](https://github.com/RealKai42)! - Add a client config lookup that tells a config that does not exist from a request that failed.

- [#6961](https://github.com/MoonshotAI/kimi-code/pull/6961) [`2048d1d`](https://github.com/MoonshotAI/kimi-code/commit/2048d1db30400de430905f5d39d339efd6527169) Thanks [@liruifengv](https://github.com/liruifengv)! - Move feedback submission, updates and attachment upload clients into the harness feedback feature and share them with the server.

- [#6949](https://github.com/MoonshotAI/kimi-code/pull/6949) [`06ec49c`](https://github.com/MoonshotAI/kimi-code/commit/06ec49c9516ae162d5246cadb246c3825204d707) Thanks [@liruifengv](https://github.com/liruifengv)! - Move post-login model configuration and recovery into the harness while sharing the existing OAuth grant and device identity.

- [#6949](https://github.com/MoonshotAI/kimi-code/pull/6949) [`06ec49c`](https://github.com/MoonshotAI/kimi-code/commit/06ec49c9516ae162d5246cadb246c3825204d707) Thanks [@liruifengv](https://github.com/liruifengv)! - Separate OAuth environment and credential resolution from managed model discovery and configuration.

- [#6958](https://github.com/MoonshotAI/kimi-code/pull/6958) [`a405ba7`](https://github.com/MoonshotAI/kimi-code/commit/a405ba7895238502526935c0b6d1fdc37e8a7288) Thanks [@liruifengv](https://github.com/liruifengv)! - Move managed model discovery, registry updates, provider credentials and alias merging from account to the harness provider catalog.

- [#6876](https://github.com/MoonshotAI/kimi-code/pull/6876) [`65018d2`](https://github.com/MoonshotAI/kimi-code/commit/65018d20f0bf3ce248628c51a5ed385d559dcf0a) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep stored OAuth refresh tokens after non-grant HTTP 403 refresh failures instead of marking them revoked locally.

- [#6964](https://github.com/MoonshotAI/kimi-code/pull/6964) [`0b940fa`](https://github.com/MoonshotAI/kimi-code/commit/0b940fae04ba8a6c7e8db824388ccd34ebfac269) Thanks [@liruifengv](https://github.com/liruifengv)! - Centralize service region selection, local inference, endpoint profiles and region cache handling in the harness for shared use across hosts.

- [#6961](https://github.com/MoonshotAI/kimi-code/pull/6961) [`2048d1d`](https://github.com/MoonshotAI/kimi-code/commit/2048d1db30400de430905f5d39d339efd6527169) Thanks [@liruifengv](https://github.com/liruifengv)! - Move the session title HTTP client and its request contract tests into the harness title feature.

- [#6949](https://github.com/MoonshotAI/kimi-code/pull/6949) [`06ec49c`](https://github.com/MoonshotAI/kimi-code/commit/06ec49c9516ae162d5246cadb246c3825204d707) Thanks [@liruifengv](https://github.com/liruifengv)! - Move workspace model updates and sign-out cleanup into the harness while keeping credential changes and guarded writes in the same queue.

- [#6910](https://github.com/MoonshotAI/kimi-code/pull/6910) [`1ce1359`](https://github.com/MoonshotAI/kimi-code/commit/1ce1359e963be06bd8e2e2f4c8264fffeaf3c7c8) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `workspaceKindOf(identity)` and the `KimiWorkspaceKind` type to classify a resolved `KimiTokenIdentity` as `'business'`, `'personal'`, or `'unknown'`.

- [#7502](https://github.com/MoonshotAI/kimi-code/pull/7502) [`eadbe4f`](https://github.com/MoonshotAI/kimi-code/commit/eadbe4f991b67eecacc124984fed9209da9a98fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Tell the desktop app when the stored Kimi login is rejected: the account status reads as revoked, the app prompts once to sign in again, stops sends to Kimi models until then, and the failed turn offers "Sign in again" instead of "Continue".

- [#7502](https://github.com/MoonshotAI/kimi-code/pull/7502) [`eadbe4f`](https://github.com/MoonshotAI/kimi-code/commit/eadbe4f991b67eecacc124984fed9209da9a98fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Fail a model request at once with an authentication error when the stored Kimi login was rejected or is missing, instead of retrying it with backoff, and log the reason for every retried request. Browse the default plugin marketplace anonymously when the stored login was rejected, as when signed out.

- [#6919](https://github.com/MoonshotAI/kimi-code/pull/6919) [`bf22ee2`](https://github.com/MoonshotAI/kimi-code/commit/bf22ee2720b2ef0b080c73f9ddc01a1d07f5d59e) Thanks [@RealKai42](https://github.com/RealKai42)! - Let OAuth token transactions hold a caller-provided lock around each token request and stored-credential change.

- [#7522](https://github.com/MoonshotAI/kimi-code/pull/7522) [`4d810c5`](https://github.com/MoonshotAI/kimi-code/commit/4d810c5f260f264714fcba00c1b172fbd5080518) Thanks [@liruifengv](https://github.com/liruifengv)! - The terminal UI now asks you to run /login when your Kimi sign-in is no longer accepted, at startup and when a message fails, instead of printing the raw error.

- [#6885](https://github.com/MoonshotAI/kimi-code/pull/6885) [`ca9b43b`](https://github.com/MoonshotAI/kimi-code/commit/ca9b43b3143d3c4de1e7a4da46e3b9589e3c8aec) Thanks [@RealKai42](https://github.com/RealKai42)! - Take the cross-process lock on Windows too when refreshing, saving, or removing login credentials, and continue the refresh instead of throwing an uncaught error when that lock is lost.

- [#7236](https://github.com/MoonshotAI/kimi-code/pull/7236) [`51adfc4`](https://github.com/MoonshotAI/kimi-code/commit/51adfc4ea758cb61f3842324738ccc394cea597e) Thanks [@RealKai42](https://github.com/RealKai42)! - Validate with zod 4.6.7, and keep accepting stored records and payloads that leave out a field whose value may be undefined.

## 0.7.0

### Minor Changes

- [#6472](https://github.com/MoonshotAI/kimi-code/pull/6472) [`5787b63`](https://github.com/MoonshotAI/kimi-code/commit/5787b638d9485ecf2197556c7a46902c934d95aa) Thanks [@liruifengv](https://github.com/liruifengv)! - Store custom registry (api.json) credentials once per provider registry: importing writes a provider registry entry with the URL and key and points every imported provider at it with `registry`, refreshing fetches each registry with its own key and only manages the providers that belong to it, providers drop the `source` blob and keep a copy of the registry key on `api_key` / `api_key_env` that every key write updates for older versions, and a registry entry that collides with a provider configured outside that registry is reported as failed instead of overwriting it.

- [#6757](https://github.com/MoonshotAI/kimi-code/pull/6757) [`83e4f83`](https://github.com/MoonshotAI/kimi-code/commit/83e4f83b48099ff8508d9b61eaf0dff7cc897f49) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add managed quota reset card client methods, OAuth service hooks, and `/api/v1/oauth/quota-reset-cards` REST endpoints for listing available and 90-day historical cards, checking redemption eligibility, and redeeming a card.

### Patch Changes

- [#5522](https://github.com/MoonshotAI/kimi-code/pull/5522) [`a772738`](https://github.com/MoonshotAI/kimi-code/commit/a7727387bff42b050a7803b973893e75adb19255) Thanks [@7Sageer](https://github.com/7Sageer)! - Load the `auto_review` named client configuration for managed Kimi Code sessions and resolve the Auto Review model, thinking effort, and timeout as `[auto_review]` over the cloud defaults over the main model. Cloud defaults apply only when the main model is a managed Kimi Code model, are fetched once per review before a concurrency slot is taken, and fall back silently to the main model when the configuration is unavailable or names a model that is missing locally, does not support the named effort, or is blocked by managed policy. Like the default lowest effort, a cloud effort ignores `[thinking]` and `KIMI_MODEL_THINKING_EFFORT`. `[auto_review].timeout_ms` no longer defaults in the schema; the 30000 ms fallback applies at review time. The named client configuration client moves to `@moonshot-ai/kimi-code-account` and stays re-exported from `@moonshot-ai/kimi-code-product`.

- [#5522](https://github.com/MoonshotAI/kimi-code/pull/5522) [`a772738`](https://github.com/MoonshotAI/kimi-code/commit/a7727387bff42b050a7803b973893e75adb19255) Thanks [@7Sageer](https://github.com/7Sageer)! - Read the region once per cached named client configuration lookup, so switching regions while a lookup is in flight can no longer fetch from one region and cache the result under another region's entry.

- [#6474](https://github.com/MoonshotAI/kimi-code/pull/6474) [`3de2880`](https://github.com/MoonshotAI/kimi-code/commit/3de2880460f989d40fc886e4fe1328a850f96e3b) Thanks [@liruifengv](https://github.com/liruifengv)! - Skip registry entries listed in a provider registry's `exclude` list when refreshing, so providers the user deleted are not added back.

## 0.6.2

### Patch Changes

- [#6333](https://github.com/MoonshotAI/kimi-code/pull/6333) [`e960295`](https://github.com/MoonshotAI/kimi-code/commit/e960295e7677c4a5d687d2b268a17cd4aa2ccf18) Thanks [@liruifengv](https://github.com/liruifengv)! - Rename the internal workspace package `@moonshot-ai/kimi-code-oauth` (`packages/oauth`) to `@moonshot-ai/kimi-code-account` (`packages/account`) and update workspace dependencies, imports, and bundling references. Exported APIs, subpath exports, and runtime behavior remain unchanged.

- [#6415](https://github.com/MoonshotAI/kimi-code/pull/6415) [`8480a91`](https://github.com/MoonshotAI/kimi-code/commit/8480a91027e96d0190b00277c9ddf22103897e75) Thanks [@7Sageer](https://github.com/7Sageer)! - Attach the active managed business workspace ID as the `business_id` envelope context field on telemetry events recorded while authenticated to a business workspace. The workspace is resolved from the access token's workspace-scoped `user_id` claim through a local cache of business IDs keyed by that user ID, filled when switching workspaces or by a single workspace lookup on a cache miss; stored OAuth credentials are unchanged.

## 0.6.1

### Patch Changes

- [#5809](https://github.com/MoonshotAI/kimi-code/pull/5809) [`38b3655`](https://github.com/MoonshotAI/kimi-code/commit/38b3655b6e81b0733357cfa01f0bda170b413a2d) Thanks [@liruifengv](https://github.com/liruifengv)! - Notify callers when a login token is granted before managed config provisioning runs.

- [#6083](https://github.com/MoonshotAI/kimi-code/pull/6083) [`43ec981`](https://github.com/MoonshotAI/kimi-code/commit/43ec981b5a0cace18221dfd3e2f460d072f71515) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Accept empty business workspace names from the OAuth workspaces endpoint instead of failing with a malformed-response or schema validation error, and display unnamed business workspaces as "Not set" ("未设置" in Chinese) across the CLI, Desktop, Web, and VS Code workspace menus.

- [#5989](https://github.com/MoonshotAI/kimi-code/pull/5989) [`93a518d`](https://github.com/MoonshotAI/kimi-code/commit/93a518d9c492e8fdc5ba708004c8eec11fa1fefc) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove the unused `KIMI_CODE_PLATFORM` export.

- [#5964](https://github.com/MoonshotAI/kimi-code/pull/5964) [`c629186`](https://github.com/MoonshotAI/kimi-code/commit/c6291862dea986084ffadc6114e7fd0e753563f1) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove the unused managed Kimi Code provider check and the unused helper that removed an open platform's config.

## 0.6.0

### Minor Changes

- [#5562](https://github.com/MoonshotAI/kimi-code/pull/5562) [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546) Thanks [@Grapedge](https://github.com/Grapedge)! - Add workspace listing, profile lookup, and silent workspace switching for Kimi Code OAuth accounts.

### Patch Changes

- [#5741](https://github.com/MoonshotAI/kimi-code/pull/5741) [`7ed0981`](https://github.com/MoonshotAI/kimi-code/commit/7ed09816db7ae7c7887badbed9206d68592c1650) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Bound feedback storage part uploads to five minutes, raise upload URL and completion timeouts to 30s and 60s with bounded completion retries, support per-request proxy dispatchers, retry transient session export file locks while skipping locked non-core files, and report proxy, retry, and skipped-file counters in upload telemetry.

- [#5579](https://github.com/MoonshotAI/kimi-code/pull/5579) [`6c6021b`](https://github.com/MoonshotAI/kimi-code/commit/6c6021b89e556277b9456ab92f8c52e85143178a) Thanks [@Grapedge](https://github.com/Grapedge)! - Add managed OAuth workspace listing and switching endpoints, preserve upstream provider error codes on failed turns and OAuth profile responses, reload rotated OAuth refresh tokens in Remote Control tunnels, and clear cached Remote Control device sessions on workspace switches.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Custom registry imports and refreshes, and managed Kimi Code refreshes, keep the display name a user set on the provider.

## 0.5.1

### Patch Changes

- [#5300](https://github.com/MoonshotAI/kimi-code/pull/5300) [`fce3af9`](https://github.com/MoonshotAI/kimi-code/commit/fce3af9e694a5a572699546ebe8e28ccf004ed88) Thanks [@Grapedge](https://github.com/Grapedge)! - Support updating feedback and attaching files to an existing feedback ID.

## 0.5.0

### Minor Changes

- [#4209](https://github.com/MoonshotAI/kimi-code/pull/4209) [`9f0693b`](https://github.com/MoonshotAI/kimi-code/commit/9f0693becb63a329cbf764325688448e76f40922) Thanks [@liruifengv](https://github.com/liruifengv)! - Switch managed Kimi Code model listing to the unified /models schema: context length is read from `limit.context`, thinking capabilities from the `reasoning` object (`type: only | both | none`, with optional `effort.valid` / `effort.default`), image/video input from `modalities.input`, and dynamic-tool support from `tools.dynamic_load`. The legacy flat fields (`context_length`, `supports_reasoning`, `supports_image_in`, `supports_video_in`, `supports_thinking_type`, `think_efforts`, `supports_dynamic_tools`) are no longer read, and entries without a positive `limit.context` are rejected.

## 0.4.0

### Minor Changes

- [#2885](https://github.com/MoonshotAI/kimi-code/pull/2885) [`4a93f70`](https://github.com/MoonshotAI/kimi-code/commit/4a93f70aa2cf5f70a88b4f8eeb2e409aab2c8f59) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a browser-safe `./device` subpath export exposing the device-code flow's pure-fetch HTTP wrappers and flow config, so browser bundles can run OAuth sign-in without pulling in Node-only modules. Import from `@moonshot-ai/kimi-code-oauth/device`.

### Patch Changes

- [#2351](https://github.com/MoonshotAI/kimi-code/pull/2351) [`6be2697`](https://github.com/MoonshotAI/kimi-code/commit/6be26978b123bacf1c5ebce52bbeb6f7b7ff0629) Thanks [@7Sageer](https://github.com/7Sageer)! - Add `fetchChatTitle` for the managed platform `/tools` `chat_title` method: protocol headers, an 8s timeout, response validation, and structured failures.

## 0.3.0

### Minor Changes

- [#2382](https://github.com/MoonshotAI/kimi-code/pull/2382) [`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Rework the host identity type: rename `userAgentProduct` to `productName` and add a required `platform` field, so every host explicitly declares the `X-Msh-Platform` value it reports instead of silently inheriting the CLI's. OAuth requests now also send the product User-Agent (with the optional runtime suffix), so the OAuth host can tell client families and surfaces apart.

## 0.2.2

### Patch Changes

- [#399](https://github.com/MoonshotAI/kimi-code/pull/399) [`232ed87`](https://github.com/MoonshotAI/kimi-code/commit/232ed874d41de777e6ff9c539ac22d830d0b5c3a) - Keep managed OAuth credentials scoped to their configured authentication and API endpoints.

## 0.2.1

### Patch Changes

- [#335](https://github.com/MoonshotAI/kimi-code/pull/335) [`7284f30`](https://github.com/MoonshotAI/kimi-code/commit/7284f30479142fd66b1e8a731fd00198b1e8684f) - Fix custom registry provider handling during re-import. Prevent loss of multi-provider entries and remove stale providers along with their model aliases and default model references.

## 0.2.0

### Minor Changes

- [#264](https://github.com/MoonshotAI/kimi-code/pull/264) [`42bb914`](https://github.com/MoonshotAI/kimi-code/commit/42bb9141d8ee7023639f943dd4c6a0f6c8fa8945) - Add `/provider` command for managing AI providers, support custom registry imports, and introduce a tabbed model selector.

### Patch Changes

- [#274](https://github.com/MoonshotAI/kimi-code/pull/274) [`a1dfbfe`](https://github.com/MoonshotAI/kimi-code/commit/a1dfbfeb16bcad0c2c8faa232d6d1ce4a2681d57) - Clarify Kimi Platform API key login labels and prompt details.

## 0.1.2

### Patch Changes

- [#52](https://github.com/MoonshotAI/kimi-code/pull/52) [`064343a`](https://github.com/MoonshotAI/kimi-code/commit/064343a6e565a525fbf38b3a1f70f7ff0235a5ed) - Correct the `X-Msh-Platform` header value to `kimi_code_cli`.

- [#11](https://github.com/MoonshotAI/kimi-code/pull/11) [`15b018f`](https://github.com/MoonshotAI/kimi-code/commit/15b018fc84a36a9ebde598970e5b44bebe5d68c6) - Surface API-provided error messages during feedback, usage, login, and model setup failures.
