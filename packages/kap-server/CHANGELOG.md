# @moonshot-ai/kap-server

## 0.5.0

### Minor Changes

- [#5495](https://github.com/MoonshotAI/kimi-code/pull/5495) [`b30c31d`](https://github.com/MoonshotAI/kimi-code/commit/b30c31d5efa5f63975eb54bd64f8ed0c86a36905) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add `POST /api/v1/capabilities/{capability_id}:request-permissions` to reopen the macOS Computer Use permission prompt and return refreshed permission status without running capability installation. Explicit requests wait up to 240 seconds for the user, coalesce concurrent calls for the same capability, and treat wait timeouts as unfinished permission state rather than execution errors.

- [#5333](https://github.com/MoonshotAI/kimi-code/pull/5333) [`a731006`](https://github.com/MoonshotAI/kimi-code/commit/a731006e0204ffb2aafd5eb5b4f24996fbaaa3d8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Introduce surface-scoped `experimental` / `beta` / `ga` flag stages and profile-isolated `[experimental.cli]` / `[experimental.desktop]` config buckets (with legacy flat `[experimental]` TOML normalization), register `context_inspector`, `session_mentions`, and `sidebar_multi_tab` alongside canonical `notify_user` for desktop and web surfaces, add non-destructive `beta` master resolution, expose `experimental_beta` (including `profile`) and `experimental_features` on `GET /api/v1/meta`, and add one-time startup migration for existing `KIMI_CODE_EXPERIMENTAL_FLAG=1` `tower` setups; `wait_for` now defaults to disabled unless enabled via `[experimental.cli] wait_for = true` or `KIMI_CODE_EXPERIMENTAL_WAIT_FOR=1`.

- [#5579](https://github.com/MoonshotAI/kimi-code/pull/5579) [`6c6021b`](https://github.com/MoonshotAI/kimi-code/commit/6c6021b89e556277b9456ab92f8c52e85143178a) Thanks [@Grapedge](https://github.com/Grapedge)! - Add managed OAuth workspace listing and switching endpoints, preserve upstream provider error codes on failed turns and OAuth profile responses, reload rotated OAuth refresh tokens in Remote Control tunnels, and clear cached Remote Control device sessions on workspace switches.

- [#5204](https://github.com/MoonshotAI/kimi-code/pull/5204) [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d) Thanks [@Grapedge](https://github.com/Grapedge)! - Place sessions by git repository: `workspace_root` alone joins the repository's implicit workspace, and with `workspace_id` it may be anywhere in that repository. Changing an implicit workspace's primary directory returns `40941`.

- [#5663](https://github.com/MoonshotAI/kimi-code/pull/5663) [`5eb183d`](https://github.com/MoonshotAI/kimi-code/commit/5eb183d973d818688bf47b6cde5c84648e4b5c80) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add server-side UI preferences: `GET` and `PATCH /api/v1/ui-preferences`, `POST /api/v1/ui-preferences:import`, and a `ui_preferences` global WebSocket event. Preferences are stored in `ui-preferences.json` in the data directory and merged per key; a corrupted file is kept as `ui-preferences.json.bak` and the preferences start over.

### Patch Changes

- [#5394](https://github.com/MoonshotAI/kimi-code/pull/5394) [`4d833db`](https://github.com/MoonshotAI/kimi-code/commit/4d833dbe5d75f6ab208d4fb904280051ba6f8696) Thanks [@RealKai42](https://github.com/RealKai42)! - Honor prompt cancellation while a turn is starting and preserve subsequent queued prompts.

- [#5662](https://github.com/MoonshotAI/kimi-code/pull/5662) [`59b372d`](https://github.com/MoonshotAI/kimi-code/commit/59b372df009792c7f7208e58d2fc10bbfc11cd05) Thanks [@RealKai42](https://github.com/RealKai42)! - Report local directories with forward slashes on Windows and without trailing separators, including the `cwd` and `environment_cwd` of sessions pinned to a worktree or subdirectory, workspace `root` and `additional_dirs`, and the directory in duplicate-folder errors. `POST /sessions` compares `cwd`, `workspace_root` and the workspace root as directories, so spellings that differ only in separators, Windows letter case or a trailing separator are no longer rejected as conflicting or outside the workspace, and such a spelling of a removed workspace root returns 40409 like the stored spelling does. The KAP guide documents the path form; clients that find a workspace by comparing `root` with a native Windows path as a string must compare as directories instead, or they will not find managed workspaces.

- [#5478](https://github.com/MoonshotAI/kimi-code/pull/5478) [`e74f142`](https://github.com/MoonshotAI/kimi-code/commit/e74f14284ea59978506fa0bc7f704bc23c79c618) Thanks [@RealKai42](https://github.com/RealKai42)! - Record why a context compaction failed on `full_compaction.cancel` and project it as a failed compaction item with its `error` in KAP conversations.

- [#5657](https://github.com/MoonshotAI/kimi-code/pull/5657) [`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864) Thanks [@RealKai42](https://github.com/RealKai42)! - Send the current config warnings to each WebSocket client when it connects, instead of broadcasting them only once when the config first finishes loading.

- [#5725](https://github.com/MoonshotAI/kimi-code/pull/5725) [`318b207`](https://github.com/MoonshotAI/kimi-code/commit/318b2075ec9d86d7848ec4a85271656a139d2381) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Accept the user_menu source when creating global feedback.

- [#5741](https://github.com/MoonshotAI/kimi-code/pull/5741) [`7ed0981`](https://github.com/MoonshotAI/kimi-code/commit/7ed09816db7ae7c7887badbed9206d68592c1650) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Bound feedback storage part uploads to five minutes, raise upload URL and completion timeouts to 30s and 60s with bounded completion retries, support per-request proxy dispatchers, retry transient session export file locks while skipping locked non-core files, and report proxy, retry, and skipped-file counters in upload telemetry.

- [#5665](https://github.com/MoonshotAI/kimi-code/pull/5665) [`5292a6e`](https://github.com/MoonshotAI/kimi-code/commit/5292a6e21f16afdf07269fdcceeb468beed27ccf) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Record feedback attachment export, upload URL creation, part upload, and completion outcomes in telemetry, keeping upstream HTTP status codes on upload errors.

- [#5449](https://github.com/MoonshotAI/kimi-code/pull/5449) [`f89a339`](https://github.com/MoonshotAI/kimi-code/commit/f89a339b6d033fb5625b5ab5d7429dc89368a96c) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add `profile_revision` and `missing_model` to agent state so clients can order settings across `/profile` responses and `agent` frames, and deprecate the setting fields on prompt submissions.

- [#5332](https://github.com/MoonshotAI/kimi-code/pull/5332) [`3aa2588`](https://github.com/MoonshotAI/kimi-code/commit/3aa25882a5ec5673f3d725224af6ce527e176c85) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add the `:fork`, `:compact`, `:undo`, `:btw`, and `:restore` session actions to `/openapi.json` with their request and response schemas.

- [#5621](https://github.com/MoonshotAI/kimi-code/pull/5621) [`4e2b7e8`](https://github.com/MoonshotAI/kimi-code/commit/4e2b7e850202063e458df52b6682308514e33264) Thanks [@chengluyu](https://github.com/chengluyu)! - `/openapi.json` now lists each schema shared by several operations once under `components.schemas` and references it with `$ref`; request and response fields are unchanged.

- [#5724](https://github.com/MoonshotAI/kimi-code/pull/5724) [`46cb5b2`](https://github.com/MoonshotAI/kimi-code/commit/46cb5b2cafc694074d903753f9a2bb2f77efc523) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Absorb broken SSH host pipe errors and late RPC write failures after stream disposal instead of letting them escape as uncaught exceptions.

- [#5332](https://github.com/MoonshotAI/kimi-code/pull/5332) [`3aa2588`](https://github.com/MoonshotAI/kimi-code/commit/3aa25882a5ec5673f3d725224af6ce527e176c85) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add `requested_count` and `undoable_count` to the `data` of the 40911 error from `:undo`, document that `data` in `/openapi.json`, and mark the existing `requestedCount` and `undoableCount` as deprecated.

- [#5599](https://github.com/MoonshotAI/kimi-code/pull/5599) [`a271189`](https://github.com/MoonshotAI/kimi-code/commit/a27118918d9d170bf7b003d5a5dc058a0518d5e8) Thanks [@sailist](https://github.com/sailist)! - Keep withdrawn prompts out of turn-input matching and pair legacy steered follow-ups with their original messages before normalization for restoration, replay, and turn-based forks.

- [#5762](https://github.com/MoonshotAI/kimi-code/pull/5762) [`8b154cb`](https://github.com/MoonshotAI/kimi-code/commit/8b154cb6b06f007eb41cf072f0e6c853db3d6858) Thanks [@sailist](https://github.com/sailist)! - Include organization-managed policy fallback notices in session warnings after resuming a session.

- [#5573](https://github.com/MoonshotAI/kimi-code/pull/5573) [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339) Thanks [@RealKai42](https://github.com/RealKai42)! - The workspace skill listing resolves relative `extra_skill_dirs` entries against every workspace directory, matching session skill catalogs.

- [#5778](https://github.com/MoonshotAI/kimi-code/pull/5778) [`d9284c0`](https://github.com/MoonshotAI/kimi-code/commit/d9284c04e219b06c94dd627815940672811c23c7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Wait for plugin subagent profile reloads before plugin operations return.

- [#5206](https://github.com/MoonshotAI/kimi-code/pull/5206) [`c6dec96`](https://github.com/MoonshotAI/kimi-code/commit/c6dec96ae1713925ba8d02b09f1ecdb21c9d2cab) Thanks [@Grapedge](https://github.com/Grapedge)! - Rename the Workspace concept in code to Project; on-disk formats, KAP fields and behavior are unchanged.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - `POST /api/v1/providers:import_catalog` accepts an optional `display_name`: an omitted one keeps the name an existing provider has, and an empty one clears it.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - `PUT /api/v1/providers/{provider_id}` stores a changed `display_name` for a model the provider already has in that model's `overrides`, so provider model refreshes keep it; an omitted `display_name` clears the model's name.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - `POST /api/v1/providers` and `PUT /api/v1/providers/{provider_id}` accept an optional `display_name`, and provider responses return it; on `PUT`, an omitted `display_name` keeps the stored name and an empty one clears it. `PUT` keeps the alias keys of the provider's existing models when it edits a provider, so sessions and pointers that name them keep working, and only newly added models get `<provider>/<model>` keys. `new_id` is now marked deprecated in favor of `display_name`, and still renames the provider key together with its model aliases. Providers, models and the migrated default pointers are written in one config write. Creating a provider fails instead of overwriting when a generated model alias key already belongs to another provider, and editing fails when two of its models would end up with the same alias key.

- [#5649](https://github.com/MoonshotAI/kimi-code/pull/5649) [`da8bdbb`](https://github.com/MoonshotAI/kimi-code/commit/da8bdbb8a5ed87ec011ecac1e36803477a92a2da) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the optional `auto_review` field on tool call items and the `approval_detail` field on approval requests.

- [#5413](https://github.com/MoonshotAI/kimi-code/pull/5413) [`fdd8d24`](https://github.com/MoonshotAI/kimi-code/commit/fdd8d245aca7ec04ee65b53419e415804c6ba648) Thanks [@RealKai42](https://github.com/RealKai42)! - Invalidate shared session scans on deletion and order index writes so removed sessions stay out of list results.

- [#5720](https://github.com/MoonshotAI/kimi-code/pull/5720) [`02aedb3`](https://github.com/MoonshotAI/kimi-code/commit/02aedb3d4ebf42ec5aa46e71ea3fe744b903fe86) Thanks [@7Sageer](https://github.com/7Sageer)! - Retry SSH host connections after hostname resolution failures and add explicit host session recovery probes.

- [#5626](https://github.com/MoonshotAI/kimi-code/pull/5626) [`18fdf03`](https://github.com/MoonshotAI/kimi-code/commit/18fdf030913e8945702521bead84e69a91433192) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Keep implicit turn-input pairing within compatible origins while preserving explicit message identifiers.

- Updated dependencies [[`63338e9`](https://github.com/MoonshotAI/kimi-code/commit/63338e9d06ff31ca4a37c0af1dfba195ff66ab63), [`df01263`](https://github.com/MoonshotAI/kimi-code/commit/df012634965362680ac6169afa315b071d1f4d21), [`42dc696`](https://github.com/MoonshotAI/kimi-code/commit/42dc696f084a984c800d08bf1fe889f9d3a7d082), [`a4bc573`](https://github.com/MoonshotAI/kimi-code/commit/a4bc57319e1ed0840ab5a3217d718b23443fbce8), [`48d7cab`](https://github.com/MoonshotAI/kimi-code/commit/48d7cab2e9c97a22cd9bb985ef17798b7749b578), [`4d833db`](https://github.com/MoonshotAI/kimi-code/commit/4d833dbe5d75f6ab208d4fb904280051ba6f8696), [`59b372d`](https://github.com/MoonshotAI/kimi-code/commit/59b372df009792c7f7208e58d2fc10bbfc11cd05), [`b30c31d`](https://github.com/MoonshotAI/kimi-code/commit/b30c31d5efa5f63975eb54bd64f8ed0c86a36905), [`2def6b4`](https://github.com/MoonshotAI/kimi-code/commit/2def6b449c0cdf0192c13ec5b544ee04ec9e0efb), [`e74f142`](https://github.com/MoonshotAI/kimi-code/commit/e74f14284ea59978506fa0bc7f704bc23c79c618), [`c5d039d`](https://github.com/MoonshotAI/kimi-code/commit/c5d039d2ae29430712ecf6e7438e0e6b4f1f93fa), [`83fa756`](https://github.com/MoonshotAI/kimi-code/commit/83fa7566e55579a8b2978390fcbbe86aa62bbcac), [`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864), [`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864), [`df01263`](https://github.com/MoonshotAI/kimi-code/commit/df012634965362680ac6169afa315b071d1f4d21), [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546), [`cad77bf`](https://github.com/MoonshotAI/kimi-code/commit/cad77bfb1013efb72114e90f3cafef8a5d047535), [`10cbda8`](https://github.com/MoonshotAI/kimi-code/commit/10cbda8cc3f4e39e860caba6f321c26023a4e196), [`5b4fa96`](https://github.com/MoonshotAI/kimi-code/commit/5b4fa96cb8a2ac3bd9398e4d5ffba93b7e631d47), [`a731006`](https://github.com/MoonshotAI/kimi-code/commit/a731006e0204ffb2aafd5eb5b4f24996fbaaa3d8), [`90c3ca6`](https://github.com/MoonshotAI/kimi-code/commit/90c3ca6b01d2cd837b1f461eca4e6ecf4f316fe3), [`7ed0981`](https://github.com/MoonshotAI/kimi-code/commit/7ed09816db7ae7c7887badbed9206d68592c1650), [`5292a6e`](https://github.com/MoonshotAI/kimi-code/commit/5292a6e21f16afdf07269fdcceeb468beed27ccf), [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055), [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055), [`859b5f0`](https://github.com/MoonshotAI/kimi-code/commit/859b5f019c2f257821cad01377d687af84f3719c), [`6c6021b`](https://github.com/MoonshotAI/kimi-code/commit/6c6021b89e556277b9456ab92f8c52e85143178a), [`13b273f`](https://github.com/MoonshotAI/kimi-code/commit/13b273f487c2bbab214c77e1274a6846d7c7c8d0), [`a271189`](https://github.com/MoonshotAI/kimi-code/commit/a27118918d9d170bf7b003d5a5dc058a0518d5e8), [`3509858`](https://github.com/MoonshotAI/kimi-code/commit/3509858e33f0d3c870fd959965d796b3216a7669), [`d98f858`](https://github.com/MoonshotAI/kimi-code/commit/d98f858e15d2a0d45bc5142d1dc79b39feaa2a3d), [`d98f858`](https://github.com/MoonshotAI/kimi-code/commit/d98f858e15d2a0d45bc5142d1dc79b39feaa2a3d), [`c9ab894`](https://github.com/MoonshotAI/kimi-code/commit/c9ab8947206a48d3710b7edab03a5a180c617c9b), [`b8f4b35`](https://github.com/MoonshotAI/kimi-code/commit/b8f4b356dd6b000ec61f1f8c44348ced59bef0c9), [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284), [`8b154cb`](https://github.com/MoonshotAI/kimi-code/commit/8b154cb6b06f007eb41cf072f0e6c853db3d6858), [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284), [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284), [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284), [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284), [`25b3431`](https://github.com/MoonshotAI/kimi-code/commit/25b343109e15acaadcbc3df2457f6071ad2a3264), [`357a311`](https://github.com/MoonshotAI/kimi-code/commit/357a3118c5cebea4991fa4c6beb4d6db251499e5), [`4f4dde7`](https://github.com/MoonshotAI/kimi-code/commit/4f4dde7b8f008efa0483bde2ab3fb8111ddb1852), [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339), [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546), [`e3184e1`](https://github.com/MoonshotAI/kimi-code/commit/e3184e1590746e0f4ef853f6ad25947783625e69), [`d0a3bbe`](https://github.com/MoonshotAI/kimi-code/commit/d0a3bbe172a048a38228a6f15fb0434481f17cb6), [`d9284c0`](https://github.com/MoonshotAI/kimi-code/commit/d9284c04e219b06c94dd627815940672811c23c7), [`c6dec96`](https://github.com/MoonshotAI/kimi-code/commit/c6dec96ae1713925ba8d02b09f1ecdb21c9d2cab), [`9c57872`](https://github.com/MoonshotAI/kimi-code/commit/9c57872e91b33a5c0b01bb1458df7a6a675e64d5), [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d), [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d), [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d), [`6214c0a`](https://github.com/MoonshotAI/kimi-code/commit/6214c0afa366225f4b0bf27a60688c7b977b7963), [`0235ca0`](https://github.com/MoonshotAI/kimi-code/commit/0235ca0c06d0f80ea8324c3cb557c4fe99ce1403), [`4452ad9`](https://github.com/MoonshotAI/kimi-code/commit/4452ad9632d9535a36de34a1f90631179d0f2083), [`5f7f90a`](https://github.com/MoonshotAI/kimi-code/commit/5f7f90a98fe2e5d9ce21f1eabcb96699f26c7b93), [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d), [`8bf8ba3`](https://github.com/MoonshotAI/kimi-code/commit/8bf8ba3c8d50e4736dcdb9c0242a0d0546c0e50d), [`63ed5a8`](https://github.com/MoonshotAI/kimi-code/commit/63ed5a898fce429f14a74a36b372c0142c4039f7), [`a6ac07d`](https://github.com/MoonshotAI/kimi-code/commit/a6ac07d130dba5d9ab8e80e38d3e6dbd2be39cb0), [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339), [`da8bdbb`](https://github.com/MoonshotAI/kimi-code/commit/da8bdbb8a5ed87ec011ecac1e36803477a92a2da), [`1f5ed30`](https://github.com/MoonshotAI/kimi-code/commit/1f5ed305582cac356ccc514235c730f64c292aaf), [`fdd8d24`](https://github.com/MoonshotAI/kimi-code/commit/fdd8d245aca7ec04ee65b53419e415804c6ba648), [`e30834a`](https://github.com/MoonshotAI/kimi-code/commit/e30834aab1403b0c0ae687621a870fc48b7c7370), [`6173962`](https://github.com/MoonshotAI/kimi-code/commit/617396220423ccb1a3ef538567725f47be7075da), [`2c5ce9a`](https://github.com/MoonshotAI/kimi-code/commit/2c5ce9af4534e34101a5fc0b269f8e7375bce253), [`26c2240`](https://github.com/MoonshotAI/kimi-code/commit/26c22409910da4366029937ae24255d3ddbcd48c), [`46beafd`](https://github.com/MoonshotAI/kimi-code/commit/46beafd3da53441749d6d0ceadebad7f75b320e8), [`1f2f714`](https://github.com/MoonshotAI/kimi-code/commit/1f2f71446afd323119650e99b5466aaa29bc0ebb), [`74475df`](https://github.com/MoonshotAI/kimi-code/commit/74475dfb1a68effddb587ff05c10d843f46ffd77), [`ccbe111`](https://github.com/MoonshotAI/kimi-code/commit/ccbe111d7203de72eef4128ab478f13f92cec1f1), [`dae55c9`](https://github.com/MoonshotAI/kimi-code/commit/dae55c916d9ea10fea5853b1aa2522b2a8a141a3), [`2799623`](https://github.com/MoonshotAI/kimi-code/commit/27996233a18748d5644dc5d3fada4b0e98648be1), [`d4f14dd`](https://github.com/MoonshotAI/kimi-code/commit/d4f14dda086bdede47bd656386500981e2ba85a5), [`59dda4a`](https://github.com/MoonshotAI/kimi-code/commit/59dda4ada5a5f0b621d156e580fa9b9032b611bf), [`b31ad09`](https://github.com/MoonshotAI/kimi-code/commit/b31ad09c4fead200f583f520bdb2a2fe73fb7de0), [`932e6fe`](https://github.com/MoonshotAI/kimi-code/commit/932e6fe4ffa954d0d9d27b1d10c37a39a836e153), [`4d21e4d`](https://github.com/MoonshotAI/kimi-code/commit/4d21e4d4d148c673864c23176a5b5cf544336fc9), [`18fdf03`](https://github.com/MoonshotAI/kimi-code/commit/18fdf030913e8945702521bead84e69a91433192), [`5eb183d`](https://github.com/MoonshotAI/kimi-code/commit/5eb183d973d818688bf47b6cde5c84648e4b5c80), [`71b385b`](https://github.com/MoonshotAI/kimi-code/commit/71b385b4473233b0d636b10e6cf50d21497f6821), [`c90910b`](https://github.com/MoonshotAI/kimi-code/commit/c90910b77b2a7cfd82d3ed398f82361e4155020f), [`e88cccc`](https://github.com/MoonshotAI/kimi-code/commit/e88ccccfd8db7eed5c096b0fb2627e26c6195f99), [`8286e8f`](https://github.com/MoonshotAI/kimi-code/commit/8286e8f626bf56d5d56adec1e76f8a1cfb698b73), [`9304e3b`](https://github.com/MoonshotAI/kimi-code/commit/9304e3b26dc67cecbcdccc5c6af584f26713cf4c)]:
  - @moonshot-ai/agent-core-v2@0.7.0
  - @moonshot-ai/core@0.3.0
  - @moonshot-ai/kimi-code-oauth@0.6.0
  - @moonshot-ai/remote-control@0.0.4
  - @moonshot-ai/kimi-code-product@0.1.0

## 0.4.0

### Minor Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `workspace_root` to `POST /api/v1/sessions` to choose the project, and report `workspace_root`, `environment_id`, and `environment_cwd` on every session view plus `environment_cwd` on `GET /api/v1/sessions/{session_id}/environment`. The request `cwd` and `metadata.cwd`, the session `cwd`, and the environment `cwd` still work and are marked deprecated. A create request with neither `workspace_id` nor a project root now reports `workspace_root` in its 40001 details.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Expose `continuation` (`"turn"`, `"background"`, or `"none"`) on ended conversation turns in WebSocket frames and REST turn pages to indicate whether another turn follows, background tasks are still running, or all work has finished.

### Patch Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an allowlisted PUT /api/v1/fs:content endpoint for conditional text-file replacement.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Server shutdown now waits for the engine to finish disposing its services, so file watchers on the data and workspace directories are closed before shutdown completes.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Allow HTTPS image sources in the Content Security Policy for non-loopback web servers.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Report context items by where each message came from. User-role messages now come back as `user`, `reminder`, `skill`, or `compaction` items named after their source, and each thinking block, reply text, and tool call of a model message is listed as its own item with a `segment` field.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Append the content parts of an open step to the conversation without scanning the items already in its turn, so folding a step with many content blocks no longer takes quadratic time on the server's main thread.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `POST /api/v1/sessions/{session_id}/agents/{agent_id}:close` (advertised via `meta.capabilities.agent_close`) backed by `ISessionBtwService.close`, `IAgentLifecycleService.removeById`, and `ISessionMetadata.unregisterAgent` to abort and remove side-channel (`btw`) agents.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Report the session's own `cwd` in the `POST /api/v1/sessions` response and the pushed session-created frame, matching `GET`, the session list, and `:wait`, instead of the registered workspace root.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Accept `menu` as a global feedback source on `POST /api/v1/feedback`.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `POST /api/v1/sessions/{session_id}:continue` (advertised via `meta.capabilities.session_continue`) with error code `40940 TURN_NOT_CONTINUABLE` to continue an interrupted or non-blocked failed turn without inserting a synthetic user message.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `home_dir` to `GET /api/v1/meta`: the absolute path of the data directory the server runs on.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Reject a missing web asset build and a non-loopback bind without TLS before the server registers an instance or writes to the home directory, and release the instance registration and the agent engine when any later startup step fails, so a failed start no longer leaves a live instance entry or background writers in the home directory.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `GET /api/v1/sessions/{session_id}/context/summary`, `/context/items`, and `/context/items/{item_id}`, which return an unresolved read-only snapshot of the agent's system prompt, baseline tool definitions, and raw messages for context inspection and token estimation.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Report the pending interaction as it is at the moment a `session` update frame is sent over WebSocket, so a session frame no longer reports `pending_interaction: "none"` after the frame of an interaction that is still pending. The other fields of a frame pushed for an activity change still describe that change.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a `query` parameter to `GET /api/v1/sessions` that keeps sessions whose title or last prompt contains the text, case-insensitively, or whose id equals it.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the `model` parameter static in subagent tool schemas, deliver available subagent models via `<system-reminder>` messages instead of tool descriptions, and reject invalid or resume-time `model` arguments with explicit errors.

- Updated dependencies [[`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7), [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7)]:
  - @moonshot-ai/agent-core-v2@0.6.2
  - @moonshot-ai/core@0.2.0

## 0.3.3

### Patch Changes

- [#5212](https://github.com/MoonshotAI/kimi-code/pull/5212) [`2348f53`](https://github.com/MoonshotAI/kimi-code/commit/2348f531923616e250639bf66dcbf67c169ee4ab) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix sessions that could not open after their model became unavailable.

- [#5300](https://github.com/MoonshotAI/kimi-code/pull/5300) [`fce3af9`](https://github.com/MoonshotAI/kimi-code/commit/fce3af9e694a5a572699546ebe8e28ccf004ed88) Thanks [@Grapedge](https://github.com/Grapedge)! - Add routes for feedback, reply ratings, and opt-in uploads of media, session history, and desktop logs. Servers advertise support in `capabilities.feedback`.

- Updated dependencies [[`f81c924`](https://github.com/MoonshotAI/kimi-code/commit/f81c924b1d70f963b0dc094bcb6859e446c37a49), [`fce3af9`](https://github.com/MoonshotAI/kimi-code/commit/fce3af9e694a5a572699546ebe8e28ccf004ed88), [`fce3af9`](https://github.com/MoonshotAI/kimi-code/commit/fce3af9e694a5a572699546ebe8e28ccf004ed88)]:
  - @moonshot-ai/agent-core-v2@0.6.1
  - @moonshot-ai/kimi-code-oauth@0.5.1

## 0.3.2

### Patch Changes

- [#5176](https://github.com/MoonshotAI/kimi-code/pull/5176) [`07e6120`](https://github.com/MoonshotAI/kimi-code/commit/07e61204e5c08509b7957f0c473c981d0eb6865e) Thanks [@wbxl2000](https://github.com/wbxl2000)! - `POST /api/v1/sessions/{session_id}:wait` replies that a session is settled only after the records it wrote so far are on disk, so a server that crashes right after the reply restarts with the same turns.

- Updated dependencies [[`7b20daf`](https://github.com/MoonshotAI/kimi-code/commit/7b20daf7ce8c734ad6150c5f56a9c107e0ecb44f), [`129b224`](https://github.com/MoonshotAI/kimi-code/commit/129b2247f53edd6172144e10d8c339156be96548)]:
  - @moonshot-ai/core@0.1.1

## 0.3.1

### Patch Changes

- [#5102](https://github.com/MoonshotAI/kimi-code/pull/5102) [`0b73b62`](https://github.com/MoonshotAI/kimi-code/commit/0b73b629dea1a8918813d2e3eb46bb597a5dad32) Thanks [@7Sageer](https://github.com/7Sageer)! - Limit SSH project discovery to five seconds per host when aggregating workspace and session lists.

## 0.3.0

### Minor Changes

- [#4457](https://github.com/MoonshotAI/kimi-code/pull/4457) [`e2ad1dc`](https://github.com/MoonshotAI/kimi-code/commit/e2ad1dcf214337ecfb5ca160fa36d5ef73560ab6) Thanks [@liruifengv](https://github.com/liruifengv)! - Allow file listings to expose symlinked directories and optionally follow symlinks outside the workspace.

### Patch Changes

- [#4527](https://github.com/MoonshotAI/kimi-code/pull/4527) [`1853dae`](https://github.com/MoonshotAI/kimi-code/commit/1853dae4ff54b36da878a08c86a7088bde0114a8) Thanks [@liruifengv](https://github.com/liruifengv)! - Add batched, folder-scoped Git and pull request queries for multi-root workspace panels.

- [#4525](https://github.com/MoonshotAI/kimi-code/pull/4525) [`8019337`](https://github.com/MoonshotAI/kimi-code/commit/80193374ebb47973a97d21d0b4ce4c27128eee82) Thanks [@liruifengv](https://github.com/liruifengv)! - Bind marketplace plugin installs to the displayed archive digest and declare catalog errors consistently.

- Updated dependencies [[`e2ad1dc`](https://github.com/MoonshotAI/kimi-code/commit/e2ad1dcf214337ecfb5ca160fa36d5ef73560ab6), [`1853dae`](https://github.com/MoonshotAI/kimi-code/commit/1853dae4ff54b36da878a08c86a7088bde0114a8), [`8019337`](https://github.com/MoonshotAI/kimi-code/commit/80193374ebb47973a97d21d0b4ce4c27128eee82)]:
  - @moonshot-ai/agent-core-v2@0.6.0
  - @moonshot-ai/kimi-code-product@0.0.3
  - @moonshot-ai/remote-control@0.0.3

## 0.2.5

### Patch Changes

- Updated dependencies [[`9f0693b`](https://github.com/MoonshotAI/kimi-code/commit/9f0693becb63a329cbf764325688448e76f40922)]:
  - @moonshot-ai/kimi-code-oauth@0.5.0
  - @moonshot-ai/agent-core-v2@0.5.1
  - @moonshot-ai/kimi-code-product@0.0.2
  - @moonshot-ai/remote-control@0.0.2

## 0.2.4

### Patch Changes

- Updated dependencies [[`5b93669`](https://github.com/MoonshotAI/kimi-code/commit/5b936697670ed15444bcb4720bd91e6ee776a941), [`5b93669`](https://github.com/MoonshotAI/kimi-code/commit/5b936697670ed15444bcb4720bd91e6ee776a941)]:
  - @moonshot-ai/agent-core-v2@0.5.0
  - @moonshot-ai/remote-control@0.0.1

## 0.2.3

### Patch Changes

- Updated dependencies [[`f143130`](https://github.com/MoonshotAI/kimi-code/commit/f143130c072e9dba8d60ef40c49d4305b93ab2fe)]:
  - @moonshot-ai/agent-core-v2@0.4.2
  - @moonshot-ai/transcript@0.0.2

## 0.2.2

### Patch Changes

- [#2351](https://github.com/MoonshotAI/kimi-code/pull/2351) [`6be2697`](https://github.com/MoonshotAI/kimi-code/commit/6be26978b123bacf1c5ebce52bbeb6f7b7ff0629) Thanks [@7Sageer](https://github.com/7Sageer)! - Add `POST /api/v1/sessions/{session_id}/title/generate` with an optional `{ "force": true, "source": "user_prompts" | "first_turn" | "digest" }` body; unknown sessions return 40401 and unavailable generation (flag off, no managed login, no prompt yet, backend failure) returns the new 40923 SESSION_TITLE_UNAVAILABLE.

- Updated dependencies [[`6be2697`](https://github.com/MoonshotAI/kimi-code/commit/6be26978b123bacf1c5ebce52bbeb6f7b7ff0629), [`6be2697`](https://github.com/MoonshotAI/kimi-code/commit/6be26978b123bacf1c5ebce52bbeb6f7b7ff0629), [`4a93f70`](https://github.com/MoonshotAI/kimi-code/commit/4a93f70aa2cf5f70a88b4f8eeb2e409aab2c8f59), [`249d8fa`](https://github.com/MoonshotAI/kimi-code/commit/249d8faa3447427665185a900926d048213d2ac7)]:
  - @moonshot-ai/agent-core-v2@0.4.0
  - @moonshot-ai/kimi-code-oauth@0.4.0

## 0.2.1

### Patch Changes

- [#2572](https://github.com/MoonshotAI/kimi-code/pull/2572) [`6ba75a1`](https://github.com/MoonshotAI/kimi-code/commit/6ba75a173b595904bc70d0d7161de2f9b964c961) Thanks [@sailist](https://github.com/sailist)! - Add the global `event.config.warning` WebSocket event that pushes the current set of config warnings (deprecated config keys or environment variables in use) to every connection whenever it changes.

- [#2417](https://github.com/MoonshotAI/kimi-code/pull/2417) [`e22479a`](https://github.com/MoonshotAI/kimi-code/commit/e22479a62eed9c3b78a67b313f4332c2c0ba9670) Thanks [@liruifengv](https://github.com/liruifengv)! - Expose the effective experimental-flag map as `experimental_flags` on `GET /api/v1/meta`.

- [#2585](https://github.com/MoonshotAI/kimi-code/pull/2585) [`c396873`](https://github.com/MoonshotAI/kimi-code/commit/c39687318c64bf8a305a10bf9ca86ef6ef2c6656) Thanks [@sailist](https://github.com/sailist)! - Fix submitting answers to interactive question prompts being rejected when the model provider returns tool call IDs containing colons (some OpenAI-compatible gateways).

- [#2562](https://github.com/MoonshotAI/kimi-code/pull/2562) [`071b6a5`](https://github.com/MoonshotAI/kimi-code/commit/071b6a50d9c2ce9c4b45dc4d58dac1101b8c4f52) Thanks [@sailist](https://github.com/sailist)! - Serve v1 message history from the server layer and drop the engine-side legacy message adapter; the /api/v1 message contract is unchanged.

- [#2562](https://github.com/MoonshotAI/kimi-code/pull/2562) [`071b6a5`](https://github.com/MoonshotAI/kimi-code/commit/071b6a50d9c2ce9c4b45dc4d58dac1101b8c4f52) Thanks [@sailist](https://github.com/sailist)! - Assemble the session snapshot endpoint from the engine's services for both cold and live sessions, and remove the KIMI_SNAPSHOT_READER, KIMI_SNAPSHOT_TIMEOUT_MS, and KIMI_SNAPSHOT_CACHE_LIMIT environment knobs.

- Updated dependencies [[`071b6a5`](https://github.com/MoonshotAI/kimi-code/commit/071b6a50d9c2ce9c4b45dc4d58dac1101b8c4f52)]:
  - @moonshot-ai/agent-core-v2@0.3.1

## 0.2.0

### Minor Changes

- [#2382](https://github.com/MoonshotAI/kimi-code/pull/2382) [`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Require a `hostIdentity` when starting the server and derive the default outbound identity headers (User-Agent + `X-Msh-*`) from it, replacing the hardcoded CLI fallback. The `version` option is renamed to `serverVersion`, and session export manifests now record the host product version — plus an optional desktop version for desktop exports — instead of the engine version.

### Patch Changes

- Updated dependencies [[`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa), [`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa)]:
  - @moonshot-ai/kimi-code-oauth@0.3.0
  - @moonshot-ai/agent-core-v2@0.3.0

## 0.1.0

### Minor Changes

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Support custom agents defined as Markdown files with frontmatter, usable as the main agent or a sub-agent (v2 engine only).

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Add global tool gating to constrain which tools agents may use, with a per-session override (v2 engine only).

### Patch Changes

- [#2030](https://github.com/MoonshotAI/kimi-code/pull/2030) [`ec88d35`](https://github.com/MoonshotAI/kimi-code/commit/ec88d352e8f4dc5e8ffd1212f016138458f69893) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix catalog-imported Claude models being wrongly locked into always-on thinking, and stop offering a misleading thinking Off option for models that cannot truly disable reasoning (such as Gemini 3). Also normalizes configured thinking effort values and unifies context-usage reporting.

- [#2005](https://github.com/MoonshotAI/kimi-code/pull/2005) [`a3699dd`](https://github.com/MoonshotAI/kimi-code/commit/a3699dd6aa7b41efd3129a117007d195282379fd) Thanks [@7Sageer](https://github.com/7Sageer)! - Add an `active` flag to each tool in the server's tool listing API.

- Updated dependencies [[`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6), [`ec88d35`](https://github.com/MoonshotAI/kimi-code/commit/ec88d352e8f4dc5e8ffd1212f016138458f69893), [`37eda4e`](https://github.com/MoonshotAI/kimi-code/commit/37eda4e59aebc8ecafa91be3f43f971ed63963a3), [`37eda4e`](https://github.com/MoonshotAI/kimi-code/commit/37eda4e59aebc8ecafa91be3f43f971ed63963a3), [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6), [`71bcfba`](https://github.com/MoonshotAI/kimi-code/commit/71bcfba54a6836f4b6d4e26babde67576b293a64), [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6), [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6), [`b5efba7`](https://github.com/MoonshotAI/kimi-code/commit/b5efba7abcaf4041f81ec520097a61e6546e8c50), [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6)]:
  - @moonshot-ai/agent-core-v2@0.2.0

## 0.0.2

### Patch Changes

- [#1888](https://github.com/MoonshotAI/kimi-code/pull/1888) [`5ae60fa`](https://github.com/MoonshotAI/kimi-code/commit/5ae60fa6736b63b80bd764ef01d6c0334eb80595) Thanks [@sailist](https://github.com/sailist)! - Add a unified, agent-granular transcript rendering data layer and serve it from the v2 server: clients can fetch turn-paginated transcripts via `GET /sessions/{id}/transcript` and subscribe to per-agent transcript updates over the v1 WebSocket with per-connection granularity control (off / turn / block / delta). All transcript wire types are owned by the transcript package itself. `turn.started` now carries the turn's prompt text so live transcripts render the user input as soon as the turn opens.

- Updated dependencies [[`5ae60fa`](https://github.com/MoonshotAI/kimi-code/commit/5ae60fa6736b63b80bd764ef01d6c0334eb80595)]:
  - @moonshot-ai/transcript@0.0.1
  - @moonshot-ai/agent-core-v2@0.1.2

## 0.0.1

### Patch Changes

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix the v2 AskUserQuestion flow: answers now come back keyed by question text with option labels as values, aborting a turn or stopping a background question dismisses the pending question instead of leaking it, and duplicate question texts or option labels are rejected before the question is shown. The pending-question wire shape no longer carries a synthetic expires_at field.

- [#1638](https://github.com/MoonshotAI/kimi-code/pull/1638) [`7c889f3`](https://github.com/MoonshotAI/kimi-code/commit/7c889f3a960482cc9382203bda55d972b6fb6acd) Thanks [@RealKai42](https://github.com/RealKai42)! - In auto permission mode, plan exits are now marked as auto-approved (not user-reviewed) in both the tool result and the transcript, so the agent no longer treats automatic plan approval as a user signal to start executing.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Reorganize the agent execution environment into separate filesystem, process and tool domains.

- [#1636](https://github.com/MoonshotAI/kimi-code/pull/1636) [`8027fe2`](https://github.com/MoonshotAI/kimi-code/commit/8027fe291b03fbfce6dc60aa06f8699ad0976ec5) Thanks [@sailist](https://github.com/sailist)! - Make file tools able to reach skill directories outside the working directory in the v2 engine (experimental), and honor --skillsDir in v2 print mode and the server's skillDirs option.

- [#1601](https://github.com/MoonshotAI/kimi-code/pull/1601) [`dc309a7`](https://github.com/MoonshotAI/kimi-code/commit/dc309a7dfb38b6ef885b8ae80be51b49f8486207) Thanks [@kermanx](https://github.com/kermanx)! - Report the live (measured + estimated) context size in the v2 server's v1-compatible status stream instead of the measured-only count, which read 0 until the first model response of a session completed and could dip mid-turn while the context was being rewritten.

- [#1617](https://github.com/MoonshotAI/kimi-code/pull/1617) [`4ec2e7f`](https://github.com/MoonshotAI/kimi-code/commit/4ec2e7fab14ab89cddf77821082c3ff4911f737b) Thanks [@sailist](https://github.com/sailist)! - Run the local server (`kimi server run` / `kimi web`) on the agent-core-v2 engine by default — the `KIMI_CODE_EXPERIMENTAL_FLAG` opt-in is no longer needed, and the legacy v1 server package has been removed.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Reroute the blob store backend from the host filesystem to the pluggable storage layer, so server-only deployments no longer require a local filesystem implementation.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix the managed OAuth device-code login getting aborted when an unrelated provider refresh fires during the login flow.

- Updated dependencies [[`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`7c889f3`](https://github.com/MoonshotAI/kimi-code/commit/7c889f3a960482cc9382203bda55d972b6fb6acd), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`0527ca2`](https://github.com/MoonshotAI/kimi-code/commit/0527ca2267f8cf355d0c158953f3dbfc0c9692ac), [`1294a0e`](https://github.com/MoonshotAI/kimi-code/commit/1294a0e1ad739151573163505f9c58afb2d543e4), [`a4aae87`](https://github.com/MoonshotAI/kimi-code/commit/a4aae87cd9a240d3567601ed1a9aefaab540b075), [`0303b82`](https://github.com/MoonshotAI/kimi-code/commit/0303b82c3e691836163ecf906febfb6324c81d74), [`0527ca2`](https://github.com/MoonshotAI/kimi-code/commit/0527ca2267f8cf355d0c158953f3dbfc0c9692ac), [`8027fe2`](https://github.com/MoonshotAI/kimi-code/commit/8027fe291b03fbfce6dc60aa06f8699ad0976ec5), [`8027fe2`](https://github.com/MoonshotAI/kimi-code/commit/8027fe291b03fbfce6dc60aa06f8699ad0976ec5), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`0e0a6e9`](https://github.com/MoonshotAI/kimi-code/commit/0e0a6e9a5170c28c5e6809c1b2cf6d6f8904de73), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`96b8328`](https://github.com/MoonshotAI/kimi-code/commit/96b83281b2da3ee479b59e8a8da990708d1d6a30), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`5d1f904`](https://github.com/MoonshotAI/kimi-code/commit/5d1f9049cab84c0f40524a2382b085dfa976c866), [`003e583`](https://github.com/MoonshotAI/kimi-code/commit/003e583d865d40ae7dbeb0f1e6b3974a63781950), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`09c1c32`](https://github.com/MoonshotAI/kimi-code/commit/09c1c3296059255a5074fa5d4dbb22fef14cdef9), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6), [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6)]:
  - @moonshot-ai/agent-core-v2@0.1.0
  - @moonshot-ai/protocol@0.4.0
