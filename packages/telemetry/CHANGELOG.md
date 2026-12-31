# @moonshot-ai/kimi-telemetry

## 0.2.3

### Patch Changes

- [#7322](https://github.com/MoonshotAI/kimi-code/pull/7322) [`53035e7`](https://github.com/MoonshotAI/kimi-code/commit/53035e7db170a5b4a70e01dbe8540cf8579d3744) Thanks [@RealKai42](https://github.com/RealKai42)! - Send buffered telemetry events once on shutdown and store them for the next start when that fails, instead of waiting through the retry backoffs.

## 0.2.2

### Patch Changes

- [#6415](https://github.com/MoonshotAI/kimi-code/pull/6415) [`8480a91`](https://github.com/MoonshotAI/kimi-code/commit/8480a91027e96d0190b00277c9ddf22103897e75) Thanks [@7Sageer](https://github.com/7Sageer)! - Attach the active managed business workspace ID as the `business_id` envelope context field on telemetry events recorded while authenticated to a business workspace. The workspace is resolved from the access token's workspace-scoped `user_id` claim through a local cache of business IDs keyed by that user ID, filled when switching workspaces or by a single workspace lookup on a cache miss; stored OAuth credentials are unchanged.

- [#6416](https://github.com/MoonshotAI/kimi-code/pull/6416) [`b8303b0`](https://github.com/MoonshotAI/kimi-code/commit/b8303b0c02e4855c57e02a8cf348d0aecb800cbe) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the access token's workspace-scoped `user_id` claim as the telemetry payload `user_id` for events recorded while authenticated, falling back to the device-derived ID when logged out; buffered events keep the user ID they were recorded under and are sent in one request per user ID.

## 0.2.1

### Patch Changes

- [#5989](https://github.com/MoonshotAI/kimi-code/pull/5989) [`93a518d`](https://github.com/MoonshotAI/kimi-code/commit/93a518d9c492e8fdc5ba708004c8eec11fa1fefc) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove the unused `flushTelemetrySync` export.

- [#5964](https://github.com/MoonshotAI/kimi-code/pull/5964) [`c629186`](https://github.com/MoonshotAI/kimi-code/commit/c6291862dea986084ffadc6114e7fd0e753563f1) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove the unused git remote URL normalizer.

## 0.2.0

### Minor Changes

- [#3852](https://github.com/MoonshotAI/kimi-code/pull/3852) [`bbcdde0`](https://github.com/MoonshotAI/kimi-code/commit/bbcdde0b13a06fbadedca680ef565a5b01cb6c61) Thanks [@Grapedge](https://github.com/Grapedge)! - Add `setTelemetryEnabled` and an `initiallyEnabled` bootstrap option so hosts can pause and resume telemetry without re-initialization.
