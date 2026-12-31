# kimi-code-app

## 1.9.0

### Minor Changes

- [#6377](https://github.com/MoonshotAI/kimi-code/pull/6377) [`383a390`](https://github.com/MoonshotAI/kimi-code/commit/383a390d458c459909b5e07801633d340fd239b5) Thanks [@chengluyu](https://github.com/chengluyu)! - Replace the Changes tab with a read-only review panel that shows diffs inline across files. Switch between the last turn, uncommitted, staged, unstaged, a single commit, or the whole branch, jump between files with Cmd/Ctrl+F, and switch between unified and side-by-side layouts.

- [#7479](https://github.com/MoonshotAI/kimi-code/pull/7479) [`af71c22`](https://github.com/MoonshotAI/kimi-code/commit/af71c229be152c031ebbf62ff019968359821947) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show context usage and composition in the composer ring and session info by default, and remove the Lab toggle for it.

- [#6278](https://github.com/MoonshotAI/kimi-code/pull/6278) [`cdcac54`](https://github.com/MoonshotAI/kimi-code/commit/cdcac5494e321f463df4efc451a363807093a4f4) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an MCP tab to the Extensions page to view, add, edit, delete (with confirmation), authorize, and toggle MCP servers by global or project scope. Toggling or deleting a project MCP server updates that project's MCP configuration file.

- [#6278](https://github.com/MoonshotAI/kimi-code/pull/6278) [`cdcac54`](https://github.com/MoonshotAI/kimi-code/commit/cdcac5494e321f463df4efc451a363807093a4f4) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an Extensions page in the sidebar to browse the plugin marketplace and manage plugins, skills, and MCP servers; the Extensions entry in Settings jumps to this page in the main window.

- [#6278](https://github.com/MoonshotAI/kimi-code/pull/6278) [`cdcac54`](https://github.com/MoonshotAI/kimi-code/commit/cdcac5494e321f463df4efc451a363807093a4f4) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a Skills tab to the Extensions page to view global, project, plugin, and built-in skills, and toggle or delete custom skills (with confirmation). Open Extensions → Installed → Skills to manage them.

- [#7217](https://github.com/MoonshotAI/kimi-code/pull/7217) [`9cc0760`](https://github.com/MoonshotAI/kimi-code/commit/9cc07605d087d62199dc83d9b673b3e16600e60c) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add `ctx.backend.call` for private local Node.js plugin backends, `ctx.providers.register / unregister` for dynamic in-memory model providers (`http`, `acp`, and streaming `backend` transports with `effortWireModels`), lossless binary `ctx.net.fetch` with `AbortSignal`, `ctx.ui.saveFile`, binary image composer references, side-by-side page and `keepAlive` panel views, `activationEvents`, sandbox `ctx.i18n.t` and `setTitle`, and read-only workspace file, Git status, and rich session state APIs for UI extensions (enabled by default on Canary and Preview builds, or via `KIMI_CODE_EXPERIMENTAL_UI_PLUGINS=1` on Stable builds).

- [#7504](https://github.com/MoonshotAI/kimi-code/pull/7504) [`0eee75d`](https://github.com/MoonshotAI/kimi-code/commit/0eee75d918499e8ef1e0f88776192aa950e05970) Thanks [@sailist](https://github.com/sailist)! - Enable prompt prediction by default and move its switch from Lab to Settings > Agent & Sessions > Composer, backed by `[prompt_prediction] enabled` in `config.toml`; set `enabled = false` or turn the switch off to disable it.

- [#6769](https://github.com/MoonshotAI/kimi-code/pull/6769) [`8026418`](https://github.com/MoonshotAI/kimi-code/commit/80264186bbbca56273251ee3ca2b82c02426c3e8) Thanks [@7Sageer](https://github.com/7Sageer)! - Read images and videos directly with `Read` in new sessions instead of the separate `ReadMediaFile` tool, and remove its Lab toggle. Update permission rules and hook matchers that target `ReadMediaFile` to target `Read`.

- [#7378](https://github.com/MoonshotAI/kimi-code/pull/7378) [`d6b9726`](https://github.com/MoonshotAI/kimi-code/commit/d6b97267d9bf97b8094535bf7adbec9140c44115) Thanks [@RaphaelLi0611](https://github.com/RaphaelLi0611)! - Redesign the search dialog with All / Projects / Sessions filters and a result count. The All view lists your four most recently used projects, then your recent sessions, each under its own heading. Press ← / → to switch filters, or Tab once you've typed a query. A dot on a session's icon shows when it needs you, is running, failed, or is unread, and its pull request number appears before the time at the end of the row.

- [#6908](https://github.com/MoonshotAI/kimi-code/pull/6908) [`de9c1c0`](https://github.com/MoonshotAI/kimi-code/commit/de9c1c0a9ba3b12ac467cea7b4d662dbe41204ce) Thanks [@sailist](https://github.com/sailist)! - Replace forced session lock takeover with cooperative handoff requests, a confirmation step before ending another instance's background tasks, specific notices when takeover is declined or times out, and a read-only banner after this window loses the session.

- [#7081](https://github.com/MoonshotAI/kimi-code/pull/7081) [`291f852`](https://github.com/MoonshotAI/kimi-code/commit/291f852b1da97633f7e27df5f19d7e716b285b46) Thanks [@liruifengv](https://github.com/liruifengv)! - Redesign the Settings dialog with a top bar, grouped navigation, and linear setting rows, add a searchable multi-select model pool for subagents, split the models.dev catalog into a directory and an import step, and let you cancel an in-progress provider ID edit.

- [#6896](https://github.com/MoonshotAI/kimi-code/pull/6896) [`f328e73`](https://github.com/MoonshotAI/kimi-code/commit/f328e73afb1e9d1817fb4c2ce087d163026c3c1d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Open remote SSH workspaces and previewed files in local editors (VS Code, VS Code Insiders, Cursor, or Zed) from the chat header, workspace home, shortcut, and file preview Open in menus.

- [#6532](https://github.com/MoonshotAI/kimi-code/pull/6532) [`fba9543`](https://github.com/MoonshotAI/kimi-code/commit/fba95435ca69f5600bdca0d2c790667f2f5c5123) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Let experimental UI extensions run an agent prompt in one call with live streamed text, manage sessions, and answer tool approvals and questions after you grant the new approvals permission. Enable them under Settings > Lab > UI Extensions or via the `ui_plugins` experimental flag.

- [#6532](https://github.com/MoonshotAI/kimi-code/pull/6532) [`fba9543`](https://github.com/MoonshotAI/kimi-code/commit/fba95435ca69f5600bdca0d2c790667f2f5c5123) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add experimental sandboxed UI extensions with sidebar pages, session split panels, auto-sized collapsible session info cards, container-native unapproved permission gates, 360px permission confirmation and local-modification overwrite warnings, zero-version-bump instant hot reload, composer reference pill insertion, slash commands, `@` mention sources, and a persistent Plugin Dev mode toggle in the composer `+` menu and `/plugin-dev`. Enable them under Settings > Lab > UI Extensions or via the `ui_plugins` experimental flag.

### Patch Changes

- [#7440](https://github.com/MoonshotAI/kimi-code/pull/7440) [`37881e7`](https://github.com/MoonshotAI/kimi-code/commit/37881e730732395a5e6cc4dbbcfe3caf089d5c11) Thanks [@liruifengv](https://github.com/liruifengv)! - Show Agent, AgentSwarm, Skill, Cron, and NotifyUser tool card details as soon as each argument field finishes streaming instead of waiting for the full JSON argument, and keep raw partial JSON out of collapsed tool strips.

- [#6968](https://github.com/MoonshotAI/kimi-code/pull/6968) [`9813b01`](https://github.com/MoonshotAI/kimi-code/commit/9813b0165196d28346e22a69428f0ce68b582c9d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the approval card covering the end of the conversation when approvals come one after another.

- [#7177](https://github.com/MoonshotAI/kimi-code/pull/7177) [`a25e137`](https://github.com/MoonshotAI/kimi-code/commit/a25e1374eac4388326d5593a155b1a3e6d82b4f9) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix Tool approval review denying actions that were already authorized through an answer to a background question.

- [#7449](https://github.com/MoonshotAI/kimi-code/pull/7449) [`c8442cc`](https://github.com/MoonshotAI/kimi-code/commit/c8442ccc0ade5e95de1d02d4a7d3bead14be8622) Thanks [@sailist](https://github.com/sailist)! - Trigger prompt predictions in the backend once a turn has truly ended and share the result across every open client, fixing suggestions that stopped appearing after `/clear`, `/undo`, compaction, or forking and that only showed up on whichever client asked first.

- [#7389](https://github.com/MoonshotAI/kimi-code/pull/7389) [`f393d48`](https://github.com/MoonshotAI/kimi-code/commit/f393d48b56766522acbc2c963024e7b8e97ed35c) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the sidebar loading indicator getting stuck after switching sessions during context compaction.

- [#7415](https://github.com/MoonshotAI/kimi-code/pull/7415) [`071007d`](https://github.com/MoonshotAI/kimi-code/commit/071007daca75e5c4c40108f65225bdbb080e58e5) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix missing Bash commands in tool cards and chat search.

- [#6788](https://github.com/MoonshotAI/kimi-code/pull/6788) [`0d0afdc`](https://github.com/MoonshotAI/kimi-code/commit/0d0afdc3855c13008947433a995ccea04bce7ca7) Thanks [@RealKai42](https://github.com/RealKai42)! - On macOS and Linux, stop processes that commands started with `&` or `nohup` when you close the session or exit. Reloading the session keeps them running. Set `keep_alive_on_exit = true` under `[task]` to keep them running.

- [#6405](https://github.com/MoonshotAI/kimi-code/pull/6405) [`1b6ddef`](https://github.com/MoonshotAI/kimi-code/commit/1b6ddef94d6444e233cae5bfb8aa6cbb93878df6) Thanks [@sailist](https://github.com/sailist)! - Add an opt-in sensitive-file confirmation guard (`[permission] sensitive_file_guard`, default `false`, also configurable via `KIMI_CODE_SENSITIVE_FILE_GUARD`) that, when enabled in Ask When Needed mode, asks before Bash commands that directly read or write sensitive files such as .env or SSH private keys via literal paths.

- [#7024](https://github.com/MoonshotAI/kimi-code/pull/7024) [`f5dbd77`](https://github.com/MoonshotAI/kimi-code/commit/f5dbd770c18a65ea4022d54873ed9d2475b85343) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a session being marked as failed after a restart when a hook had blocked its latest message.

- [#7216](https://github.com/MoonshotAI/kimi-code/pull/7216) [`07e6bf7`](https://github.com/MoonshotAI/kimi-code/commit/07e6bf7479da0affb856d7d4c3b266109e74d294) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show the selected table rows instead of only the column headers in the quote preview when adding a partial table selection to the chat.

- [#7422](https://github.com/MoonshotAI/kimi-code/pull/7422) [`a60a428`](https://github.com/MoonshotAI/kimi-code/commit/a60a4286eb345a162309899c133d508a1cf09daf) Thanks [@Aries-441](https://github.com/Aries-441)! - Clarify cursor continuation and parameter conflicts in built-in browser tool parameter descriptions.

- [#7491](https://github.com/MoonshotAI/kimi-code/pull/7491) [`77f74dd`](https://github.com/MoonshotAI/kimi-code/commit/77f74ddaf31bc8ef6901037511e0aa830dffff95) Thanks [@7Sageer](https://github.com/7Sageer)! - With `auto_review` enabled, skip review for built-in browser state checks, device profiles, and page snapshots.

- [#7392](https://github.com/MoonshotAI/kimi-code/pull/7392) [`d9f8605`](https://github.com/MoonshotAI/kimi-code/commit/d9f86059205a48ac87f27e951f62fb1bf6a3270f) Thanks [@Aries-441](https://github.com/Aries-441)! - Read larger text snapshots in the built-in browser and show a clear notice when a snapshot stops before the end of the page.

- [#7343](https://github.com/MoonshotAI/kimi-code/pull/7343) [`77bacaa`](https://github.com/MoonshotAI/kimi-code/commit/77bacaa230df22953b9f6faa1aa3e6cc54348752) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep large local images cached when scrolling back through a conversation.

- [#7165](https://github.com/MoonshotAI/kimi-code/pull/7165) [`1961731`](https://github.com/MoonshotAI/kimi-code/commit/19617318e418958cb6dbfa4725e9cbd680f916ac) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add "Open in New Window" to the Canary PR preview dialog to run a preview's full app and backend in a separate process without restarting the current window.

- [#6927](https://github.com/MoonshotAI/kimi-code/pull/6927) [`6451b52`](https://github.com/MoonshotAI/kimi-code/commit/6451b52c0d93389745af4a1993c4e9a16f3b1ce5) Thanks [@sailist](https://github.com/sailist)! - Reconnect previously failed plugin MCP servers automatically when their backing capability (such as KimiCU) finishes installing, drop the remaining /reload and /new hints after capability installs, and document when config.toml changes take effect.

- [#6990](https://github.com/MoonshotAI/kimi-code/pull/6990) [`32b1234`](https://github.com/MoonshotAI/kimi-code/commit/32b123457f26f7be87c0c1f2b4018488f4de404e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix cards and dialogs that could flash fully visible for one frame before they fade in.

- [#7461](https://github.com/MoonshotAI/kimi-code/pull/7461) [`f245cc9`](https://github.com/MoonshotAI/kimi-code/commit/f245cc9153304cebc40beb352da65800c66ac76e) Thanks [@RealKai42](https://github.com/RealKai42)! - Reduce the wait to open or refresh Changes while background requests are running.

- [#6379](https://github.com/MoonshotAI/kimi-code/pull/6379) [`c86520e`](https://github.com/MoonshotAI/kimi-code/commit/c86520e06c52b9640f6c0f18991b38c2237c6db7) Thanks [@chengluyu](https://github.com/chengluyu)! - Comment on one line or drag across several in the Changes panel and attach the comment with its code to the composer, and add a Review changes button on turn file summaries that opens the Changes panel on that turn's edits.

- [#7355](https://github.com/MoonshotAI/kimi-code/pull/7355) [`58c7c31`](https://github.com/MoonshotAI/kimi-code/commit/58c7c3184859bd4747cea1fd8fe596852ad84d4d) Thanks [@RealKai42](https://github.com/RealKai42)! - Render large diffs in the Changes panel and long files in the file preview incrementally.

- [#7010](https://github.com/MoonshotAI/kimi-code/pull/7010) [`4925302`](https://github.com/MoonshotAI/kimi-code/commit/4925302111ff11389545f4f6defd76764cfe3fcb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the Changes view claiming there are no git changes while they are still being read or could not be read; it now says so and offers a retry.

- [#7175](https://github.com/MoonshotAI/kimi-code/pull/7175) [`9d5d1e7`](https://github.com/MoonshotAI/kimi-code/commit/9d5d1e7185de917b1a29b07e00f2129a12ddcbfb) Thanks [@RealKai42](https://github.com/RealKai42)! - Free the memory that closed sessions kept after running tools.

- [#7427](https://github.com/MoonshotAI/kimi-code/pull/7427) [`145dd87`](https://github.com/MoonshotAI/kimi-code/commit/145dd87f85f557ea5a8b4f8b2fec4bab119ba3f9) Thanks [@liruifengv](https://github.com/liruifengv)! - Queue new messages instead of steering them into the turn while context compaction is running.

- [#7455](https://github.com/MoonshotAI/kimi-code/pull/7455) [`e3e4ec4`](https://github.com/MoonshotAI/kimi-code/commit/e3e4ec47d08c45ba455aa2184877f738c6a8e062) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix a queued `/compact` being skipped immediately after automatic compaction finishes.

- [#6843](https://github.com/MoonshotAI/kimi-code/pull/6843) [`2cd39bb`](https://github.com/MoonshotAI/kimi-code/commit/2cd39bb912f35ffaad6d05f5df523ccb2ab956e5) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep the latest step, its tool results, and your pending message together when space allows after context compression.

- [#7091](https://github.com/MoonshotAI/kimi-code/pull/7091) [`d1d10fc`](https://github.com/MoonshotAI/kimi-code/commit/d1d10fc56611772cce70387bb33f936c46dc89c8) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep earlier completed requests, prior summaries, and standing user preferences in context compaction summaries instead of pruning details outside the immediate next step.

- [#7067](https://github.com/MoonshotAI/kimi-code/pull/7067) [`14af8d0`](https://github.com/MoonshotAI/kimi-code/commit/14af8d0c8bf2fc1d8f088a0724d576e41892ff1f) Thanks [@7Sageer](https://github.com/7Sageer)! - Reject tool calls during context compaction and retry once instead of persisting a truncated transitional reply as the summary.

- [#7388](https://github.com/MoonshotAI/kimi-code/pull/7388) [`eabdbfa`](https://github.com/MoonshotAI/kimi-code/commit/eabdbfa5e3e1937e69457435b77e1590d63f05eb) Thanks [@7Sageer](https://github.com/7Sageer)! - Accept completed context compaction summaries that start with `<summary>` and stop cleanly without a closing `</summary>` tag.

- [#6855](https://github.com/MoonshotAI/kimi-code/pull/6855) [`fe12ec3`](https://github.com/MoonshotAI/kimi-code/commit/fe12ec39e07cee158a6293907d013664aba23024) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the message box no longer taking focus when switching sessions after opening a session that waits for an approval or an answer.

- [#7431](https://github.com/MoonshotAI/kimi-code/pull/7431) [`db5d93e`](https://github.com/MoonshotAI/kimi-code/commit/db5d93ebd8829826918747368637f82adef58f50) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix media thumbnails in the message composer flickering while typing.

- [#6918](https://github.com/MoonshotAI/kimi-code/pull/6918) [`59712cb`](https://github.com/MoonshotAI/kimi-code/commit/59712cbfdcff2ee0d0a19c9b62814768e81d7fb3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix successful edits being lost when several agents change the same file at the same time.

- [#6868](https://github.com/MoonshotAI/kimi-code/pull/6868) [`d98a637`](https://github.com/MoonshotAI/kimi-code/commit/d98a6374bf6fb72a2ecc8a2c591247d045a19122) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the reason, line, and column when `config.toml` has a syntax error.

- [#7556](https://github.com/MoonshotAI/kimi-code/pull/7556) [`0f4884d`](https://github.com/MoonshotAI/kimi-code/commit/0f4884dc1e18ca200c80442c1541fe15798579a8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the context usage card opening by itself over the message input after a plan is rejected.

- [#7335](https://github.com/MoonshotAI/kimi-code/pull/7335) [`73952c2`](https://github.com/MoonshotAI/kimi-code/commit/73952c2a711a30a407e73f98312b36cea5e5b163) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop automatically sending device IDs and hostnames to third-party Kimi-compatible model providers.

- [#6893](https://github.com/MoonshotAI/kimi-code/pull/6893) [`792f88a`](https://github.com/MoonshotAI/kimi-code/commit/792f88ae39ceba796cba63971e0824b6166103b3) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show marketplace icons on the Installed tab for plugins installed from plugin-provided marketplaces.

- [#7060](https://github.com/MoonshotAI/kimi-code/pull/7060) [`1b73a93`](https://github.com/MoonshotAI/kimi-code/commit/1b73a9375bbed05b94b26ba5257190504c17ecea) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support plugin-rendered custom marketplace tab views in Extensions (`ui_plugins` experimental feature), skip redundant confirmation dialogs when upgrading installed plugins without new permissions or local edits, and allow approved marketplace plugins to export installed plugin packages as `.zip` archives.

- [#6860](https://github.com/MoonshotAI/kimi-code/pull/6860) [`0a86d22`](https://github.com/MoonshotAI/kimi-code/commit/0a86d22d4d537d5aaac880dbc4f25b554fe6c92f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show plugin-contributed custom marketplaces as top-level tabs alongside Marketplace and Installed in Extensions.

- [#7421](https://github.com/MoonshotAI/kimi-code/pull/7421) [`481a44d`](https://github.com/MoonshotAI/kimi-code/commit/481a44d49d8bab1904edddcca86d49de1e5e9b68) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show thinking effort in the request debug line below replies when debug mode is enabled.

- [#7008](https://github.com/MoonshotAI/kimi-code/pull/7008) [`a74a7bd`](https://github.com/MoonshotAI/kimi-code/commit/a74a7bd58fcf7d0584f257f06a0f09f9990b8678) Thanks [@RealKai42](https://github.com/RealKai42)! - `deny` and `ask` permission rules now cover hidden files and symbolic links, so `Write(**)` also covers folders such as `.github`. Files that a `Read` rule denies no longer appear in search results. `Bash` commands can still read them.

- [#6613](https://github.com/MoonshotAI/kimi-code/pull/6613) [`cf1271a`](https://github.com/MoonshotAI/kimi-code/commit/cf1271a73cca0680a5bcdef09a2764aee11a6986) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix toasts, tooltips, hover cards, menus, submenus, and dialogs appearing behind the browser panel or agent control overlay.

- [#7545](https://github.com/MoonshotAI/kimi-code/pull/7545) [`1ddb2fe`](https://github.com/MoonshotAI/kimi-code/commit/1ddb2feb65c44960c21081a577147c63afee2476) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix a brief pause in window controls shortly after first launch on Windows.

- [#6883](https://github.com/MoonshotAI/kimi-code/pull/6883) [`c6f9830`](https://github.com/MoonshotAI/kimi-code/commit/c6f9830502ee3245c0241b15ced9044953f62918) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show the configured provider name and protocol type in debug-mode request footers.

- [#7365](https://github.com/MoonshotAI/kimi-code/pull/7365) [`cee86da`](https://github.com/MoonshotAI/kimi-code/commit/cee86da23461dce2bcc337df6fa065c84c665aca) Thanks [@RealKai42](https://github.com/RealKai42)! - Enforce whole-file diff timeouts consistently across wide and tall asymmetric edits before allocating comparison tables.

- [#6943](https://github.com/MoonshotAI/kimi-code/pull/6943) [`627534f`](https://github.com/MoonshotAI/kimi-code/commit/627534f3129aca54451b3a836ab962e66acbb397) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the Open in menu missing editors installed outside their default folder on Windows.

- [#6715](https://github.com/MoonshotAI/kimi-code/pull/6715) [`31d8e06`](https://github.com/MoonshotAI/kimi-code/commit/31d8e06a3bffd30784c90ea20d67677b90a71e8a) Thanks [@liruifengv](https://github.com/liruifengv)! - On Canary and Preview builds, the Kimi Code engine now runs in its own background process; set `KIMI_DESKTOP_ENGINE_PROCESS=inline` to run it in the app's main process as before.

- [#7474](https://github.com/MoonshotAI/kimi-code/pull/7474) [`7efaaa7`](https://github.com/MoonshotAI/kimi-code/commit/7efaaa7dc9d1ebc88f6475219368b64c8c3101a8) Thanks [@liruifengv](https://github.com/liruifengv)! - The Kimi Code engine now runs in its own background process on stable builds too; set `KIMI_DESKTOP_ENGINE_PROCESS=inline` to run it in the app's main process as before.

- [#6963](https://github.com/MoonshotAI/kimi-code/pull/6963) [`476ac82`](https://github.com/MoonshotAI/kimi-code/commit/476ac8286473a9d11b1a2717425d4510a3a3ff01) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Pan with two-finger scroll and mouse wheel in the image viewer, zoom with trackpad pinch or Ctrl+wheel, and add zoom in, zoom out, and fit-to-window controls to the toolbar.

- [#7129](https://github.com/MoonshotAI/kimi-code/pull/7129) [`c21c9e1`](https://github.com/MoonshotAI/kimi-code/commit/c21c9e1878e420082d4b34bcc33671c038d81271) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix sessions falsely reporting that another client updated them and dropping history when sync, backup, or security tools change journal file metadata.

- [#7092](https://github.com/MoonshotAI/kimi-code/pull/7092) [`e9d38f3`](https://github.com/MoonshotAI/kimi-code/commit/e9d38f30ea75e397f5dd49498a89606910b181c9) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the folder passed at launch not opening, and the window sometimes staying on the startup screen, when the local server starts slowly or only after a retry.

- [#7257](https://github.com/MoonshotAI/kimi-code/pull/7257) [`d8e050b`](https://github.com/MoonshotAI/kimi-code/commit/d8e050b4c4d02d9ebe68dcd2befca72d08059352) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix brief freezes when scrolling to a long code block in a conversation.

- [#6790](https://github.com/MoonshotAI/kimi-code/pull/6790) [`2976062`](https://github.com/MoonshotAI/kimi-code/commit/29760623255059c4fccd723a8d02dfbff10183e9) Thanks [@7Sageer](https://github.com/7Sageer)! - Show a muted retiring indicator on the composer model button when a provider is retiring the active model, and mark retiring models quietly in the model menu with the retirement date and suggested replacement in the details card.

- [#7239](https://github.com/MoonshotAI/kimi-code/pull/7239) [`a00629a`](https://github.com/MoonshotAI/kimi-code/commit/a00629a1f4b26f61f4db6fc35c080c0b39072f6f) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the last conversation sooner after opening the desktop app.

- [#7476](https://github.com/MoonshotAI/kimi-code/pull/7476) [`988baa8`](https://github.com/MoonshotAI/kimi-code/commit/988baa80fd265bb4901109d242978a8538153847) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the window freezing on Windows each time the Open in menu looked for installed editors. An editor installed to a custom folder while the app is running now appears in the menu within five minutes.

- [#7194](https://github.com/MoonshotAI/kimi-code/pull/7194) [`b90f47d`](https://github.com/MoonshotAI/kimi-code/commit/b90f47d56144361fd9d913fb221efc68b60e36b7) Thanks [@liruifengv](https://github.com/liruifengv)! - Show declared hooks in plugin details below skills, including each hook's event, timeout, and command. Open plugin details to review hooks before installing or enabling them.

- [#7043](https://github.com/MoonshotAI/kimi-code/pull/7043) [`e5aff12`](https://github.com/MoonshotAI/kimi-code/commit/e5aff12c33d7c6216f1236fc85aa70d7edbf8b89) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix commands being force-stopped after about 2 seconds, instead of 5, when you quit the app.

- [#7034](https://github.com/MoonshotAI/kimi-code/pull/7034) [`e069809`](https://github.com/MoonshotAI/kimi-code/commit/e0698093ce865c59b23daecbeacccf08a31dcd92) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix quitting the app cutting off background commands and losing how they ended.

- [#6834](https://github.com/MoonshotAI/kimi-code/pull/6834) [`d2d8035`](https://github.com/MoonshotAI/kimi-code/commit/d2d80351a95e56a3571eaebf427acfe6567ca95e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the missing warning when a local folder is dropped on the composer in a remote project.

- [#6834](https://github.com/MoonshotAI/kimi-code/pull/6834) [`d2d8035`](https://github.com/MoonshotAI/kimi-code/commit/d2d80351a95e56a3571eaebf427acfe6567ca95e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the name field not receiving focus when renaming a session in the session list.

- [#6834](https://github.com/MoonshotAI/kimi-code/pull/6834) [`d2d8035`](https://github.com/MoonshotAI/kimi-code/commit/d2d80351a95e56a3571eaebf427acfe6567ca95e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix renaming in the session list ending when Enter confirms text in an input method.

- [#6720](https://github.com/MoonshotAI/kimi-code/pull/6720) [`d7c4751`](https://github.com/MoonshotAI/kimi-code/commit/d7c4751f5c8e4c55e0748539c858a66ee276a2e7) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Offer continuing sessions with only background work after an update restart, and skip the Remote Control interruption prompt on update or app restart when restoring Remote Control state is enabled.

- [#7048](https://github.com/MoonshotAI/kimi-code/pull/7048) [`05fda99`](https://github.com/MoonshotAI/kimi-code/commit/05fda9985a46fa1d56275711784163155046bfe5) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show the server error message when exporting a session fails.

- [#7260](https://github.com/MoonshotAI/kimi-code/pull/7260) [`133a9ff`](https://github.com/MoonshotAI/kimi-code/commit/133a9ff837e19089a8da6dbbf9929d6e90647647) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the desktop sidebar showing an outdated session state, or hiding older sessions of an SSH project, when they change while the app is opening.

- [#7570](https://github.com/MoonshotAI/kimi-code/pull/7570) [`029244c`](https://github.com/MoonshotAI/kimi-code/commit/029244c75018827402e54ee172e5a925692fe6e8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix keyboard shortcuts and typing sometimes having no effect right after opening the app on Windows.

- [#7031](https://github.com/MoonshotAI/kimi-code/pull/7031) [`ff905d3`](https://github.com/MoonshotAI/kimi-code/commit/ff905d30ad0e7057ae41591eff0a944f46b9f70b) Thanks [@liruifengv](https://github.com/liruifengv)! - Speed up startup: the window loads sooner.

- [#7030](https://github.com/MoonshotAI/kimi-code/pull/7030) [`0595eee`](https://github.com/MoonshotAI/kimi-code/commit/0595eeeb7fc12c7ac0fe8f91f15ca1c5f8baac35) Thanks [@liruifengv](https://github.com/liruifengv)! - Speed up startup: the composer is ready sooner.

- [#7043](https://github.com/MoonshotAI/kimi-code/pull/7043) [`e5aff12`](https://github.com/MoonshotAI/kimi-code/commit/e5aff12c33d7c6216f1236fc85aa70d7edbf8b89) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the model seeing an internal error instead of why a background subagent stopped when you quit and reopen a session.

- [#7324](https://github.com/MoonshotAI/kimi-code/pull/7324) [`e71effd`](https://github.com/MoonshotAI/kimi-code/commit/e71effdecb91458b4d55ad33f219e9d563b1d84d) Thanks [@RealKai42](https://github.com/RealKai42)! - On Windows, open the built-in terminal in PowerShell 7 when it was installed with winget or from the Microsoft Store. It used to open Windows PowerShell 5.1.

- [#7253](https://github.com/MoonshotAI/kimi-code/pull/7253) [`b097f5b`](https://github.com/MoonshotAI/kimi-code/commit/b097f5bf815ce53c37d3ff57287bf2c8044b1dff) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix a startup crash on Windows Canary builds when running the engine in a separate process.

- [#7194](https://github.com/MoonshotAI/kimi-code/pull/7194) [`b90f47d`](https://github.com/MoonshotAI/kimi-code/commit/b90f47d56144361fd9d913fb221efc68b60e36b7) Thanks [@liruifengv](https://github.com/liruifengv)! - Show comparison and override hints for same-name MCP servers and skills in the Extensions page: shadowed skills now show an info hint with a usable switch instead of a disabled "Overridden" badge, and MCP servers overridden by an enterprise policy keep the badge while hiding the personal switch.

- [#7187](https://github.com/MoonshotAI/kimi-code/pull/7187) [`5d8dc2d`](https://github.com/MoonshotAI/kimi-code/commit/5d8dc2de16801c1861100867ada6edf2053ed9c1) Thanks [@liruifengv](https://github.com/liruifengv)! - Open the marketplace tab with any plugin details closed when entering the extensions page from the sidebar.

- [#7179](https://github.com/MoonshotAI/kimi-code/pull/7179) [`b695c11`](https://github.com/MoonshotAI/kimi-code/commit/b695c118e896d02f4ec9eac79caa25d8cde0460b) Thanks [@liruifengv](https://github.com/liruifengv)! - Hide the bottom terminal panel on the extensions page and block the terminal shortcut there, restoring it when returning to the session.

- [#7194](https://github.com/MoonshotAI/kimi-code/pull/7194) [`b90f47d`](https://github.com/MoonshotAI/kimi-code/commit/b90f47d56144361fd9d913fb221efc68b60e36b7) Thanks [@liruifengv](https://github.com/liruifengv)! - Polish the Extensions page: shorten the delete-skill confirmation, land on Installed when opening Extensions from Settings, unify the external-link icon, drop the Reinstall overflow menu item, move the broken-plugin indicator next to the plugin name, align the custom plugin install dialog with the design spec, stay on the marketplace with the search intact after installing a plugin, and show only the Enterprise badge for managed plugins.

- [#7341](https://github.com/MoonshotAI/kimi-code/pull/7341) [`f3c5cde`](https://github.com/MoonshotAI/kimi-code/commit/f3c5cde6debf16f1aeb025f3bdafb21f160ecda2) Thanks [@RealKai42](https://github.com/RealKai42)! - Reduce UI stalls when computing large edit and turn file diffs.

- [#6857](https://github.com/MoonshotAI/kimi-code/pull/6857) [`005985f`](https://github.com/MoonshotAI/kimi-code/commit/005985f8a739ce91cc77abd3d7636e617be59c98) Thanks [@RealKai42](https://github.com/RealKai42)! - Show folders that .gitignore re-includes, such as `!/docs/`, in the file tree and the @ file list.

- [#7405](https://github.com/MoonshotAI/kimi-code/pull/7405) [`7953001`](https://github.com/MoonshotAI/kimi-code/commit/79530015a622fb5467e047e71074ac4d599c4129) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the first message and follow-up draft available while a new conversation starts.

- [#7511](https://github.com/MoonshotAI/kimi-code/pull/7511) [`953c753`](https://github.com/MoonshotAI/kimi-code/commit/953c753ddebe36a8a3f66f58929b508c8f677068) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the first message in the conversation immediately while a new conversation starts.

- [#7369](https://github.com/MoonshotAI/kimi-code/pull/7369) [`87c1fd9`](https://github.com/MoonshotAI/kimi-code/commit/87c1fd9c9583fbccd6b023e81dc1eea144dfd1e8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix blob image cache eviction handoff, invalidation on overwrite or error, terminal decode eviction, resolver token matching, and preview-to-body materialization.

- [#7368](https://github.com/MoonshotAI/kimi-code/pull/7368) [`da8e4c8`](https://github.com/MoonshotAI/kimi-code/commit/da8e4c8a53a77f67c7cb6530e36379cf8538b530) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix post-merge regressions in virtualized diff and code panels: preserve slices across WAAPI card expand/collapse transitions, eliminate mutual recursion in pre-paint viewport measurement, avoid injecting unselected mounted rows or copying entire diffs from non-diff notices, handle container-level Cmd/Ctrl+A copy in virtualized previews, keep Click-Scroll-Shift+Click anchors pinned, reset split-diff horizontal scrollbars on resize, fix Inspector HTTP JSON scroller selection, and react to font preference changes when wrapping.

- [#7370](https://github.com/MoonshotAI/kimi-code/pull/7370) [`b599f58`](https://github.com/MoonshotAI/kimi-code/commit/b599f58d6212e67693a51f1588be5b14aa60847a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix transcript search, scroll, and Markdown interaction regressions: ignore scroll chrome mutations in search observer, cache search context across turns, preserve punctuation classes and search scroll across code enhancement, prevent table action mount jump and KeepAlive observer loss, and tighten DOM-vs-model search parity across TurnFold, NotifyUser, CronList, WaitFor, Edit, OutputPanel, and details disclosures.

- [#7167](https://github.com/MoonshotAI/kimi-code/pull/7167) [`7b12a71`](https://github.com/MoonshotAI/kimi-code/commit/7b12a713c3a3620e1c5a983964c7d5d1617ae667) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix white-screen crashes when opening the subagent detail panel on Windows with accessibility tools active.

- [#7416](https://github.com/MoonshotAI/kimi-code/pull/7416) [`507981a`](https://github.com/MoonshotAI/kimi-code/commit/507981a18d89a346a4f2f24942d9041738528f90) Thanks [@liruifengv](https://github.com/liruifengv)! - Group models marked with `fold` under a More models entry in the model selector and the `/model` picker, and keep them searchable.

- [#7221](https://github.com/MoonshotAI/kimi-code/pull/7221) [`4813859`](https://github.com/MoonshotAI/kimi-code/commit/481385923e98ade94d67bef23325d97f6c458069) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix forking a session failing while a `UserPromptSubmit` hook runs for the message just sent.

- [#7221](https://github.com/MoonshotAI/kimi-code/pull/7221) [`4813859`](https://github.com/MoonshotAI/kimi-code/commit/481385923e98ade94d67bef23325d97f6c458069) Thanks [@RealKai42](https://github.com/RealKai42)! - Report an error when the history file of a session is missing or empty while it is forked, instead of opening a fork without history.

- [#7140](https://github.com/MoonshotAI/kimi-code/pull/7140) [`73653c4`](https://github.com/MoonshotAI/kimi-code/commit/73653c4901d6cd16f1129eaf15860858d9cd38df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix forking a session sometimes failing with "path does not exist" while the session is working.

- [#6939](https://github.com/MoonshotAI/kimi-code/pull/6939) [`c2a35a9`](https://github.com/MoonshotAI/kimi-code/commit/c2a35a9b14525d144267e65125f9715fedcf188d) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the original Gemini error when a reply fails partway, and stop retrying errors that cannot succeed.

- [#7266](https://github.com/MoonshotAI/kimi-code/pull/7266) [`fae88bb`](https://github.com/MoonshotAI/kimi-code/commit/fae88bbaccb7c02c6e429e44a247adf1d556bfea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Gemini requests failing with HTTP 400 after a tool returns an image on models with a minor version, such as `gemini-3.6-flash`.

- [#6873](https://github.com/MoonshotAI/kimi-code/pull/6873) [`a777b31`](https://github.com/MoonshotAI/kimi-code/commit/a777b31aeaa97dd1567b67a2d9c49933a9210a7f) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the file tree and the @ file list ignoring changes to .gitignore until the app is restarted.

- [#6859](https://github.com/MoonshotAI/kimi-code/pull/6859) [`6d90be5`](https://github.com/MoonshotAI/kimi-code/commit/6d90be500e62ca2bb61a79bc3b4f2cdf5739f0f7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix file searches returning no matches when the pattern starts with `./` or the full path of the search folder.

- [#6937](https://github.com/MoonshotAI/kimi-code/pull/6937) [`03b9675`](https://github.com/MoonshotAI/kimi-code/commit/03b9675a9d984c7320a6cb092b89586981d777aa) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix goals on Gemini and OpenAI Responses models stopping at the budget without a final progress report.

- [#6804](https://github.com/MoonshotAI/kimi-code/pull/6804) [`398f3f0`](https://github.com/MoonshotAI/kimi-code/commit/398f3f0a37494fd66fe151d9c8a420ba7cd84356) Thanks [@RealKai42](https://github.com/RealKai42)! - Let a goal with a turn limit use its whole last turn instead of stopping after one step.

- [#6853](https://github.com/MoonshotAI/kimi-code/pull/6853) [`2cea30e`](https://github.com/MoonshotAI/kimi-code/commit/2cea30eab1823e3af84c486c295a21218d04de06) Thanks [@Aries-441](https://github.com/Aries-441)! - Fix Gemini requests failing with HTTP 400 when reminders, steering messages, or user prompts follow tool results.

- [#6787](https://github.com/MoonshotAI/kimi-code/pull/6787) [`b78aaed`](https://github.com/MoonshotAI/kimi-code/commit/b78aaed8096c48e30a06a44e2d733eaebbe9b91a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Grep` repeating some results and skipping others when Kimi pages through a long result list.

- [#7605](https://github.com/MoonshotAI/kimi-code/pull/7605) [`a77c6da`](https://github.com/MoonshotAI/kimi-code/commit/a77c6da70b1cc1db1704b3fc983e9212121f74ba) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Hide the plugin Reload action on the Extensions page when experimental UI extensions are disabled.

- [#7396](https://github.com/MoonshotAI/kimi-code/pull/7396) [`3d2845b`](https://github.com/MoonshotAI/kimi-code/commit/3d2845ba6f58a7582c3b65abaabb00789d4f8578) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Hide the reveal-in-folder action in the image viewer on mobile devices.

- [#7104](https://github.com/MoonshotAI/kimi-code/pull/7104) [`23dd394`](https://github.com/MoonshotAI/kimi-code/commit/23dd394997d234629f036b6b99ddd8fd445ccade) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the interface freezing, and images over 10 MB staying blank, when a response shows local images written as HTML.

- [#7103](https://github.com/MoonshotAI/kimi-code/pull/7103) [`8306777`](https://github.com/MoonshotAI/kimi-code/commit/8306777c80716a626ac3a5305b705ec899d6242d) Thanks [@RealKai42](https://github.com/RealKai42)! - Show and copy local image addresses in code blocks and inline code as written, instead of replacing them with encoded image data.

- [#6788](https://github.com/MoonshotAI/kimi-code/pull/6788) [`0d0afdc`](https://github.com/MoonshotAI/kimi-code/commit/0d0afdc3855c13008947433a995ccea04bce7ca7) Thanks [@RealKai42](https://github.com/RealKai42)! - Make `keep_alive_on_exit = true` under `[task]` keep background `Bash` commands running after the session closes or Kimi Code exits, as documented.

- [#7208](https://github.com/MoonshotAI/kimi-code/pull/7208) [`315a945`](https://github.com/MoonshotAI/kimi-code/commit/315a945eb874bbafcda1c4cc4aa1a4669e98282d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix files in the Changes view briefly turning into placeholders when you compare with another branch.

- [#7158](https://github.com/MoonshotAI/kimi-code/pull/7158) [`d02368d`](https://github.com/MoonshotAI/kimi-code/commit/d02368dd234cb08f172e300b108ad4eeec88a232) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a comment added to the message input being replaced when you click it and then type. A click, a slightly slipped click or a triple click now puts the cursor after the comment, and the comment fits a narrow input.

- [#7259](https://github.com/MoonshotAI/kimi-code/pull/7259) [`147b6eb`](https://github.com/MoonshotAI/kimi-code/commit/147b6ebed1066a633f3ae1e8ecdeff2845e0236f) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix typed text getting lost when a second notice appears, after a notice is closed with the mouse, or when the agent opens the built-in browser.

- [#6858](https://github.com/MoonshotAI/kimi-code/pull/6858) [`7d09fb2`](https://github.com/MoonshotAI/kimi-code/commit/7d09fb2ce1b30daea2bfe4f9ad3576103afae4e4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix every request failing with a 400 error on Kimi models when a connected MCP server has a tool parameter that accepts any value.

- [#7269](https://github.com/MoonshotAI/kimi-code/pull/7269) [`2aca894`](https://github.com/MoonshotAI/kimi-code/commit/2aca894ea1d3c18d46806a23a5ce0d0eb6ce679c) Thanks [@RealKai42](https://github.com/RealKai42)! - Compact a conversation that is too long for the selected Kimi model instead of asking to log in again.

- [#7095](https://github.com/MoonshotAI/kimi-code/pull/7095) [`2705501`](https://github.com/MoonshotAI/kimi-code/commit/27055011fdaa334fbbb9a745e81acfa8cc545c79) Thanks [@RealKai42](https://github.com/RealKai42)! - Install the Intel build of Kimi Computer Use on Intel Macs, and replace an Apple silicon build that was installed there by mistake.

- [#6838](https://github.com/MoonshotAI/kimi-code/pull/6838) [`c488aac`](https://github.com/MoonshotAI/kimi-code/commit/c488aac573d78d70980a7d0f4005ca8aeecc4e22) Thanks [@RealKai42](https://github.com/RealKai42)! - Report a used-up Kimi usage limit as a usage limit instead of a login problem.

- [#6920](https://github.com/MoonshotAI/kimi-code/pull/6920) [`5db6edf`](https://github.com/MoonshotAI/kimi-code/commit/5db6edf4a794f6ac01744745e5f9743c9421abc5) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix large file uploads and downloads failing after 30 seconds on slow connections.

- [#7105](https://github.com/MoonshotAI/kimi-code/pull/7105) [`41d02be`](https://github.com/MoonshotAI/kimi-code/commit/41d02beeab0166e02adf089d5f532a86df6a90ce) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the color app icon in the Linux system tray, where the plain white one could not be seen on light panels.

- [#7417](https://github.com/MoonshotAI/kimi-code/pull/7417) [`c2b1be2`](https://github.com/MoonshotAI/kimi-code/commit/c2b1be22914fd048968825fda0b0be2ba06328e2) Thanks [@liruifengv](https://github.com/liruifengv)! - Show warnings about unavailable additional directories in your selected language.

- [#6771](https://github.com/MoonshotAI/kimi-code/pull/6771) [`53b4a5e`](https://github.com/MoonshotAI/kimi-code/commit/53b4a5e63e8e38d74614fccdc7110f811424f32e) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce memory usage after tasks finish in long sessions and keep the last lines visible when following a command log.

- [#7469](https://github.com/MoonshotAI/kimi-code/pull/7469) [`f809e1b`](https://github.com/MoonshotAI/kimi-code/commit/f809e1b4dafcc5dd275e50c7d93d2f345c9d09df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix conversations appearing idle while manual compaction is still running.

- [#7194](https://github.com/MoonshotAI/kimi-code/pull/7194) [`b90f47d`](https://github.com/MoonshotAI/kimi-code/commit/b90f47d56144361fd9d913fb221efc68b60e36b7) Thanks [@liruifengv](https://github.com/liruifengv)! - Cancelling an MCP authorization in the app or on the browser sign-in page returns the server to pending authorization without an error toast, and only missing authentication settings ask you to check the MCP configuration.

- [#7194](https://github.com/MoonshotAI/kimi-code/pull/7194) [`b90f47d`](https://github.com/MoonshotAI/kimi-code/commit/b90f47d56144361fd9d913fb221efc68b60e36b7) Thanks [@liruifengv](https://github.com/liruifengv)! - Show the MCP waiting-for-authorization status next to the server name with an inline open-link icon, keep the server description visible, and show Cancel authorization as a button on the row.

- [#6919](https://github.com/MoonshotAI/kimi-code/pull/6919) [`bf22ee2`](https://github.com/MoonshotAI/kimi-code/commit/bf22ee2720b2ef0b080c73f9ddc01a1d07f5d59e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix MCP servers asking for sign-in again when several Kimi Code windows or processes are open.

- [#7477](https://github.com/MoonshotAI/kimi-code/pull/7477) [`de3c952`](https://github.com/MoonshotAI/kimi-code/commit/de3c952b5e243bfb2ee13a0316abc97f57da7fd7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix sessions pausing while they connect to MCP servers that have many tools, and MCP servers failing to connect when one of their tools declares an invalid output schema.

- [#7491](https://github.com/MoonshotAI/kimi-code/pull/7491) [`77f74dd`](https://github.com/MoonshotAI/kimi-code/commit/77f74ddaf31bc8ef6901037511e0aa830dffff95) Thanks [@7Sageer](https://github.com/7Sageer)! - With `auto_review` enabled, set `"trustReadOnlyHint": true` on a trusted user or organization-managed MCP server to skip review for tools it marks read-only.

- [#7041](https://github.com/MoonshotAI/kimi-code/pull/7041) [`db139f7`](https://github.com/MoonshotAI/kimi-code/commit/db139f79ccc0a357fde489831c77fbe60a0640df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix MCP tool calls failing with an unknown outcome when they run while the MCP server reconnects.

- [#7074](https://github.com/MoonshotAI/kimi-code/pull/7074) [`20ed63e`](https://github.com/MoonshotAI/kimi-code/commit/20ed63ef19a830659d3eba64d7cf7d6f1cf26097) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the first message waiting longer than the MCP startup wait when an MCP server starts slowly.

- [#7194](https://github.com/MoonshotAI/kimi-code/pull/7194) [`b90f47d`](https://github.com/MoonshotAI/kimi-code/commit/b90f47d56144361fd9d913fb221efc68b60e36b7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a Test connection action to the MCP add and edit dialog, with per-server status icons, a height-capped result banner that truncates long errors with an ellipsis, and a copyable error detail summary. Connection tests wait for the server's configured `startupTimeoutMs` instead of cutting slow-starting servers off early.

- [#7175](https://github.com/MoonshotAI/kimi-code/pull/7175) [`9d5d1e7`](https://github.com/MoonshotAI/kimi-code/commit/9d5d1e7185de917b1a29b07e00f2129a12ddcbfb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix some MCP tools failing with "schema with key or id already exists" in every session after the first.

- [#7458](https://github.com/MoonshotAI/kimi-code/pull/7458) [`f49f933`](https://github.com/MoonshotAI/kimi-code/commit/f49f9333533da58d38ccd0391bc0e70e1e1c97a3) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix overlapping scope and base-ref pills in the Changes header on mobile and narrow panels, and hide the `⌘F` shortcut badge in the mobile file-jump search box.

- [#7112](https://github.com/MoonshotAI/kimi-code/pull/7112) [`8463a4c`](https://github.com/MoonshotAI/kimi-code/commit/8463a4cba1570290a6e009e6c2b7b38445594a2e) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve dock panels and workbar pills on mobile: stop background Bash rows from wrapping into scattered lines and let long commands wrap in full, keep collapsed pills' counts visible, align pills with the composer, give touch targets a clearer size and stop buttons a visible surface, compact Todo rows, keep Goal header actions on one row, and let touch keyboards insert newlines when editing a Goal.

- [#7086](https://github.com/MoonshotAI/kimi-code/pull/7086) [`5495540`](https://github.com/MoonshotAI/kimi-code/commit/549554042e3524b3ee38e8c533cfbfd6f1444dbc) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the mobile prompt prediction chip above background task pills on the right, and fill the composer without opening the keyboard when the chip is tapped.

- [#7207](https://github.com/MoonshotAI/kimi-code/pull/7207) [`3997cc0`](https://github.com/MoonshotAI/kimi-code/commit/3997cc0b35fb9a4e5be47c5053a0ee10e96ffdbd) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix the model menu sometimes closing right after opening or failing to reopen on repeated clicks.

- [#7083](https://github.com/MoonshotAI/kimi-code/pull/7083) [`85076d6`](https://github.com/MoonshotAI/kimi-code/commit/85076d64ff8f9a7b01d17bc22effdd1e044d3e50) Thanks [@liruifengv](https://github.com/liruifengv)! - Only show the unavailable-model dialog in the session it belongs to, and do not show it again on reconnects until the model recovers.

- [#6927](https://github.com/MoonshotAI/kimi-code/pull/6927) [`6451b52`](https://github.com/MoonshotAI/kimi-code/commit/6451b52c0d93389745af4a1993c4e9a16f3b1ce5) Thanks [@sailist](https://github.com/sailist)! - Narrow `/reload` to reloading the session, `config.toml`, and workspace catalogs (`dirs`, `AGENTS.md` instructions, skills, and agent profiles): it no longer reloads `tui.toml` (run `/reload-tui` instead) and no longer reloads plugins or refreshes plugin session-start state (run `/plugins reload` to reload plugins).

- [#7336](https://github.com/MoonshotAI/kimi-code/pull/7336) [`3e42dd8`](https://github.com/MoonshotAI/kimi-code/commit/3e42dd8a870bae0e373063a54de6d373e8ac1761) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a delay when starting a chat while another chat is saving messages.

- [#7502](https://github.com/MoonshotAI/kimi-code/pull/7502) [`eadbe4f`](https://github.com/MoonshotAI/kimi-code/commit/eadbe4f991b67eecacc124984fed9209da9a98fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Tell the desktop app when the stored Kimi login is rejected: the account status reads as revoked, the app prompts once to sign in again, stops sends to Kimi models until then, and the failed turn offers "Sign in again" instead of "Continue".

- [#7502](https://github.com/MoonshotAI/kimi-code/pull/7502) [`eadbe4f`](https://github.com/MoonshotAI/kimi-code/commit/eadbe4f991b67eecacc124984fed9209da9a98fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Fail a model request at once with an authentication error when the stored Kimi login was rejected or is missing, instead of retrying it with backoff, and log the reason for every retried request. Browse the default plugin marketplace anonymously when the stored login was rejected, as when signed out.

- [#7268](https://github.com/MoonshotAI/kimi-code/pull/7268) [`63754f1`](https://github.com/MoonshotAI/kimi-code/commit/63754f1d4e64ebc9cde2a5cf75f45311122d9271) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the error text from OpenAI-compatible services that return it as a plain string, instead of an error without the reason.

- [#6216](https://github.com/MoonshotAI/kimi-code/pull/6216) [`424c7f7`](https://github.com/MoonshotAI/kimi-code/commit/424c7f78a62013223852d304081a4524f7953430) Thanks [@KevinWang15](https://github.com/KevinWang15)! - Prevent duplicated thinking text from OpenAI-compatible providers that return multiple reasoning fields.

- [#6938](https://github.com/MoonshotAI/kimi-code/pull/6938) [`dd84d41`](https://github.com/MoonshotAI/kimi-code/commit/dd84d419e9cb3ccb99d355c7c2e5ad9db3dcb53d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix negative input token counts from OpenAI-compatible gateways that report cached tokens separately from prompt tokens.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the conversation being compacted over and over when the model keeps rejecting its length.

- [#7097](https://github.com/MoonshotAI/kimi-code/pull/7097) [`82b8767`](https://github.com/MoonshotAI/kimi-code/commit/82b87673f7b9a7ab17e1060bd064963de7672861) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the agent's browser screenshots timing out on Windows while its session is in the background or the window is minimized.

- [#6968](https://github.com/MoonshotAI/kimi-code/pull/6968) [`9813b01`](https://github.com/MoonshotAI/kimi-code/commit/9813b0165196d28346e22a69428f0ce68b582c9d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the permission mode name next to the input box going blank for a moment in a new session.

- [#6900](https://github.com/MoonshotAI/kimi-code/pull/6900) [`3585a6f`](https://github.com/MoonshotAI/kimi-code/commit/3585a6f600983879a6bb582aca41d5b06eefdd28) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Prompt once to authorize newly installed plugins with pending permissions, disable initial-unapproved plugins on cancel, and replace the enable switch on initial-unapproved plugin rows with a single Authorize & enable action while keeping hover actions to the left of persistent row controls.

- [#7078](https://github.com/MoonshotAI/kimi-code/pull/7078) [`79ee1f1`](https://github.com/MoonshotAI/kimi-code/commit/79ee1f16ffa73242bc53f387dfb223fc427aef37) Thanks [@sailist](https://github.com/sailist)! - Support inline disclosure on extension-registered tools so extensions can place tools directly in the initial tool list on all models. Set disclosure to inline when registering tools to skip select_tools.

- [#6864](https://github.com/MoonshotAI/kimi-code/pull/6864) [`34cddeb`](https://github.com/MoonshotAI/kimi-code/commit/34cddebbaf9acd01ab76ef69a24edeb7171476a0) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support separate `id` and human-readable `name` fields in plugin manifests, plugin translation files, and custom marketplace catalogs while keeping existing `displayName` and `name`-only manifests compatible.

- [#6841](https://github.com/MoonshotAI/kimi-code/pull/6841) [`52368f0`](https://github.com/MoonshotAI/kimi-code/commit/52368f07ef1dd2884412680e384b24b0e4941543) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add a Copy share link action in the plugin more-actions menu for plugins from plugin-provided marketplace sources that supply a valid `http` or `https` `shareUrl`.

- [#6888](https://github.com/MoonshotAI/kimi-code/pull/6888) [`7073ef8`](https://github.com/MoonshotAI/kimi-code/commit/7073ef8dce63372d506f5cba1ec9fb9664f955fd) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Clarify background activation and local Node.js execution (`stdio` MCP servers and top-level hooks) in the built-in UI extension authoring skill and Plugin Dev mode reminders. Enable UI extensions under Settings > Experimental > UI Extensions or via the `ui_plugins` experimental flag.

- [#6927](https://github.com/MoonshotAI/kimi-code/pull/6927) [`6451b52`](https://github.com/MoonshotAI/kimi-code/commit/6451b52c0d93389745af4a1993c4e9a16f3b1ce5) Thanks [@sailist](https://github.com/sailist)! - Remove misleading /reload and /new hints after plugin changes.

- [#7594](https://github.com/MoonshotAI/kimi-code/pull/7594) [`7b03bd2`](https://github.com/MoonshotAI/kimi-code/commit/7b03bd24fff899abf3753554c07c82af12567ceb) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the plugin update button in place with a loading state while updating instead of replacing it with a standalone spinner icon.

- [#7223](https://github.com/MoonshotAI/kimi-code/pull/7223) [`1289ded`](https://github.com/MoonshotAI/kimi-code/commit/1289ded9510e16f5ab9715829478ecb50c06205c) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Allow UI marketplace plugins on `kimi web` and `kimi rc`, expand `~` in server local plugin paths, and preserve Remote Control `/devices/<deviceId>/` prefixes and SPA fallback for `/plugin-callback/<pluginId>` routes.

- [#7256](https://github.com/MoonshotAI/kimi-code/pull/7256) [`05ae60b`](https://github.com/MoonshotAI/kimi-code/commit/05ae60bae859f8bbcb395446699f4da774d9fce2) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add PR preview to Preview desktop builds. Open the PR Preview capsule in the sidebar or title bar to enter a PR number and preview it in the main window or an additional window.

- [#6978](https://github.com/MoonshotAI/kimi-code/pull/6978) [`bf501c4`](https://github.com/MoonshotAI/kimi-code/commit/bf501c4ae2eb138701713fd50e9286db3dc89893) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a message sent while a reply is running staying invisible until the server answers; it now appears in the queue at once.

- [#7300](https://github.com/MoonshotAI/kimi-code/pull/7300) [`da2cf0c`](https://github.com/MoonshotAI/kimi-code/commit/da2cf0c6a66ef12dfd7c7221829e0dccbfd63285) Thanks [@RealKai42](https://github.com/RealKai42)! - Load large local images in conversations faster.

- [#7300](https://github.com/MoonshotAI/kimi-code/pull/7300) [`da2cf0c`](https://github.com/MoonshotAI/kimi-code/commit/da2cf0c6a66ef12dfd7c7221829e0dccbfd63285) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopen long conversations faster.

- [#6876](https://github.com/MoonshotAI/kimi-code/pull/6876) [`65018d2`](https://github.com/MoonshotAI/kimi-code/commit/65018d20f0bf3ce248628c51a5ed385d559dcf0a) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep local sign-in credentials from being cleared by temporary HTTP 403 token refresh errors.

- [#7169](https://github.com/MoonshotAI/kimi-code/pull/7169) [`a298f2e`](https://github.com/MoonshotAI/kimi-code/commit/a298f2e0b84cfc9a527d65037c7096915d8caceb) Thanks [@liruifengv](https://github.com/liruifengv)! - Spin refresh and plugin reload icon buttons in place while loading instead of swapping to an off-center disabled spinner.

- [#6909](https://github.com/MoonshotAI/kimi-code/pull/6909) [`ee50c0f`](https://github.com/MoonshotAI/kimi-code/commit/ee50c0ff920dc1a23916f9290bac5241eb5baac0) Thanks [@sailist](https://github.com/sailist)! - Show available subagent types in a system reminder instead of the `Agent` tool description, without listing each subagent's tools.

- [#7052](https://github.com/MoonshotAI/kimi-code/pull/7052) [`1bbe521`](https://github.com/MoonshotAI/kimi-code/commit/1bbe52132ab0cedca6b5606e9d602e882995eebf) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix blank UI extension pages, panels, and session cards when opening sessions through Remote Control.

- [#6953](https://github.com/MoonshotAI/kimi-code/pull/6953) [`bd1615a`](https://github.com/MoonshotAI/kimi-code/commit/bd1615ae616756a54fc99e01e9c4ca1d7a495acb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix pressing Escape while renaming a session from its header saving the unfinished name, and Escape in an input method discarding text in the project rename field and the subagent settings.

- [#7167](https://github.com/MoonshotAI/kimi-code/pull/7167) [`7b12a71`](https://github.com/MoonshotAI/kimi-code/commit/7b12a713c3a3620e1c5a983964c7d5d1617ae667) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep persisted side panels collapsed after an automatic renderer crash reload and show a recovery screen when repeated crashes exhaust automatic retries.

- [#6946](https://github.com/MoonshotAI/kimi-code/pull/6946) [`a34b13a`](https://github.com/MoonshotAI/kimi-code/commit/a34b13ae239a18d4000664ceee69022c07812091) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the conversation briefly jumping up to earlier messages when a reply arrives right after you send a message.

- [#6872](https://github.com/MoonshotAI/kimi-code/pull/6872) [`a475013`](https://github.com/MoonshotAI/kimi-code/commit/a4750134c5cbe951be8e55903ad2eb47bd44c2ec) Thanks [@sailist](https://github.com/sailist)! - Show reasoning from DeepSeek and other OpenAI Responses-compatible providers.

- [#7417](https://github.com/MoonshotAI/kimi-code/pull/7417) [`c2b1be2`](https://github.com/MoonshotAI/kimi-code/commit/c2b1be22914fd048968825fda0b0be2ba06328e2) Thanks [@liruifengv](https://github.com/liruifengv)! - You can now reopen sessions after deleting an additional directory listed in the project configuration.

- [#7087](https://github.com/MoonshotAI/kimi-code/pull/7087) [`369a6d4`](https://github.com/MoonshotAI/kimi-code/commit/369a6d4609fbbbe6a24082c9caea83dd9cd85a21) Thanks [@RealKai42](https://github.com/RealKai42)! - Move sessions to the replacement model as soon as a custom registry retires the default model, instead of after every registry is refreshed.

- [#6940](https://github.com/MoonshotAI/kimi-code/pull/6940) [`249f2cf`](https://github.com/MoonshotAI/kimi-code/commit/249f2cf1d4d30c3216c7c02ccdd8979095adc4e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop telling models that tools added during a session are available when the session cannot use them.

- [#6887](https://github.com/MoonshotAI/kimi-code/pull/6887) [`09e2914`](https://github.com/MoonshotAI/kimi-code/commit/09e2914c5182aa6a8e24c09cd05a6bf7685c94d7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Grep` finding nothing when Kimi limits a search to files in a folder, such as `src/**/*.ts`.

- [#6887](https://github.com/MoonshotAI/kimi-code/pull/6887) [`09e2914`](https://github.com/MoonshotAI/kimi-code/commit/09e2914c5182aa6a8e24c09cd05a6bf7685c94d7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Glob` and `Grep` returning ignored files such as `node_modules` in broad searches, find the files of an ignored folder that the search names, and make broad file searches much faster in large projects.

- [#6887](https://github.com/MoonshotAI/kimi-code/pull/6887) [`09e2914`](https://github.com/MoonshotAI/kimi-code/commit/09e2914c5182aa6a8e24c09cd05a6bf7685c94d7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Grep` failing because of one unreadable folder, and missing matches at the end of lines in files with Windows line endings.

- [#7486](https://github.com/MoonshotAI/kimi-code/pull/7486) [`8f36617`](https://github.com/MoonshotAI/kimi-code/commit/8f36617b67f3c122d883a75d9dae607b44d42dff) Thanks [@7Sageer](https://github.com/7Sageer)! - Name the model being removed and note that other models stay selected when removing a single candidate from an "All models" provider in Subagents settings.

- [#6838](https://github.com/MoonshotAI/kimi-code/pull/6838) [`c488aac`](https://github.com/MoonshotAI/kimi-code/commit/c488aac573d78d70980a7d0f4005ca8aeecc4e22) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a message you just sent disappearing for a moment before it comes back.

- [#7411](https://github.com/MoonshotAI/kimi-code/pull/7411) [`6ae0ccb`](https://github.com/MoonshotAI/kimi-code/commit/6ae0ccb6758a1cba0da0bb7f59cebfee8db4017b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Separate the SSH host update and install command links from the hint text with spacing and link color.

- [#7012](https://github.com/MoonshotAI/kimi-code/pull/7012) [`23f733c`](https://github.com/MoonshotAI/kimi-code/commit/23f733c5a12e3e28fccc855ea038523181d24b83) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Reserve a fixed slot for the session card more-actions button so hovering, keyboard focus, and opening the menu do not shift the card title or summary.

- [#7010](https://github.com/MoonshotAI/kimi-code/pull/7010) [`4925302`](https://github.com/MoonshotAI/kimi-code/commit/4925302111ff11389545f4f6defd76764cfe3fcb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the conversation briefly changing to a wrong width when the right panel opens or closes next to the session info.

- [#7358](https://github.com/MoonshotAI/kimi-code/pull/7358) [`9655692`](https://github.com/MoonshotAI/kimi-code/commit/9655692f0073cd05787ec84d25904f39f3c64f6d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a false timeout when another client hands over a session just before the deadline.

- [#7059](https://github.com/MoonshotAI/kimi-code/pull/7059) [`2a856a0`](https://github.com/MoonshotAI/kimi-code/commit/2a856a0d412cf1e5f31007547616c42418565efb) Thanks [@liruifengv](https://github.com/liruifengv)! - Use a grid icon for the sidebar Extensions entry and align small icon button glyphs to 18px.

- [#6862](https://github.com/MoonshotAI/kimi-code/pull/6862) [`b570f9c`](https://github.com/MoonshotAI/kimi-code/commit/b570f9c80cdebc3566cb01174bdf4e889feb054e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep side chats open with their messages and drafts when an idle session is unloaded.

- [#6936](https://github.com/MoonshotAI/kimi-code/pull/6936) [`4eeae04`](https://github.com/MoonshotAI/kimi-code/commit/4eeae04d74a5d5afa443afe65deda1f121c2197a) Thanks [@liruifengv](https://github.com/liruifengv)! - Show the loading indicator in the sidebar while a session is compacting its context.

- [#7184](https://github.com/MoonshotAI/kimi-code/pull/7184) [`b50b6bf`](https://github.com/MoonshotAI/kimi-code/commit/b50b6bf0da7d4cab6dcb7fe3d6bfad5a03cc01d3) Thanks [@liruifengv](https://github.com/liruifengv)! - Clear the sidebar session and project selection while the extensions page, session admin or a plugin page is open, restoring it when returning to the session.

- [#7150](https://github.com/MoonshotAI/kimi-code/pull/7150) [`019bbf4`](https://github.com/MoonshotAI/kimi-code/commit/019bbf47720edd0620b8f2ab3b10fa3060ecc755) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop showing a warning when older media items are omitted to fit the 20 MB per-request limit, or when video duration limits apply during context compaction.

- [#7162](https://github.com/MoonshotAI/kimi-code/pull/7162) [`3808da4`](https://github.com/MoonshotAI/kimi-code/commit/3808da494d3ea91ac41a1250ba05e7dac0c0f38d) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep amounts and other `$` text in skill and plugin command arguments exactly as typed.

- [#7227](https://github.com/MoonshotAI/kimi-code/pull/7227) [`a51b448`](https://github.com/MoonshotAI/kimi-code/commit/a51b448e462e4adabac202d1ff7ab3554f73e474) Thanks [@RealKai42](https://github.com/RealKai42)! - Queue or steer a typed `/skill:` command while a turn is running, and say why when a command cannot be queued instead of ignoring the key.

- [#7205](https://github.com/MoonshotAI/kimi-code/pull/7205) [`3b8ad03`](https://github.com/MoonshotAI/kimi-code/commit/3b8ad03d64ee4cc3d8aa354b281ed2217b252c1f) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop passing the skill itself as its first argument when you pick a skill in the slash menu and type arguments after it.

- [#7227](https://github.com/MoonshotAI/kimi-code/pull/7227) [`a51b448`](https://github.com/MoonshotAI/kimi-code/commit/a51b448e462e4adabac202d1ff7ab3554f73e474) Thanks [@RealKai42](https://github.com/RealKai42)! - Run a skill you pick in the slash menu while a turn is still running, with the arguments typed after it, instead of sending it as plain text.

- [#7183](https://github.com/MoonshotAI/kimi-code/pull/7183) [`b18bad8`](https://github.com/MoonshotAI/kimi-code/commit/b18bad8620b7708acfb51f906983d14731ddd6eb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the first message of a new session not being sent, and an empty session being left behind, when the server takes longer than 30 seconds to create the session.

- [#7348](https://github.com/MoonshotAI/kimi-code/pull/7348) [`61f4724`](https://github.com/MoonshotAI/kimi-code/commit/61f4724b4b67411f041d4a43681dc75071c532c2) Thanks [@RealKai42](https://github.com/RealKai42)! - Scroll conversations with code blocks and wide tables with fewer dropped frames.

- [#6993](https://github.com/MoonshotAI/kimi-code/pull/6993) [`0086456`](https://github.com/MoonshotAI/kimi-code/commit/00864562b774a83b567d7a5d5bfe255ac0046283) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Connect to SSH hosts and open SSH terminals faster on macOS and Linux.

- [#7292](https://github.com/MoonshotAI/kimi-code/pull/7292) [`ceb29dc`](https://github.com/MoonshotAI/kimi-code/commit/ceb29dc42654dd8af5d1e374e6916059589d618b) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep changed files in place when tool activity or a reply folds automatically.

- [#7102](https://github.com/MoonshotAI/kimi-code/pull/7102) [`53598d0`](https://github.com/MoonshotAI/kimi-code/commit/53598d055ed92159dced061c1d2f8153c1474971) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a message sent into a running reply leaving the conversation while a `UserPromptSubmit` hook checks it.

- [#7014](https://github.com/MoonshotAI/kimi-code/pull/7014) [`d1a4c75`](https://github.com/MoonshotAI/kimi-code/commit/d1a4c751bcfd842d3d766ad3a566840bc5a479bb) Thanks [@RealKai42](https://github.com/RealKai42)! - Run `UserPromptSubmit` hooks for messages sent into a running reply. A blocked message is not sent, and the reply continues.

- [#6876](https://github.com/MoonshotAI/kimi-code/pull/6876) [`65018d2`](https://github.com/MoonshotAI/kimi-code/commit/65018d20f0bf3ce248628c51a5ed385d559dcf0a) Thanks [@Aries-441](https://github.com/Aries-441)! - Retry rate-limit responses automatically when they arrive with HTTP 401 or 403 and an explicit rate-limit error code, instead of reporting them as sign-in failures.

- [#7201](https://github.com/MoonshotAI/kimi-code/pull/7201) [`dfb1a5b`](https://github.com/MoonshotAI/kimi-code/commit/dfb1a5b73648a7426f0917e80b98ed58c6002815) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix session takeover failing after confirming to stop background tasks when a stopped command is slow to exit.

- [#7014](https://github.com/MoonshotAI/kimi-code/pull/7014) [`d1a4c75`](https://github.com/MoonshotAI/kimi-code/commit/d1a4c751bcfd842d3d766ad3a566840bc5a479bb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Notification` hooks not running when a background task ends.

- [#7308](https://github.com/MoonshotAI/kimi-code/pull/7308) [`74a719c`](https://github.com/MoonshotAI/kimi-code/commit/74a719c663ca4e392da34c9b91784dd2b0c160c4) Thanks [@RealKai42](https://github.com/RealKai42)! - Label earlier lines in the first task preview as `[earlier_context]`, reserve `[old_output]` for previously read lines, and keep warnings on incomplete subagent results.

- [#6854](https://github.com/MoonshotAI/kimi-code/pull/6854) [`c26c8b3`](https://github.com/MoonshotAI/kimi-code/commit/c26c8b35bd0c09f7177cdad6a2742aba8814f823) Thanks [@sailist](https://github.com/sailist)! - Stop reminding the agent to update a todo list that has not changed for ten steps.

- [#6852](https://github.com/MoonshotAI/kimi-code/pull/6852) [`75390c7`](https://github.com/MoonshotAI/kimi-code/commit/75390c7dad5f0c741e514e26e47e9f59f76e3644) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower worker/reviewer tool policy inheritance (`tools` allowlist with Tower protocol-tool exception, `disallowedTools` denylist, resume persistence) and Tower todo state cleanup on entry, restore, and undo (todo panels/feeds, compaction summaries).

- [#7015](https://github.com/MoonshotAI/kimi-code/pull/7015) [`58e99b3`](https://github.com/MoonshotAI/kimi-code/commit/58e99b39da86da3380d4e53dd679afb6fd8c9c81) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower inbox wake deduplication (unread message-id tracking, reconcile gap scan scheduling), completed build mission review-gap detection (unassigned reviewer nudges), and real inbox message delivery during no-progress cooldown.

- [#7464](https://github.com/MoonshotAI/kimi-code/pull/7464) [`d850a16`](https://github.com/MoonshotAI/kimi-code/commit/d850a16853082d0ffd23a0a97add254820108a5c) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix messages briefly disappearing when jumping between search results in long conversations.

- [#7346](https://github.com/MoonshotAI/kimi-code/pull/7346) [`7818e3c`](https://github.com/MoonshotAI/kimi-code/commit/7818e3cc5f676ce1e4c776d18d2edbd01f1fefe9) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep conversation history virtualized while searching with Cmd/Ctrl+F, show results after a shorter typing pause, and match text inside highlighted code blocks.

- [#7619](https://github.com/MoonshotAI/kimi-code/pull/7619) [`23851f9`](https://github.com/MoonshotAI/kimi-code/commit/23851f92862d04f40f230d894a12258be64e9d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - Clicking a file in a turn's file summary now opens the Changes panel on that turn and scrolls to the file.

- [#7481](https://github.com/MoonshotAI/kimi-code/pull/7481) [`41d3818`](https://github.com/MoonshotAI/kimi-code/commit/41d3818749df07fb4f6630fec62e9c08e8f6e816) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the Review changes button on the right side of the turn files summary header.

- [#7209](https://github.com/MoonshotAI/kimi-code/pull/7209) [`2f33eab`](https://github.com/MoonshotAI/kimi-code/commit/2f33eabe8206b6d8376c24e16b68fe698d03bd84) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Enable UI Extensions (`ui_plugins`) by default on Canary and Preview builds, remove its toggle from Settings > Lab, add a Canary-only features section in the Canary capsule menu to inspect and temporarily toggle Canary-gated features, and keep UI extensions disabled on Stable builds even if enabled in `config.toml` (set `KIMI_CODE_EXPERIMENTAL_UI_PLUGINS=1` to opt in on Stable).

- [#6532](https://github.com/MoonshotAI/kimi-code/pull/6532) [`fba9543`](https://github.com/MoonshotAI/kimi-code/commit/fba95435ca69f5600bdca0d2c790667f2f5c5123) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show plugin-provided marketplace sources as category pills under the Extensions marketplace search, with native install, update, and installed states for their plugins, and list each source in the plugin permission dialog and details.

- [#6532](https://github.com/MoonshotAI/kimi-code/pull/6532) [`fba9543`](https://github.com/MoonshotAI/kimi-code/commit/fba95435ca69f5600bdca0d2c790667f2f5c5123) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show UI extension settings, permissions, storage, and diagnostics in the plugin details of the Extensions page, open the Extensions page from every plugin settings entry point, and keep sidebar plugin pages in a stable install order with Move up and Move down actions.

- [#6532](https://github.com/MoonshotAI/kimi-code/pull/6532) [`fba9543`](https://github.com/MoonshotAI/kimi-code/commit/fba95435ca69f5600bdca0d2c790667f2f5c5123) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Switch installed UI extension names, sidebar pages, panel tabs, session card titles, and setting labels to the app language right after you change it, without restarting running extensions.

- [#7232](https://github.com/MoonshotAI/kimi-code/pull/7232) [`0c0fb15`](https://github.com/MoonshotAI/kimi-code/commit/0c0fb159ab5e376ddf69c9f101172be0f5f2a192) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep a session in the sidebar after undoing its archive on a slow connection.

- [#7024](https://github.com/MoonshotAI/kimi-code/pull/7024) [`f5dbd77`](https://github.com/MoonshotAI/kimi-code/commit/f5dbd770c18a65ea4022d54873ed9d2475b85343) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a session staying marked as failed after its failed turn is undone.

- [#7147](https://github.com/MoonshotAI/kimi-code/pull/7147) [`ff98e16`](https://github.com/MoonshotAI/kimi-code/commit/ff98e16b67941137bd04d8b67dcf1ce5822c324a) Thanks [@sailist](https://github.com/sailist)! - Unify session display status across the sidebar, tabs, mobile session list, system tray/Dock/taskbar badges, and OS notifications. Running, failed, and waiting-for-input sessions no longer leave a stale unread count in system badges, each session appears once in the tray menu and is never double-counted as both unread and pending interaction, failed turns stay out of the badge total, worktree setup shows as running, mobile rows distinguish approvals from questions and show failures, and sending or receiving a user message clears that session's unread state idempotently. Watching a session now requires a visible, focused window: finishing the active session in a visible but unfocused window marks it unread and sends a completion notification together, refocusing clears the active session's automatic unread, and completion, approval, and question notifications derive from the same session display status.

- [#7501](https://github.com/MoonshotAI/kimi-code/pull/7501) [`d8d6fe6`](https://github.com/MoonshotAI/kimi-code/commit/d8d6fe64f762269b874ceed5198be65d26971381) Thanks [@Aries-441](https://github.com/Aries-441)! - Return useful HTTP error details in FetchURL and WebSearch without adding large HTML error pages to model context. FetchURL preserves long error responses in task output files with head and tail previews and a readable output path.

- [#7392](https://github.com/MoonshotAI/kimi-code/pull/7392) [`d9f8605`](https://github.com/MoonshotAI/kimi-code/commit/d9f86059205a48ac87f27e951f62fb1bf6a3270f) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep links, tables, code formatting, and alert notices when reading web pages, and read JSON responses directly instead of failing extraction.

- [#6791](https://github.com/MoonshotAI/kimi-code/pull/6791) [`92217ae`](https://github.com/MoonshotAI/kimi-code/commit/92217aecd1abaf0af0f78d6faf361f6717addf42) Thanks [@liruifengv](https://github.com/liruifengv)! - Include periodic memory diagnostics in the local engine log for desktop and web sessions.

- [#7011](https://github.com/MoonshotAI/kimi-code/pull/7011) [`b13492f`](https://github.com/MoonshotAI/kimi-code/commit/b13492fa6b2657d071689b391a25fa94dc8a1f00) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix paths written as `~\folder` not being recognized as the home folder on Windows.

- [#6885](https://github.com/MoonshotAI/kimi-code/pull/6885) [`ca9b43b`](https://github.com/MoonshotAI/kimi-code/commit/ca9b43b3143d3c4de1e7a4da46e3b9589e3c8aec) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix being asked to log in again on Windows after two running instances refresh the login at the same time.

- [#6867](https://github.com/MoonshotAI/kimi-code/pull/6867) [`b0cdb70`](https://github.com/MoonshotAI/kimi-code/commit/b0cdb700d20b2d6ab375eb97c45531452f6a0f08) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix plugin updates failing with EBUSY on Windows while a session is using the plugin.

- [#7364](https://github.com/MoonshotAI/kimi-code/pull/7364) [`7a09e1c`](https://github.com/MoonshotAI/kimi-code/commit/7a09e1cae92dc94a2a936b01c836506edb0a0d19) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix shell commands on Windows missing files when their paths contain backslashes.

- [#6808](https://github.com/MoonshotAI/kimi-code/pull/6808) [`bbeb3fe`](https://github.com/MoonshotAI/kimi-code/commit/bbeb3fe68c524557531b5eedcbcb4dd0aefb3a10) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix stopping a shell command on Windows leaving scripts it started running, or running the next part of the command.

- [#6766](https://github.com/MoonshotAI/kimi-code/pull/6766) [`29aa5a3`](https://github.com/MoonshotAI/kimi-code/commit/29aa5a365cdee09a6516398da615a9dd1d59b193) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix stopping a shell command on Windows sometimes leaving stuck bash.exe processes behind.

- [#6868](https://github.com/MoonshotAI/kimi-code/pull/6868) [`d98a637`](https://github.com/MoonshotAI/kimi-code/commit/d98a6374bf6fb72a2ecc8a2c591247d045a19122) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix cancelling a worktree setup never finishing when a git hook left a program running.

- [#6968](https://github.com/MoonshotAI/kimi-code/pull/6968) [`9813b01`](https://github.com/MoonshotAI/kimi-code/commit/9813b0165196d28346e22a69428f0ce68b582c9d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the worktree progress card fading in a second time when the worktree is ready.

- [#5888](https://github.com/MoonshotAI/kimi-code/pull/5888) [`af5a267`](https://github.com/MoonshotAI/kimi-code/commit/af5a2676801be082eb55920abad3a3e6a145c60a) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Collapse project groups by default in Settings > Worktrees instead of expanding every project group on open, while auto-expanding groups with unviewed failed worktree removals, including when a retried removal fails again.

- [#7236](https://github.com/MoonshotAI/kimi-code/pull/7236) [`51adfc4`](https://github.com/MoonshotAI/kimi-code/commit/51adfc4ea758cb61f3842324738ccc394cea597e) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the last open session sooner after the app starts.

## 1.8.1

### Patch Changes

- [#7334](https://github.com/MoonshotAI/kimi-code/pull/7334) [`9775320`](https://github.com/MoonshotAI/kimi-code/commit/9775320b6ccd91065b237fbe9933484a46f7fb3b) Thanks [@RealKai42](https://github.com/RealKai42)! - Optimize prompts

## 1.8.0

### Minor Changes

- [#5763](https://github.com/MoonshotAI/kimi-code/pull/5763) [`36a2bc1`](https://github.com/MoonshotAI/kimi-code/commit/36a2bc1f88dd67413aa42383527f4f4f545d1cf2) Thanks [@liruifengv](https://github.com/liruifengv)! - Turn pasted web links into titled pills with built-in site icons in the composer: GitHub PR and issue links show their number right away, other links show the URL until their page title loads. Hover or select a link pill to edit its text or URL.

- [#6689](https://github.com/MoonshotAI/kimi-code/pull/6689) [`03e730f`](https://github.com/MoonshotAI/kimi-code/commit/03e730fa4d1a8f0760e8eb39e3e07d5699194cd1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support installing custom plugins from Git repositories and GitHub or GitLab monorepo subdirectories in the custom plugin install dialog.

- [#6488](https://github.com/MoonshotAI/kimi-code/pull/6488) [`5bd5559`](https://github.com/MoonshotAI/kimi-code/commit/5bd5559cbb068abd1bf02b7d72b39990901e8c1c) Thanks [@liruifengv](https://github.com/liruifengv)! - Add per-model settings to providers: click the gear next to a model to set its max output tokens, thinking levels, and image input, video input, and dynamically loaded tool support. Known models fill these in automatically when you enter a model ID or fetch the model list.

- [#6474](https://github.com/MoonshotAI/kimi-code/pull/6474) [`3de2880`](https://github.com/MoonshotAI/kimi-code/commit/3de2880460f989d40fc886e4fe1328a850f96e3b) Thanks [@liruifengv](https://github.com/liruifengv)! - Show which api.json source a provider comes from in settings, keep its type, base URL and models read-only, and let you delete a single provider without it coming back on refresh, restore deleted providers with Restore all, or remove the whole source.

- [#6757](https://github.com/MoonshotAI/kimi-code/pull/6757) [`83e4f83`](https://github.com/MoonshotAI/kimi-code/commit/83e4f83b48099ff8508d9b61eaf0dff7cc897f49) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add quota reset cards to Settings > Account to view available cards, inspect 90-day card history, and redeem a card to restore plan usage. Open Settings > Account to view or use your cards.

- [#6645](https://github.com/MoonshotAI/kimi-code/pull/6645) [`cec3a0a`](https://github.com/MoonshotAI/kimi-code/commit/cec3a0a31167cad890164c7bcdbadd75e73149fb) Thanks [@sailist](https://github.com/sailist)! - Retire `WaitFor` for new sessions and remove the `wait_for` experimental flag and Desktop Lab toggle; `TaskOutput` now handles both waiting and reading output. Retired built-in tools (`deprecated: true` contributions) stay registered with the executor without entering the new-session tool registry: restored sessions whose initial tool set included `WaitFor` keep it visible and executable unless denied by tool policy, emitting `deprecated_tool_called` on each execution, and TUI, Desktop, and Web continue to render historical `WaitFor` results.

- [#5490](https://github.com/MoonshotAI/kimi-code/pull/5490) [`b3866ec`](https://github.com/MoonshotAI/kimi-code/commit/b3866ec20cdc033807ba73f9537c823489c96a24) Thanks [@7Sageer](https://github.com/7Sageer)! - Replace the single subagent model dropdown in Settings with an Available models multi-select, per-model descriptions and thinking effort, and a Model selection rule card.

- [#6644](https://github.com/MoonshotAI/kimi-code/pull/6644) [`d4626aa`](https://github.com/MoonshotAI/kimi-code/commit/d4626aa904877604e1eb35bbe155b8cee38f1144) Thanks [@sailist](https://github.com/sailist)! - Add blocking wait and incremental output to `TaskOutput`. `TaskOutput` accepts an optional `timeout` (`0`–`1500` seconds, default `0`, hard cap 25 minutes): `timeout=0` with `task_id` returns an immediate snapshot, while a positive `timeout` waits inside the current turn for a specific task or any running background task until completion, timeout, or steering (without stopping the task). Every call with `task_id` returns incremental `[new_output]` (capped at a 32 KiB tail on first read) plus up to 20 lines of `[old_output]` context, aligned to UTF-8 character boundaries, with omitted byte counts and `output_path` for full-log paging. TUI, Desktop, and Web render `TaskOutput` waiting, snapshot, timeout, and interrupted states, and queued input auto-steers during a blocking `TaskOutput` wait.

- [#6341](https://github.com/MoonshotAI/kimi-code/pull/6341) [`a9c5bb0`](https://github.com/MoonshotAI/kimi-code/commit/a9c5bb00972a526919a2d6312f3092d47bf9b30a) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Separate provider-overload and quota-exhaustion Tower wake backoff, legacy session `TowerExec` allowlist migration on restore, and continuation of failed injection-woken turns.

### Patch Changes

- [#6739](https://github.com/MoonshotAI/kimi-code/pull/6739) [`08d6e86`](https://github.com/MoonshotAI/kimi-code/commit/08d6e86147dbe126375bda2a4414058532b940bb) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the goal, skill, or sub agent task on approval cards so you can see what you are approving.

- [#6542](https://github.com/MoonshotAI/kimi-code/pull/6542) [`942eaa9`](https://github.com/MoonshotAI/kimi-code/commit/942eaa9e9930d60f13378b5b8729b08d901d87e2) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix experimental Tool approval review (`auto_review`) falling back to the main model instead of using the default Kimi Code review model when signed in.

- [#5522](https://github.com/MoonshotAI/kimi-code/pull/5522) [`a772738`](https://github.com/MoonshotAI/kimi-code/commit/a7727387bff42b050a7803b973893e75adb19255) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the default Kimi Code review setup for Auto Review when the main model is a Kimi Code model and `[auto_review]` does not set a model.

- [#6536](https://github.com/MoonshotAI/kimi-code/pull/6536) [`a21ce63`](https://github.com/MoonshotAI/kimi-code/commit/a21ce63a655f80e6a0979c0bc8625740d2b1348b) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the default Kimi Code review model for Tool approval review whenever signed in to Kimi Code even if the main model is from another provider, fall back silently when a review times out, and update the Lab description.

- [#6060](https://github.com/MoonshotAI/kimi-code/pull/6060) [`dba7ce9`](https://github.com/MoonshotAI/kimi-code/commit/dba7ce9f40e5fa8217d41b8d89666afc8c5b64be) Thanks [@7Sageer](https://github.com/7Sageer)! - Add experimental tool approval review (`auto_review`), where a separate model reviews Bash and MCP tool calls in Ask When Needed and Never Ask modes, directly blocks clear denials, and escalates ambiguous calls with confirmation reasons in Ask When Needed approval prompts. Enable it in `/lab` or Settings > Lab (**Tool approval review**), with `KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW=1`, or with `auto_review = true` under `[experimental.cli]` / `[experimental.desktop]`.

- [#6506](https://github.com/MoonshotAI/kimi-code/pull/6506) [`332b604`](https://github.com/MoonshotAI/kimi-code/commit/332b604d012a99fd18b518599122041791d93851) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep newly changed files visible in the Changes panel when an older Git status request finishes late.

- [#6584](https://github.com/MoonshotAI/kimi-code/pull/6584) [`31157dc`](https://github.com/MoonshotAI/kimi-code/commit/31157dcd7fa27b5418b8a8658e2c58a786f5da82) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show running background Bash tasks at the top of the task list with the newest started and completed tasks first, and keep task names visible before truncating long commands.

- [#6591](https://github.com/MoonshotAI/kimi-code/pull/6591) [`d50cf7d`](https://github.com/MoonshotAI/kimi-code/commit/d50cf7db1cfff530a292bd4848cf9f534fee2ff7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix occasional failures when the agent opens or takes control of a browser tab at the start of a turn. A delayed request can no longer take control on behalf of a different turn.

- [#6150](https://github.com/MoonshotAI/kimi-code/pull/6150) [`6d61b0f`](https://github.com/MoonshotAI/kimi-code/commit/6d61b0f3e6826b2b5d8289c4092d0477bb9ebee1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - The Beta context usage popover now opens on hover, shows the share of the context window used and the window size in its header, and adds free space and the auto-compaction buffer to the composition bar. Turn it on with Context usage under Settings > Lab.

- [#6150](https://github.com/MoonshotAI/kimi-code/pull/6150) [`6d61b0f`](https://github.com/MoonshotAI/kimi-code/commit/6d61b0f3e6826b2b5d8289c4092d0477bb9ebee1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Remove the View details panel from the Beta context usage feature; the composer ring and session info still show context usage and composition.

- [#6620](https://github.com/MoonshotAI/kimi-code/pull/6620) [`1eceb8b`](https://github.com/MoonshotAI/kimi-code/commit/1eceb8bd2efe541a3ccc4f552bbea2965e5568f7) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the active label on a goal creation card only after creation succeeds.

- [#6748](https://github.com/MoonshotAI/kimi-code/pull/6748) [`2173bef`](https://github.com/MoonshotAI/kimi-code/commit/2173befc93c3b05209ccf04e768c31f32c2213bf) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix copy buttons in local HTML files opened in the built-in browser leaving the clipboard unchanged.

- [#6665](https://github.com/MoonshotAI/kimi-code/pull/6665) [`f767203`](https://github.com/MoonshotAI/kimi-code/commit/f767203d85b8898fc6a2859fa3b1ed53541aefda) Thanks [@RealKai42](https://github.com/RealKai42)! - Prevent the plugin marketplace and My plugins from briefly appearing empty while loading.

- [#6725](https://github.com/MoonshotAI/kimi-code/pull/6725) [`8c44b63`](https://github.com/MoonshotAI/kimi-code/commit/8c44b63ad4e75dc3477ae031771ff798cf5319b4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Allow Canary PR preview to fall back to the previous published or cached PR preview bundle when a newly pushed commit is still building, show a "Not latest" indicator in the top-left pill while waiting, and switch to an "Update ready" indicator with one-click update once the latest preview bundle is published.

- [#6204](https://github.com/MoonshotAI/kimi-code/pull/6204) [`3ad323b`](https://github.com/MoonshotAI/kimi-code/commit/3ad323bc1c0e3aa8723fd76d5f7e1108f110a9ca) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show the restart confirmation inside the app when applying or exiting a PR preview, importing stable settings, or changing the runtime environment, instead of opening a system quit dialog.

- [#6616](https://github.com/MoonshotAI/kimi-code/pull/6616) [`60844da`](https://github.com/MoonshotAI/kimi-code/commit/60844da7f48b981abf71e969f565c2ad754b0fc3) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the provider submenu visible when opening the model picker for the first time.

- [#6481](https://github.com/MoonshotAI/kimi-code/pull/6481) [`8f014fa`](https://github.com/MoonshotAI/kimi-code/commit/8f014fab8a6d419909b34a051fce45ca9a5a046f) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep the Settings sidebar title pinned and tab rows at full height in short windows so only the tab list scrolls instead of compressing or scrolling away the header.

- [#6588](https://github.com/MoonshotAI/kimi-code/pull/6588) [`162794a`](https://github.com/MoonshotAI/kimi-code/commit/162794ad27e66aa75b27b3483d37a16bf45c09a5) Thanks [@liruifengv](https://github.com/liruifengv)! - Show announcements configured by Kimi Code when the desktop app starts, except while working in a business workspace.

- [#6204](https://github.com/MoonshotAI/kimi-code/pull/6204) [`3ad323b`](https://github.com/MoonshotAI/kimi-code/commit/3ad323bc1c0e3aa8723fd76d5f7e1108f110a9ca) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Render running sessions in the update restart confirmation dialog as a bulleted list.

- [#6514](https://github.com/MoonshotAI/kimi-code/pull/6514) [`e53db4e`](https://github.com/MoonshotAI/kimi-code/commit/e53db4ee83a04e7856c573af100abb1fe87153fa) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the end of the first command sometimes overwriting the prompt in a new Desktop terminal.

- [#6705](https://github.com/MoonshotAI/kimi-code/pull/6705) [`beffd1d`](https://github.com/MoonshotAI/kimi-code/commit/beffd1d6b7e3288156a300e20e0b311068f93e2e) Thanks [@Aries-441](https://github.com/Aries-441)! - Use `xhigh` thinking for Gemini models whose supported efforts include it, including models added under a custom name.

- [#6547](https://github.com/MoonshotAI/kimi-code/pull/6547) [`bba3f7f`](https://github.com/MoonshotAI/kimi-code/commit/bba3f7f04098f6ee4bb4b4348885305e4ccf3a65) Thanks [@liruifengv](https://github.com/liruifengv)! - Start fewer git processes when switching sessions and refreshing the session list.

- [#6686](https://github.com/MoonshotAI/kimi-code/pull/6686) [`82a3e02`](https://github.com/MoonshotAI/kimi-code/commit/82a3e02ee325a1ef90c9736601a721a234f3f85c) Thanks [@liruifengv](https://github.com/liruifengv)! - Start fewer git processes when switching sessions.

- [#5739](https://github.com/MoonshotAI/kimi-code/pull/5739) [`661fa2e`](https://github.com/MoonshotAI/kimi-code/commit/661fa2ec4cddc09d287d0a84f2208a6b2de2a744) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep a goal paused when you stop a regular turn after resuming a paused goal mid-turn instead of starting a new goal turn, and let the agent reactivate a blocked goal itself when you ask it to continue.

- [#5546](https://github.com/MoonshotAI/kimi-code/pull/5546) [`9d2c7ea`](https://github.com/MoonshotAI/kimi-code/commit/9d2c7eaff94cf2a22d519b87e862a2412cb59c0e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Format UI durations, download time remaining, plan reset countdowns, and retry or upgrade countdowns with localized units, roll spans of 24 hours or more into days, and show session search timestamps in the standard interface font instead of monospace.

- [#6621](https://github.com/MoonshotAI/kimi-code/pull/6621) [`ffca1ca`](https://github.com/MoonshotAI/kimi-code/commit/ffca1cae387b4373a893e58f4a0541c6ce6aefeb) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep typing responsive while local images load in a conversation and let you open large images that are still displayed.

- [#6754](https://github.com/MoonshotAI/kimi-code/pull/6754) [`01ee91b`](https://github.com/MoonshotAI/kimi-code/commit/01ee91b12ed7748544079dfb99a183e9c47e0264) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce memory use in long sessions with many tools that stream output.

- [#6429](https://github.com/MoonshotAI/kimi-code/pull/6429) [`d6ed9d1`](https://github.com/MoonshotAI/kimi-code/commit/d6ed9d126f066ed2de54ffdebd1d466d90ba5f6e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix code block horizontal scrollbars not scrolling code while syntax highlighting is still loading or unavailable.

- [#6355](https://github.com/MoonshotAI/kimi-code/pull/6355) [`41114aa`](https://github.com/MoonshotAI/kimi-code/commit/41114aa385484d1e8b8bf30744e5ff360a6f767f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fit widened Markdown tables to their content width instead of stretching them across the pane.

- [#6661](https://github.com/MoonshotAI/kimi-code/pull/6661) [`25bb7ed`](https://github.com/MoonshotAI/kimi-code/commit/25bb7ed9a53562fe45cf722b91e65fb97603a55d) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop automatically repeating MCP tool calls when a reply is lost.

- [#6651](https://github.com/MoonshotAI/kimi-code/pull/6651) [`f7bd4ca`](https://github.com/MoonshotAI/kimi-code/commit/f7bd4cabd7a893093968c4e62e181231d6d7d743) Thanks [@RealKai42](https://github.com/RealKai42)! - Prevent duplicate MCP tool calls when a server returns a malformed result.

- [#6762](https://github.com/MoonshotAI/kimi-code/pull/6762) [`f98ba9c`](https://github.com/MoonshotAI/kimi-code/commit/f98ba9cf2a678ca20e135901e5604c494b7f30a8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix tools missing from MCP servers that return their tool list in several pages.

- [#6563](https://github.com/MoonshotAI/kimi-code/pull/6563) [`a0a1afa`](https://github.com/MoonshotAI/kimi-code/commit/a0a1afabbbfb7b62627da1798807caeeebd38b49) Thanks [@7Sageer](https://github.com/7Sageer)! - Use cloud-tuned main agent instructions for signed-in Kimi Code models when available, falling back to the bundled ones. Set `cloud_instructions = false` in `config.toml` to always use the bundled instructions.

- [#6563](https://github.com/MoonshotAI/kimi-code/pull/6563) [`a0a1afa`](https://github.com/MoonshotAI/kimi-code/commit/a0a1afabbbfb7b62627da1798807caeeebd38b49) Thanks [@7Sageer](https://github.com/7Sageer)! - Move the NotifyUser, plan mode, and TodoList guidance from the system prompt into their tool descriptions, and share one set of reply-writing rules across hosts; on desktop this drops the prose-first, bullet-style, and table hints. No setting restores the previous wording.

- [#6564](https://github.com/MoonshotAI/kimi-code/pull/6564) [`51c81da`](https://github.com/MoonshotAI/kimi-code/commit/51c81da60592476e1db3caa86ac0c364bd7d6287) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix flickering messages and overlapping controls in narrow conversation panes.

- [#6629](https://github.com/MoonshotAI/kimi-code/pull/6629) [`e8cb11e`](https://github.com/MoonshotAI/kimi-code/commit/e8cb11e878d20a81be5a0fc7f88edf5f5260c092) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep command output visible once in the conversation when you stop a running command.

- [#6522](https://github.com/MoonshotAI/kimi-code/pull/6522) [`9f71aa1`](https://github.com/MoonshotAI/kimi-code/commit/9f71aa107fc2d6c1e21e7eb13f5370d3833c5101) Thanks [@RealKai42](https://github.com/RealKai42)! - Session titles and last prompts in the session list now only reflect prompts that actually ran, and a message withdrawn right after sending no longer reaches the model.

- [#6595](https://github.com/MoonshotAI/kimi-code/pull/6595) [`0617ada`](https://github.com/MoonshotAI/kimi-code/commit/0617ada3376e184dda834489d5acc6bf0101b605) Thanks [@sailist](https://github.com/sailist)! - Skip prompt prediction when reopening a session whose last turn ended more than 15 minutes ago.

- [#6455](https://github.com/MoonshotAI/kimi-code/pull/6455) [`716027a`](https://github.com/MoonshotAI/kimi-code/commit/716027a41e8dde6463f6b8bfa42a9769b65dc07f) Thanks [@sailist](https://github.com/sailist)! - Sending a message no longer waits for prompt hooks or the turn to start, and a message whose prompt hook fails before its turn starts now shows the hook error in the conversation instead of a send-failure notice. Stopping a message before the server has queued it puts the message and its attachments back in the input box as a draft and never sends it to the model.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix requests failing instead of being compacted or resent with fewer images when a gateway rejects them as too large with an HTML or plain-text page.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix empty error messages when a model provider or gateway returns an HTML page, plain text, or no message.

- [#6472](https://github.com/MoonshotAI/kimi-code/pull/6472) [`5787b63`](https://github.com/MoonshotAI/kimi-code/commit/5787b638d9485ecf2197556c7a46902c934d95aa) Thanks [@liruifengv](https://github.com/liruifengv)! - Changing the API key of a provider imported from api.json in settings now applies to every provider from that registry and is no longer reverted when models refresh.

- [#6489](https://github.com/MoonshotAI/kimi-code/pull/6489) [`b337b00`](https://github.com/MoonshotAI/kimi-code/commit/b337b00811c9e12ad9ed13f7c0b230def9fdb09e) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve the design and interactions of remote control pages on mobile.

- [#6516](https://github.com/MoonshotAI/kimi-code/pull/6516) [`2c81b58`](https://github.com/MoonshotAI/kimi-code/commit/2c81b58671417e2f647adf3baee04681f08dd938) Thanks [@liruifengv](https://github.com/liruifengv)! - Reconnect immediately when you return to the app after it was in the background, and show the realtime connection error only if the connection is still down 4 seconds later.

- [#5600](https://github.com/MoonshotAI/kimi-code/pull/5600) [`5e0f66a`](https://github.com/MoonshotAI/kimi-code/commit/5e0f66ae8b11a0dd7fe178f965b484e408d7ab7a) Thanks [@RealKai42](https://github.com/RealKai42)! - Recall the prompt that started a new conversation with the up key.

- [#6424](https://github.com/MoonshotAI/kimi-code/pull/6424) [`46f3d6b`](https://github.com/MoonshotAI/kimi-code/commit/46f3d6bba97cd043daa0954fcdd7511c48a0b968) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep connection errors and other notifications from covering the message input while reconnecting.

- [#6749](https://github.com/MoonshotAI/kimi-code/pull/6749) [`59a0fec`](https://github.com/MoonshotAI/kimi-code/commit/59a0fecb86e57c9620769c0a46d08f9cab898910) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the sidebar losing your SSH hosts and their projects when a connected host changes its own SSH host list.

- [#6517](https://github.com/MoonshotAI/kimi-code/pull/6517) [`fc9697c`](https://github.com/MoonshotAI/kimi-code/commit/fc9697c9ca54da8a51bba1c12eab609f859a4b1e) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the /status, /login, and /clear slash commands and the status panel dialog.

- [#6625](https://github.com/MoonshotAI/kimi-code/pull/6625) [`fba05fe`](https://github.com/MoonshotAI/kimi-code/commit/fba05fe11870560d3235453eb4bd5e4d0d66ae06) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix requests failing after you reopen an older session that used a tool without arguments.

- [#6660](https://github.com/MoonshotAI/kimi-code/pull/6660) [`a053884`](https://github.com/MoonshotAI/kimi-code/commit/a0538842bb5e87affd06fd429de4d79723aff810) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep your latest instructions when reopening or forking a conversation that compacted after an interrupted tool call.

- [#6759](https://github.com/MoonshotAI/kimi-code/pull/6759) [`f94e3f0`](https://github.com/MoonshotAI/kimi-code/commit/f94e3f006b9843c40c2062ae92c82bb5299981ff) Thanks [@RealKai42](https://github.com/RealKai42)! - Update bundled dependencies to fix published security advisories. On Windows, put MCP server arguments in `args` rather than in `command`.

- [#6530](https://github.com/MoonshotAI/kimi-code/pull/6530) [`f2b2a5d`](https://github.com/MoonshotAI/kimi-code/commit/f2b2a5de1cc8cc81b7d0f3a499671f7e59326d58) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix an error that could prevent sending the first message in a new conversation.

- [#6635](https://github.com/MoonshotAI/kimi-code/pull/6635) [`cf2de54`](https://github.com/MoonshotAI/kimi-code/commit/cf2de54873a193d1714114e14b32782d9abb0053) Thanks [@RealKai42](https://github.com/RealKai42)! - Preserve conversation history and instruction updates when switching between clients, and report conflicting edits before confirming them.

- [#6616](https://github.com/MoonshotAI/kimi-code/pull/6616) [`60844da`](https://github.com/MoonshotAI/kimi-code/commit/60844da7f48b981abf71e969f565c2ad754b0fc3) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep sidebar titles intact after the first reply, follow-up messages, and renames in another client.

- [#6762](https://github.com/MoonshotAI/kimi-code/pull/6762) [`f98ba9c`](https://github.com/MoonshotAI/kimi-code/commit/f98ba9cf2a678ca20e135901e5604c494b7f30a8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix "Show more" under a sidebar project listing no older sessions after you continue the last session shown.

- [#6658](https://github.com/MoonshotAI/kimi-code/pull/6658) [`5b674b2`](https://github.com/MoonshotAI/kimi-code/commit/5b674b24545b664f542e5f7cb55bb480343c712c) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep long command logs accessible after a stop and flag background output that may still change.

- [#6638](https://github.com/MoonshotAI/kimi-code/pull/6638) [`25e791b`](https://github.com/MoonshotAI/kimi-code/commit/25e791b2ab518bee2de025c89c9f256eac7c47f5) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep a stopped subagent's unfinished findings available even when it takes time to exit.

- [#6650](https://github.com/MoonshotAI/kimi-code/pull/6650) [`4c099cb`](https://github.com/MoonshotAI/kimi-code/commit/4c099cb1c7c14390848ecc26248cb242f45ca607) Thanks [@RealKai42](https://github.com/RealKai42)! - Reduce CPU use when displaying streamed tool arguments.

- [#6752](https://github.com/MoonshotAI/kimi-code/pull/6752) [`f36086c`](https://github.com/MoonshotAI/kimi-code/commit/f36086cd81b196f75c5afcbee90434342a6716a4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix failed subagents showing `[object Object]` instead of the model provider's error message.

- [#6576](https://github.com/MoonshotAI/kimi-code/pull/6576) [`017d09b`](https://github.com/MoonshotAI/kimi-code/commit/017d09b5df734f1fab7e49ed5d82c8648a9c093b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix the effort indicator showing a stale level after switching between sessions on different SSH hosts

- [#6747](https://github.com/MoonshotAI/kimi-code/pull/6747) [`8bec78e`](https://github.com/MoonshotAI/kimi-code/commit/8bec78e912a42d266fe7c97022dc12303152f4a3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix closing an idle terminal on Windows sometimes warning that system processes are still running in it.

- [#6767](https://github.com/MoonshotAI/kimi-code/pull/6767) [`93c052a`](https://github.com/MoonshotAI/kimi-code/commit/93c052a04b368af1f9fa2f6fda16cb5530432705) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep the settings and account menu open when you are not signed in or your session expires.

- [#6523](https://github.com/MoonshotAI/kimi-code/pull/6523) [`e7d3196`](https://github.com/MoonshotAI/kimi-code/commit/e7d3196569ba4d76f41fcb8a5556e19a9ac438ba) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix intermittent Tower failures when multiple agents update tasks or send messages at the same time on Windows.

- [#6454](https://github.com/MoonshotAI/kimi-code/pull/6454) [`34f7a9f`](https://github.com/MoonshotAI/kimi-code/commit/34f7a9fd26e1a245bae9da2d07047451fdd0eaf4) Thanks [@sailist](https://github.com/sailist)! - Show a "Prompt blocked by a hook" card with the hook's reason when a hook blocks a prompt, including the first prompt of a new session, and label sessions without a title as "New session" in the sidebar.

- [#6505](https://github.com/MoonshotAI/kimi-code/pull/6505) [`818f700`](https://github.com/MoonshotAI/kimi-code/commit/818f7007beaf3bc10c41b534d978ad0119570d62) Thanks [@7Sageer](https://github.com/7Sageer)! - Automatically omit older videos when their combined duration exceeds Kimi's 500-second per-request limit instead of failing the request.

- [#6539](https://github.com/MoonshotAI/kimi-code/pull/6539) [`e5faede`](https://github.com/MoonshotAI/kimi-code/commit/e5faedebfa5af880128a66ce0e4f7f72330689f4) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce interface stutter on Windows while git checks and local commands start.

- [#6642](https://github.com/MoonshotAI/kimi-code/pull/6642) [`4180835`](https://github.com/MoonshotAI/kimi-code/commit/41808353412b0c4a6c69ba7773493a26a85e6519) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the message input available after a missing worktree is recreated.

- [#6506](https://github.com/MoonshotAI/kimi-code/pull/6506) [`332b604`](https://github.com/MoonshotAI/kimi-code/commit/332b604d012a99fd18b518599122041791d93851) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the first message from appearing twice and blocking follow-up messages after switching a worktree session to local mode.

- [#6506](https://github.com/MoonshotAI/kimi-code/pull/6506) [`332b604`](https://github.com/MoonshotAI/kimi-code/commit/332b604d012a99fd18b518599122041791d93851) Thanks [@RealKai42](https://github.com/RealKai42)! - Show recovery options when you reopen a conversation whose worktree was removed, even with the session info panel closed.

## 1.7.2

### Patch Changes

- [#6716](https://github.com/MoonshotAI/kimi-code/pull/6716) [`189b313`](https://github.com/MoonshotAI/kimi-code/commit/189b31389f061d0d3dc3f277abec47117f526411) Thanks [@sailist](https://github.com/sailist)! - Fix Anthropic tool-use turns sending redacted thinking back to the API as a regular thinking block.

- [#6697](https://github.com/MoonshotAI/kimi-code/pull/6697) [`70f7d1a`](https://github.com/MoonshotAI/kimi-code/commit/70f7d1a9ae0c83b2eb538b88c39ec7363c1e8931) Thanks [@sailist](https://github.com/sailist)! - Fix the first message in a new conversation briefly flickering back to the creating screen when MCP servers are slow to start.

- [#6696](https://github.com/MoonshotAI/kimi-code/pull/6696) [`cbf8edf`](https://github.com/MoonshotAI/kimi-code/commit/cbf8edfd13c6783570a77ad040a495502c0bf195) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Align the session status indicator and the context compaction progress card to the same height.

- [#6713](https://github.com/MoonshotAI/kimi-code/pull/6713) [`12381f0`](https://github.com/MoonshotAI/kimi-code/commit/12381f0cac98cd005520b390abd4153c9ddf76a2) Thanks [@sailist](https://github.com/sailist)! - Stop sending tool update reminders when a tool changes only its description.

- [#6698](https://github.com/MoonshotAI/kimi-code/pull/6698) [`1cd6ade`](https://github.com/MoonshotAI/kimi-code/commit/1cd6ade4237d476cb5a7b1ba51affed4b07bc262) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the conversation briefly jumping or going blank right after sending a message in a long conversation.

- [#6700](https://github.com/MoonshotAI/kimi-code/pull/6700) [`071aaa9`](https://github.com/MoonshotAI/kimi-code/commit/071aaa9f3cf329d0af8294368a8acd55d0b6a754) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the conversation briefly going blank after sending a message when the previous reply has folded steps.

- [#6719](https://github.com/MoonshotAI/kimi-code/pull/6719) [`2f06668`](https://github.com/MoonshotAI/kimi-code/commit/2f0666800e920fe3af820ea5bfd25d7b6e9331f9) Thanks [@liruifengv](https://github.com/liruifengv)! - Show your message immediately when sending to an idle session, instead of waiting for the server to accept it.

- [#6707](https://github.com/MoonshotAI/kimi-code/pull/6707) [`4470efa`](https://github.com/MoonshotAI/kimi-code/commit/4470efa34c77ec150fcfd1d834684cbe443bd0a6) Thanks [@sailist](https://github.com/sailist)! - Fix sessions getting stuck retrying empty or thinking-only responses near the model context limit instead of compacting the conversation and continuing.

- [#6694](https://github.com/MoonshotAI/kimi-code/pull/6694) [`1d56c3b`](https://github.com/MoonshotAI/kimi-code/commit/1d56c3bc26045d1b5a64e14a2abc7ea9cf12eac8) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Wrap long lines in the pasted text dialog instead of showing a horizontal scrollbar.

- [#6699](https://github.com/MoonshotAI/kimi-code/pull/6699) [`ceee22d`](https://github.com/MoonshotAI/kimi-code/commit/ceee22d822cc5bf4da86483f289fa62a7e6ff5ce) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix sending a message with very long pasted text failing with a "Cannot connect" error; messages over the size limit now show a clear notice instead.

## 1.7.1

### Patch Changes

- [#6178](https://github.com/MoonshotAI/kimi-code/pull/6178) [`b90ad00`](https://github.com/MoonshotAI/kimi-code/commit/b90ad00eafed6f63812dd40219dd69f86c08ff3d) Thanks [@sailist](https://github.com/sailist)! - Write Bash command output directly to the task log file and stop terminating background tasks after 16 MiB of output.

- [#6371](https://github.com/MoonshotAI/kimi-code/pull/6371) [`71e842f`](https://github.com/MoonshotAI/kimi-code/commit/71e842f399358d968789e15bae72366ed39ae19c) Thanks [@chengluyu](https://github.com/chengluyu)! - Keep browser annotations open when switching apps and show a window-level confirmation before closing an annotation with an unsaved comment.

- [#6370](https://github.com/MoonshotAI/kimi-code/pull/6370) [`7a85ef0`](https://github.com/MoonshotAI/kimi-code/commit/7a85ef03d69c3fa446d18dcb92d4edb0bdc96e2a) Thanks [@chengluyu](https://github.com/chengluyu)! - Select parent elements in page annotation with Command+Scroll on macOS or Alt+Scroll on Windows and Linux, one level per scroll gesture, with a compact shortcut hint that moves out of the way of the pointer and highlighted elements; unmodified scrolling now scrolls the page normally.

- [#6372](https://github.com/MoonshotAI/kimi-code/pull/6372) [`4c28cf2`](https://github.com/MoonshotAI/kimi-code/commit/4c28cf2c49578b880411b80cb583e617499fd559) Thanks [@chengluyu](https://github.com/chengluyu)! - Keep the browser control status pill opaque in dark mode and reduced motion, and shake it gently with a subtle border pulse when page input is blocked.

- [#5602](https://github.com/MoonshotAI/kimi-code/pull/5602) [`efd3526`](https://github.com/MoonshotAI/kimi-code/commit/efd352695ddc3adf2206ff6e113767564ce8bd5e) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop asking you to approve the agent's built-in browser actions after you take over the browser.

- [#6226](https://github.com/MoonshotAI/kimi-code/pull/6226) [`e5f5e28`](https://github.com/MoonshotAI/kimi-code/commit/e5f5e2873f843d4b8cbda0d6c8eb81748143a4cf) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix Canary PR previews being rolled back as a startup failure after reopening the app while it was already running.

- [#6227](https://github.com/MoonshotAI/kimi-code/pull/6227) [`4be8056`](https://github.com/MoonshotAI/kimi-code/commit/4be8056dcd60f17f978d6458c7b81293631ee705) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix the terminal failing to open in Canary PR previews.

- [#6223](https://github.com/MoonshotAI/kimi-code/pull/6223) [`9fd6a87`](https://github.com/MoonshotAI/kimi-code/commit/9fd6a8721f7237e6884604433e4ea1a6788e9878) Thanks [@7Sageer](https://github.com/7Sageer)! - Upload agent-read images without shrinking them to `[image] read_byte_budget` (uploads grow larger and `[image] read_byte_budget` now applies only to inline delivery; `[image] max_edge_px` still caps resolution) and raise the default inline read cap from 256 KB to 500 KB (older inline images leave request history sooner; set `[image] read_byte_budget = 262144` to restore the previous cap).

- [#6228](https://github.com/MoonshotAI/kimi-code/pull/6228) [`f82e4ba`](https://github.com/MoonshotAI/kimi-code/commit/f82e4ba5080551cb339b132432bf42d4fb325767) Thanks [@sailist](https://github.com/sailist)! - Keep the context left after compaction within the model's compaction threshold so oversized prompts sent near the context limit recover in one compaction instead of failing repeatedly with context overflow.

- [#6280](https://github.com/MoonshotAI/kimi-code/pull/6280) [`9bb6fe6`](https://github.com/MoonshotAI/kimi-code/commit/9bb6fe6a958d67cc88feb738f7b80891a9c29ca2) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep the context compaction timer running when switching between sessions or reopening the app.

- [#6310](https://github.com/MoonshotAI/kimi-code/pull/6310) [`9a8ca04`](https://github.com/MoonshotAI/kimi-code/commit/9a8ca041f76fafc6b296c730b2cbf48dd3bdc585) Thanks [@sailist](https://github.com/sailist)! - Bound compaction summary requests to the latest usage-anchored assistant message (`[0..k]`), pairing its tool calls with short `[Tool result omitted for compaction]` placeholders instead of sending large trailing tool outputs, while still replacing the trailing tool results in session history. This prevents concurrent large tool results from pushing compaction or overflow-recovery requests past the model context window and clamping the summary completion budget to 1 token, and shrinks the oldest history instead of retrying the same request when a window-squeezed summary stops during thinking without producing text.

- [#6375](https://github.com/MoonshotAI/kimi-code/pull/6375) [`5c0256c`](https://github.com/MoonshotAI/kimi-code/commit/5c0256c929571fe17081c109a55d8882c48ac49c) Thanks [@chengluyu](https://github.com/chengluyu)! - Open the browser annotation editor next to the clicked reference pill so comments and screenshot settings can be viewed and updated, preserve existing comments when re-inserting a browser reference from the @ menu, and show a pointer cursor over clickable browser reference pills.

- [#6358](https://github.com/MoonshotAI/kimi-code/pull/6358) [`98a71a9`](https://github.com/MoonshotAI/kimi-code/commit/98a71a95337de6c78c045ca859d9f7ba85b31f26) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the context usage summary at full opacity during background refreshes instead of dimming it, and animate composition bar width changes.

- [#6176](https://github.com/MoonshotAI/kimi-code/pull/6176) [`a3cd154`](https://github.com/MoonshotAI/kimi-code/commit/a3cd1546afbc465160ea430500f3c04ecf1dc179) Thanks [@sailist](https://github.com/sailist)! - Hide intermediate file summaries and reply actions until a continuous run of steered or queued turns finishes.

- [#6297](https://github.com/MoonshotAI/kimi-code/pull/6297) [`efc4417`](https://github.com/MoonshotAI/kimi-code/commit/efc4417f80d9ebc14380e6d1a462e1fd2c46fc9c) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix the step metrics row missing in debug mode after replies that end with an empty text part, such as Gemini replies.

- [#6168](https://github.com/MoonshotAI/kimi-code/pull/6168) [`9d5cf5c`](https://github.com/MoonshotAI/kimi-code/commit/9d5cf5cd5d1c638d79982f941565ae4cb23fc039) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the built-in browser occasionally rejecting the first browser action of a new turn.

- [#6161](https://github.com/MoonshotAI/kimi-code/pull/6161) [`02f06c1`](https://github.com/MoonshotAI/kimi-code/commit/02f06c1a7e9b90c8e92258f8d65fd2ba5e4d8b0d) Thanks [@sailist](https://github.com/sailist)! - Keep the full first user message intact during context compaction, and summarize later oversized messages instead of cutting them into fragments.

- [#6304](https://github.com/MoonshotAI/kimi-code/pull/6304) [`7746f84`](https://github.com/MoonshotAI/kimi-code/commit/7746f84066c5d6bf53b9c0115d4ff1bb1dc916ec) Thanks [@sailist](https://github.com/sailist)! - Keep `@` file search in the composer menu responsive while typing, stream results in large projects, and rank files consistently regardless of installed search tools.

- [#6325](https://github.com/MoonshotAI/kimi-code/pull/6325) [`a26f21f`](https://github.com/MoonshotAI/kimi-code/commit/a26f21f8e6c08df1bf03226a8affd9dbbd42a58b) Thanks [@liruifengv](https://github.com/liruifengv)! - Allow Windows uninstall to continue when lid-close power settings cannot be restored, add Reload Window and Force Quit to the tray menu, and include recent crash reports in feedback diagnostics.

- [#6202](https://github.com/MoonshotAI/kimi-code/pull/6202) [`ea3d32b`](https://github.com/MoonshotAI/kimi-code/commit/ea3d32b960946cd654cc6f387ca257a72998855a) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Remove the duplicate restart notice shown when toggling Tower in Lab settings.

- [#6179](https://github.com/MoonshotAI/kimi-code/pull/6179) [`720c78c`](https://github.com/MoonshotAI/kimi-code/commit/720c78c1ffcb763c0017bfc5ba8ec897d7ac4d5e) Thanks [@liruifengv](https://github.com/liruifengv)! - Switching sessions or project drafts no longer plays open or close animations for the sidebar, right panel, session info or bottom terminal.

- [#6313](https://github.com/MoonshotAI/kimi-code/pull/6313) [`6f842f9`](https://github.com/MoonshotAI/kimi-code/commit/6f842f93b1ccf252dc127139363847f4ea22eb06) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show unread, pending, and recent sessions in the macOS Dock menu, and add recent sessions and a New Session shortcut to the system tray menu. Right-click the Dock icon or click the menu bar icon to jump into a session.

- [#6222](https://github.com/MoonshotAI/kimi-code/pull/6222) [`f2c2f18`](https://github.com/MoonshotAI/kimi-code/commit/f2c2f18f3bc9e8e0f8e5cfe68223a7cb90f6f6ac) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix a Desktop started from a Desktop terminal or agent ignoring the `KIMI_CODE_HOME` passed to it.

- [#6218](https://github.com/MoonshotAI/kimi-code/pull/6218) [`c533fc4`](https://github.com/MoonshotAI/kimi-code/commit/c533fc403b194561defcff66db9d9c82f8df2d2a) Thanks [@liruifengv](https://github.com/liruifengv)! - Project skills in the composer's `/` and `@` menus are now labeled with only their folder name instead of "Project".

- [#6136](https://github.com/MoonshotAI/kimi-code/pull/6136) [`6def98c`](https://github.com/MoonshotAI/kimi-code/commit/6def98c150fcb50ef5f7ff6f29419fba3ae0228e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show specific failure details when fetching a custom provider model list fails.

- [#6373](https://github.com/MoonshotAI/kimi-code/pull/6373) [`43e04ca`](https://github.com/MoonshotAI/kimi-code/commit/43e04ca0b680d2435bc59c7736eebaf0c690c206) Thanks [@chengluyu](https://github.com/chengluyu)! - Keep browser pages behind the loading screen when the desktop app reloads.

- [#6220](https://github.com/MoonshotAI/kimi-code/pull/6220) [`3ed10cd`](https://github.com/MoonshotAI/kimi-code/commit/3ed10cd22b51fee5a5ae73763236b3b046e4f8fc) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Render todo approval items and running background task lists as semantic lists with non-selectable markers and hanging indents.

- [#6179](https://github.com/MoonshotAI/kimi-code/pull/6179) [`720c78c`](https://github.com/MoonshotAI/kimi-code/commit/720c78c1ffcb763c0017bfc5ba8ec897d7ac4d5e) Thanks [@liruifengv](https://github.com/liruifengv)! - Session info now stays shown beside the open right panel once you turn it on there, in every session and after restarting.

- [#6218](https://github.com/MoonshotAI/kimi-code/pull/6218) [`c533fc4`](https://github.com/MoonshotAI/kimi-code/commit/c533fc403b194561defcff66db9d9c82f8df2d2a) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve the order of the Skills menu.

- [#6241](https://github.com/MoonshotAI/kimi-code/pull/6241) [`596d6a1`](https://github.com/MoonshotAI/kimi-code/commit/596d6a19157b1841f325d06d31c7bc326c869e4a) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Define full light and dark ANSI 16-color palettes and enforce a 4.5:1 minimum contrast ratio in the built-in terminal.

- [#6170](https://github.com/MoonshotAI/kimi-code/pull/6170) [`49ff446`](https://github.com/MoonshotAI/kimi-code/commit/49ff4463a68780df7e46c97afd922a51ad7bfff7) Thanks [@liruifengv](https://github.com/liruifengv)! - Expanding a chat table no longer hides the session info panel, and the conversation outline now always stays visible beside the messages.

- [#6201](https://github.com/MoonshotAI/kimi-code/pull/6201) [`a7885e2`](https://github.com/MoonshotAI/kimi-code/commit/a7885e2e583bef8b6748060be85502557d0a56b8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the Enter key that sends a message also confirming the dialog the message opened, which skipped the prompt to choose a workspace first before the user could read it.

- [#6180](https://github.com/MoonshotAI/kimi-code/pull/6180) [`580d40e`](https://github.com/MoonshotAI/kimi-code/commit/580d40ed08b015a12d4bdf45eb1cae966fdddfd9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add an optional contact email field to the global feedback dialog and reply dislike feedback popover.

- [#6345](https://github.com/MoonshotAI/kimi-code/pull/6345) [`eebb92b`](https://github.com/MoonshotAI/kimi-code/commit/eebb92b30ae44f5a2bce47bb66d78593943bfee2) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix images in an assistant reply flickering while the rest of the reply is still streaming.

- [#6286](https://github.com/MoonshotAI/kimi-code/pull/6286) [`011b00a`](https://github.com/MoonshotAI/kimi-code/commit/011b00ae58d2f51e298940785f6d73619727c394) Thanks [@sailist](https://github.com/sailist)! - Capture `x-request-id` response headers on Google Gemini and Vertex AI requests so error reports and feedback include the request ID when the endpoint provides one.

- [#6194](https://github.com/MoonshotAI/kimi-code/pull/6194) [`40c9fda`](https://github.com/MoonshotAI/kimi-code/commit/40c9fdad305c7ed85fc41476b896009f0228459e) Thanks [@7Sageer](https://github.com/7Sageer)! - Send over-budget images at full resolution as JPEG when possible and flatten transparent PNG backgrounds onto white instead of shrinking them first.

- [#6257](https://github.com/MoonshotAI/kimi-code/pull/6257) [`482a458`](https://github.com/MoonshotAI/kimi-code/commit/482a458e345d28ec10afff46a0b8e17ede4be088) Thanks [@sailist](https://github.com/sailist)! - Keep context token counts near the last measured size when a response is interrupted, avoiding unexpected automatic compaction in long sessions.

- [#6273](https://github.com/MoonshotAI/kimi-code/pull/6273) [`a33f335`](https://github.com/MoonshotAI/kimi-code/commit/a33f335924664feb9c9517e3b833d1d05f23cde6) Thanks [@sailist](https://github.com/sailist)! - Fix resumed sessions failing every request with a tool schema validation error when MCP tools declare top-level oneOf or anyOf parameter unions.

- [#6087](https://github.com/MoonshotAI/kimi-code/pull/6087) [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81) Thanks [@sailist](https://github.com/sailist)! - Report conservative context token counts, trigger automatic compaction strictly from the latest assistant token usage instead of pending prompt size, and budget compaction requests from that measured usage.

- [#6281](https://github.com/MoonshotAI/kimi-code/pull/6281) [`de5754c`](https://github.com/MoonshotAI/kimi-code/commit/de5754c19cafb82ee73b7d1925ff8637553d0d82) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Render local images in chat responses when paths contain parentheses, spaces, ~, or file:// URLs, and for images larger than 10 MB.

- [#6250](https://github.com/MoonshotAI/kimi-code/pull/6250) [`9e4871f`](https://github.com/MoonshotAI/kimi-code/commit/9e4871fed05c553e9c591cff24a4cf26ec2ec13d) Thanks [@sailist](https://github.com/sailist)! - Apply MCP servers added, updated, enabled, disabled, or removed during a session automatically, announcing tool changes without requiring /reload or /new.

- [#5854](https://github.com/MoonshotAI/kimi-code/pull/5854) [`7713b03`](https://github.com/MoonshotAI/kimi-code/commit/7713b0319a650553731826f73b997201d68511e9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Disconnect stdio MCP servers that send a message or an unterminated stream larger than 32 MiB. Raise `[mcp] max_stdio_message_bytes` in `config.toml` or set `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES` if a server needs larger messages.

- [#6289](https://github.com/MoonshotAI/kimi-code/pull/6289) [`fc646df`](https://github.com/MoonshotAI/kimi-code/commit/fc646dff7b8b6cedcb88584ea57d421268eab165) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop re-uploading earlier images on every step when the model endpoint does not support file uploads.

- [#6258](https://github.com/MoonshotAI/kimi-code/pull/6258) [`ca80a04`](https://github.com/MoonshotAI/kimi-code/commit/ca80a04e68dab0a67f8d5dee2d4ed4a0497fe92f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Make `@` file search match case-insensitively instead of only for all-lowercase queries, and rank exact-case matches first within the same match tier.

- [#6354](https://github.com/MoonshotAI/kimi-code/pull/6354) [`7b2bead`](https://github.com/MoonshotAI/kimi-code/commit/7b2bead73d8c629d094ff106338ead1c4bb19c88) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Reject `Origin: null`, malformed `Origin` headers, and non-HTTP(S) loopback origins on embedded local server HTTP CORS and WebSocket requests.

- [#6288](https://github.com/MoonshotAI/kimi-code/pull/6288) [`e9cd847`](https://github.com/MoonshotAI/kimi-code/commit/e9cd84721c2aef23a238414c87ff507ded052c72) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show a Member badge on paid plugins in Desktop/Web and show a membership credit notice before first-time paid plugin installs in Desktop/Web and CLI `/plugins`. Signed-out users are prompted to log in (continuing the install automatically in Desktop/Web), and Free or Go users are directed to upgrade instead of installing directly.

- [#6262](https://github.com/MoonshotAI/kimi-code/pull/6262) [`7c2783d`](https://github.com/MoonshotAI/kimi-code/commit/7c2783d2d8de882d01a72720301ca00e316d230d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep `.git` and `node_modules` collapsed to a single line and omit `.DS_Store` files in the workspace directory overview in the system prompt.

- [#6272](https://github.com/MoonshotAI/kimi-code/pull/6272) [`271d8a1`](https://github.com/MoonshotAI/kimi-code/commit/271d8a118ba15999732cd3538b7f8e2c24bdf932) Thanks [@sailist](https://github.com/sailist)! - Download remote images returned by MCP tools locally before sending them to the model, and fall back to a text link when an image cannot be downloaded so the session stays usable.

- [#6277](https://github.com/MoonshotAI/kimi-code/pull/6277) [`8917389`](https://github.com/MoonshotAI/kimi-code/commit/89173890bdbb81cf5bec0dcb7fbae40382397772) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Remove the floating restore pill from the expanded right panel. Use the tab bar restore button or press Esc to return to split view.

- [#6201](https://github.com/MoonshotAI/kimi-code/pull/6201) [`a7885e2`](https://github.com/MoonshotAI/kimi-code/commit/a7885e2e583bef8b6748060be85502557d0a56b8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix reopening a session that failed to load showing an empty conversation with no error; it now loads again and says why it cannot open.

- [#6042](https://github.com/MoonshotAI/kimi-code/pull/6042) [`2c38574`](https://github.com/MoonshotAI/kimi-code/commit/2c38574823fff9a42ff54fd27cf0b622f5246818) Thanks [@sailist](https://github.com/sailist)! - Sync queued prompts directly from the server with drag-to-reorder, edit, delete, and send-now actions across connected clients, and show a scheduled /compact as a removable status row above the queue and in the context usage ring and card. Submitting /compact with Enter, Mod+Enter, or Mod+S while a turn is running schedules it after the current turn and clears the draft, and Esc or the stop button during compaction cancels the compaction without removing queued prompts.

- [#6181](https://github.com/MoonshotAI/kimi-code/pull/6181) [`2b0acc0`](https://github.com/MoonshotAI/kimi-code/commit/2b0acc0bcc26e00dae09bd50a4208df5eae05ae4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the sidebar sometimes keeping a session's first prompt as its name after the generated title arrived at the end of the first turn.

- [#6264](https://github.com/MoonshotAI/kimi-code/pull/6264) [`f35cc11`](https://github.com/MoonshotAI/kimi-code/commit/f35cc1165e89bf8d22bf4c78d7707c46714116bc) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep recently used session emojis, recently used models, the running-send mode, and the running-send tip dismissal in the data directory instead of in each window, so Desktop, `kimi web` and Remote Control share them.

- [#6363](https://github.com/MoonshotAI/kimi-code/pull/6363) [`496a058`](https://github.com/MoonshotAI/kimi-code/commit/496a058f28613f62ff1c25c758a59a8222fa87c6) Thanks [@liruifengv](https://github.com/liruifengv)! - Show only the added, updated, or removed skills when the skill catalog changes during a session, instead of repeating the full skill list.

- [#6362](https://github.com/MoonshotAI/kimi-code/pull/6362) [`3a2ae9d`](https://github.com/MoonshotAI/kimi-code/commit/3a2ae9da1df6203f3ba2bf97757b7f82df638786) Thanks [@liruifengv](https://github.com/liruifengv)! - Avoid repeated skill catalog reminders when plugins or skill folders refresh without a lasting change.

- [#6252](https://github.com/MoonshotAI/kimi-code/pull/6252) [`d0f0ff1`](https://github.com/MoonshotAI/kimi-code/commit/d0f0ff18367d9dd1750822c1e7ff807e347a3158) Thanks [@7Sageer](https://github.com/7Sageer)! - Show remote stdout in SSH host connection error details when the remote exits without writing to stderr.

- [#6296](https://github.com/MoonshotAI/kimi-code/pull/6296) [`9eda9fb`](https://github.com/MoonshotAI/kimi-code/commit/9eda9fbffa598de9fc549602cdebdb0c479a9eba) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show the provider, model, and request ID under each step's metrics in debug mode.

- [#6421](https://github.com/MoonshotAI/kimi-code/pull/6421) [`ad556ae`](https://github.com/MoonshotAI/kimi-code/commit/ad556aeca9beeba97c9ef0f238923c47a47b0cef) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep a conversation turn expanded while it waits for approval or an answer.

- [#6336](https://github.com/MoonshotAI/kimi-code/pull/6336) [`d280977`](https://github.com/MoonshotAI/kimi-code/commit/d280977bbc8442a219a99431624fb9d2432457a0) Thanks [@7Sageer](https://github.com/7Sageer)! - Preserve original images in sessions and fit them to each model's delivery channel when sending requests.

- [#6205](https://github.com/MoonshotAI/kimi-code/pull/6205) [`5baa38a`](https://github.com/MoonshotAI/kimi-code/commit/5baa38a5c11ea367f6add5a00068ca5b15bb0b33) Thanks [@liruifengv](https://github.com/liruifengv)! - Replace the MIME type and file size shown for files that can't be previewed with a short "can't preview this file format" notice, and show that notice instead of a broken image when an image can't be displayed.

- [#6186](https://github.com/MoonshotAI/kimi-code/pull/6186) [`eb68fba`](https://github.com/MoonshotAI/kimi-code/commit/eb68fba8c0e387ad1aa7b1528bff85f36246c241) Thanks [@liruifengv](https://github.com/liruifengv)! - Show worktrees in Settings under the project of the sessions using them, keeping managed projects separate from implicit directories and worktrees without sessions.

## 1.7.0

### Minor Changes

- [#5395](https://github.com/MoonshotAI/kimi-code/pull/5395) [`8a9fe4c`](https://github.com/MoonshotAI/kimi-code/commit/8a9fe4c237463b05b3d9a54a7fb76969452b90e8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Go back and forward between the sessions you have viewed with Cmd+[ and Cmd+] (Alt+Left and Alt+Right on Windows and Linux) or the mouse back and forward buttons. With Settings > Lab > Session mentions on, back and forward buttons also appear at the top left.

- [#5722](https://github.com/MoonshotAI/kimi-code/pull/5722) [`dc4014a`](https://github.com/MoonshotAI/kimi-code/commit/dc4014accfbe80c61ed2f0e8a71339878d471843) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Add the TowerExec JavaScript sandbox (`tower.*`) as tower mode's single orchestration tool, replacing the individual Tower tools. Enable it with the `tower` experiment and `/tower on`.

### Patch Changes

- [#6172](https://github.com/MoonshotAI/kimi-code/pull/6172) [`22052ec`](https://github.com/MoonshotAI/kimi-code/commit/22052ecdc7a4309cc17615c964196e6c69b6b504) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix an internal error dialog when the model catalog refreshes while a subagent or side chat still uses a removed model.

- [#5913](https://github.com/MoonshotAI/kimi-code/pull/5913) [`b5169dd`](https://github.com/MoonshotAI/kimi-code/commit/b5169dda6735822e0cd445c3baa8614c4ab17739) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix failed conversation compaction when context usage is overestimated.

- [#5980](https://github.com/MoonshotAI/kimi-code/pull/5980) [`86a2758`](https://github.com/MoonshotAI/kimi-code/commit/86a275816f08beb0462f91f4e0c4a8cceeb1857e) Thanks [@liruifengv](https://github.com/liruifengv)! - Show a one-time startup notice explaining that new CLI sessions are hidden from Desktop by default and can be imported manually.

- [#5815](https://github.com/MoonshotAI/kimi-code/pull/5815) [`4a30fde`](https://github.com/MoonshotAI/kimi-code/commit/4a30fdec7a9491bb7f75266352f148f7de4bbb71) Thanks [@RealKai42](https://github.com/RealKai42)! - Include the memory used by processes the app starts, such as MCP servers and shell commands, in diagnostics exports and performance metrics, without their command-line arguments.

- [#6133](https://github.com/MoonshotAI/kimi-code/pull/6133) [`bea2c5d`](https://github.com/MoonshotAI/kimi-code/commit/bea2c5d3f5b6da7313f557428278b91a7583dfdb) Thanks [@RealKai42](https://github.com/RealKai42)! - Forking a session while its first reply is still running now keeps the session's model, thinking level and permission mode.

- [#5936](https://github.com/MoonshotAI/kimi-code/pull/5936) [`b43156c`](https://github.com/MoonshotAI/kimi-code/commit/b43156c0b227ae9cf73a033380eabd96ecb6ebb2) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix quitting while a background command is still running sometimes reporting the command to the model as failed.

- [#5834](https://github.com/MoonshotAI/kimi-code/pull/5834) [`9f60f3c`](https://github.com/MoonshotAI/kimi-code/commit/9f60f3c566f42d8cc6f4829cfc0ce047c8029527) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix MCP servers and background commands being left running after quitting Desktop.

- [#5957](https://github.com/MoonshotAI/kimi-code/pull/5957) [`e40c456`](https://github.com/MoonshotAI/kimi-code/commit/e40c4563cf0d13f3dd8820b51c459862ccee23d3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix quitting sometimes pausing for about 5 seconds before the app closes.

- [#6057](https://github.com/MoonshotAI/kimi-code/pull/6057) [`13fa3d7`](https://github.com/MoonshotAI/kimi-code/commit/13fa3d7a43dc073fde2cde8bb517b32cb806cc1a) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Remove the built-in server version row from the About settings page.

- [#5861](https://github.com/MoonshotAI/kimi-code/pull/5861) [`a8e9579`](https://github.com/MoonshotAI/kimi-code/commit/a8e957986d723b2ad0e72d598fc54f1b43145ce0) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show the status code, retry countdown, and raw error reason while retrying a failed model request, with full details on hover.

- [#6021](https://github.com/MoonshotAI/kimi-code/pull/6021) [`b9dcf32`](https://github.com/MoonshotAI/kimi-code/commit/b9dcf32ba773db544a41921448c47991fb01e7d6) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a new session sometimes missing from the session list and the project's session count for up to a minute after you open a new project, when you already have many sessions.

- [#6099](https://github.com/MoonshotAI/kimi-code/pull/6099) [`74518cb`](https://github.com/MoonshotAI/kimi-code/commit/74518cbf6602e4deb769690eb1affe370b67a025) Thanks [@RealKai42](https://github.com/RealKai42)! - Stopping a message right after sending it now stops it, instead of the message still being sent to the model.

- [#6084](https://github.com/MoonshotAI/kimi-code/pull/6084) [`d9dcc15`](https://github.com/MoonshotAI/kimi-code/commit/d9dcc151ba11e1fcbdf9888b3c4ac6773a930f13) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the built-in browser uploading files from anywhere in the home folder without asking when the Downloads folder is set to the home folder, as on Linux systems without XDG user directories.

- [#6106](https://github.com/MoonshotAI/kimi-code/pull/6106) [`095dafa`](https://github.com/MoonshotAI/kimi-code/commit/095dafaf0ffdbf40abc10ab0b38900964a9876d4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix deleting a worktree on Windows sometimes failing with "directory in use" and leaving an empty folder behind.

- [#6045](https://github.com/MoonshotAI/kimi-code/pull/6045) [`c8be92f`](https://github.com/MoonshotAI/kimi-code/commit/c8be92f50c8a0195008a9cbb1634181112672889) Thanks [@liruifengv](https://github.com/liruifengv)! - Switching models before starting a session now selects the model's own default thinking effort, and the new session uses that effort instead of the global default.

- [#6015](https://github.com/MoonshotAI/kimi-code/pull/6015) [`220db5f`](https://github.com/MoonshotAI/kimi-code/commit/220db5fc1d3c7516b6c485dc2cb7862dafeb2b77) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix memory use growing with every request in long sessions that use Gemini or Vertex AI models.

- [#5865](https://github.com/MoonshotAI/kimi-code/pull/5865) [`e11612c`](https://github.com/MoonshotAI/kimi-code/commit/e11612c531b6617cd800f14aa1e2e8b1d3505a4f) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix git commands run in a terminal sometimes failing with "index.lock: File exists" while the app shows the project's git status or a file diff.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Allow `/undo`, `/compact`, and `:continue` when a held session has only pending reminders, and close or archive sessions with unasked side chats without a 3-second stall.

- [#6044](https://github.com/MoonshotAI/kimi-code/pull/6044) [`b8733af`](https://github.com/MoonshotAI/kimi-code/commit/b8733af81bf07eefbbde58f334eec7ded519f1f0) Thanks [@sailist](https://github.com/sailist)! - Fix undo and manual compaction staying blocked after a background task finishes during a turn that is then stopped.

- [#5992](https://github.com/MoonshotAI/kimi-code/pull/5992) [`d0a3461`](https://github.com/MoonshotAI/kimi-code/commit/d0a3461cabb80a2b351af65e0d1801e2dc9957eb) Thanks [@sailist](https://github.com/sailist)! - Apply hooks saved to config.toml automatically in running sessions when file watching is enabled, without requiring /plugins reload or /reload.

- [#5986](https://github.com/MoonshotAI/kimi-code/pull/5986) [`30fcc5e`](https://github.com/MoonshotAI/kimi-code/commit/30fcc5ea0b5f26a762b243f74db34b2887ecc714) Thanks [@sailist](https://github.com/sailist)! - Keep resumed sessions working when earlier inline images, videos, or audio were spilled to local storage.

- [#6182](https://github.com/MoonshotAI/kimi-code/pull/6182) [`5113da7`](https://github.com/MoonshotAI/kimi-code/commit/5113da7a29d2b702668eac404b81f654c58224d9) Thanks [@github-actions](https://github.com/apps/github-actions)! - Add copy, save, reveal-in-folder, and open-with-default-app buttons to the image viewer, and make them work for local images in replies.

- [#5929](https://github.com/MoonshotAI/kimi-code/pull/5929) [`8167ac3`](https://github.com/MoonshotAI/kimi-code/commit/8167ac38d8e9c655e5e16150525f3f576f46e249) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the model picker briefly showing the previous model after a switch and dropping a model or thinking choice made right afterwards.

- [#5807](https://github.com/MoonshotAI/kimi-code/pull/5807) [`5d4d61d`](https://github.com/MoonshotAI/kimi-code/commit/5d4d61d20df64c08c697a59d41f68237ef3ed1f6) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the Interrupt button briefly disappearing right after sending a message.

- [#6164](https://github.com/MoonshotAI/kimi-code/pull/6164) [`33eaa67`](https://github.com/MoonshotAI/kimi-code/commit/33eaa6760dd4764ffa6089fcc96c782e49609896) Thanks [@7Sageer](https://github.com/7Sageer)! - Shorten the description of the unified image and video reading option in Settings > Lab and remove internal tool names.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep backing off when reconnecting an MCP server that disconnects soon after it connects, instead of restarting it every few seconds.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop leaving stdio MCP server processes running after a server disconnects and is restarted.

- [#6053](https://github.com/MoonshotAI/kimi-code/pull/6053) [`2e15a7d`](https://github.com/MoonshotAI/kimi-code/commit/2e15a7dc61600c83e48bf14e0fe7886317d91495) Thanks [@liruifengv](https://github.com/liruifengv)! - Picking a model or thinking effort in the model picker now saves both as the default for new sessions; for Kimi subscription models, an effort at or above the model's default effort is saved as the model's default effort.

- [#6083](https://github.com/MoonshotAI/kimi-code/pull/6083) [`43ec981`](https://github.com/MoonshotAI/kimi-code/commit/43ec981b5a0cace18221dfd3e2f460d072f71515) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Accept empty business workspace names from the OAuth workspaces endpoint instead of failing with a malformed-response or schema validation error, and display unnamed business workspaces as "Not set" ("未设置" in Chinese) across the CLI, Desktop, Web, and VS Code workspace menus.

- [#6046](https://github.com/MoonshotAI/kimi-code/pull/6046) [`3b7cdc8`](https://github.com/MoonshotAI/kimi-code/commit/3b7cdc89238e22a285b68405d3f38f18a91602e1) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix full-resolution image reads failing for images larger than 256 KB.

- [#5801](https://github.com/MoonshotAI/kimi-code/pull/5801) [`af183cc`](https://github.com/MoonshotAI/kimi-code/commit/af183cca00c5a1b811a61db0d0524424c8995515) Thanks [@7Sageer](https://github.com/7Sageer)! - Add an experimental `read_media_merged` option to read images and videos directly with `Read` instead of a separate `ReadMediaFile` tool in new sessions. Enable it in `/lab`, Settings > Lab, or via `KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED=1`.

- [#6053](https://github.com/MoonshotAI/kimi-code/pull/6053) [`2e15a7d`](https://github.com/MoonshotAI/kimi-code/commit/2e15a7dc61600c83e48bf14e0fe7886317d91495) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the "Thinking by default" option from Settings; pick a thinking effort in the model picker to change the default instead.

- [#6182](https://github.com/MoonshotAI/kimi-code/pull/6182) [`5113da7`](https://github.com/MoonshotAI/kimi-code/commit/5113da7a29d2b702668eac404b81f654c58224d9) Thanks [@github-actions](https://github.com/apps/github-actions)! - Limit images in chat replies to 360 px tall, and Markdown images elsewhere to the window height.

- [#6043](https://github.com/MoonshotAI/kimi-code/pull/6043) [`ef18a57`](https://github.com/MoonshotAI/kimi-code/commit/ef18a5799fdb53f4125ac52b1363bdbc9105b9d1) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Restore the spinning indicator for in-progress todo items in both inline cards and the progress panel above the input box.

- [#6158](https://github.com/MoonshotAI/kimi-code/pull/6158) [`6a0e400`](https://github.com/MoonshotAI/kimi-code/commit/6a0e400b5fa0c30d49f4206a3fe3b99a913a283f) Thanks [@sailist](https://github.com/sailist)! - Open existing session lists without waiting for background session index rebuilds or database locks held by other Kimi Code processes.

- [#6082](https://github.com/MoonshotAI/kimi-code/pull/6082) [`c543fa9`](https://github.com/MoonshotAI/kimi-code/commit/c543fa9fe68c52480bbf6a5e43f472587f95cb88) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop dimming SSH host names in settings when a host is turned off.

- [#6185](https://github.com/MoonshotAI/kimi-code/pull/6185) [`0cc369c`](https://github.com/MoonshotAI/kimi-code/commit/0cc369c0d6f14f0b9a8ccafe270715da8775ce7b) Thanks [@Grapedge](https://github.com/Grapedge)! - The agent now reports results directly, without unrequested disclaimers or rebuttals of points you did not raise.

- [#5998](https://github.com/MoonshotAI/kimi-code/pull/5998) [`132c91a`](https://github.com/MoonshotAI/kimi-code/commit/132c91a817675805b5a3fdbdd7da7cba52009331) Thanks [@sailist](https://github.com/sailist)! - Run file edits and writes from parallel tool calls before dependent shell commands, and allow read-only shell commands to run concurrently.

- [#6182](https://github.com/MoonshotAI/kimi-code/pull/6182) [`5113da7`](https://github.com/MoonshotAI/kimi-code/commit/5113da7a29d2b702668eac404b81f654c58224d9) Thanks [@github-actions](https://github.com/apps/github-actions)! - Show images returned by tools, including ReadMediaFile, inside their tool row instead of as a separate card above the reply; expand the row to see the image.

- [#5868](https://github.com/MoonshotAI/kimi-code/pull/5868) [`1852455`](https://github.com/MoonshotAI/kimi-code/commit/185245529fc138603ee466a2a554f63039ea48e7) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopening, forking or compacting a session no longer breaks the prompt cache for a few rare kinds of tool results.

- [#6058](https://github.com/MoonshotAI/kimi-code/pull/6058) [`fe3f739`](https://github.com/MoonshotAI/kimi-code/commit/fe3f7394389c4bceb2a819073eec740cb81b3fe6) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopening a session no longer breaks the prompt cache when a tool call failed with an error or was stopped earlier in the session.

- [#5874](https://github.com/MoonshotAI/kimi-code/pull/5874) [`f48ec4e`](https://github.com/MoonshotAI/kimi-code/commit/f48ec4ec37afd02820d1fd72196fc06e4074796a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the conversation jumping further than intended when you start scrolling up from the latest message.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the app on Windows occasionally reporting a session as not found, or reading settings as empty, while another Kimi Code process was saving the same file.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Show project MCP config paths in their real letter case on Windows instead of all lowercase.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix project changes occasionally failing on Windows when the app and the CLI update projects at the same time.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the app's local server stopping on Windows when a folder that holds a watched project file, such as `.kimi-code/`, is deleted.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the worktree list on Windows not showing which project each worktree belongs to, and failing to remove a worktree whose folder was already deleted.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix repository skills not being found on Windows when a session runs in its own worktree, including a skill picked while the worktree was still being set up.

- [#6124](https://github.com/MoonshotAI/kimi-code/pull/6124) [`808c175`](https://github.com/MoonshotAI/kimi-code/commit/808c175fd09c5d4f7f174f777f13199bd5a0fe27) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Record when the new-session environment picker opens and why the Worktree option is unavailable.

- [#6022](https://github.com/MoonshotAI/kimi-code/pull/6022) [`695365e`](https://github.com/MoonshotAI/kimi-code/commit/695365e704e1f71d6c2551eeb79aa85fa791ff49) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a failed worktree setup leaving a stale git worktree entry behind, which made the same name unavailable afterwards.

## 1.6.1

### Patch Changes

- [#5871](https://github.com/MoonshotAI/kimi-code/pull/5871) [`b2f47b8`](https://github.com/MoonshotAI/kimi-code/commit/b2f47b810f34881ba036776bfe984ee42565dc5d) Thanks [@sailist](https://github.com/sailist)! - Fix follow-up requests failing with HTTP 400 after tool calls when OpenAI-compatible third-party providers return custom extension fields.

- [#6070](https://github.com/MoonshotAI/kimi-code/pull/6070) [`4de5b72`](https://github.com/MoonshotAI/kimi-code/commit/4de5b7224b233e3a7419fabfbbc336c3bed30d39) Thanks [@github-actions](https://github.com/apps/github-actions)! - Show invalid tool call arguments as a failed tool result so the agent can correct the call instead of ending the turn with a provider error. Invalid calls are no longer retried transparently in the background: the failed tool call, the assistant text before it, and its token usage are now kept visible in the conversation.

- [#6078](https://github.com/MoonshotAI/kimi-code/pull/6078) [`2d03874`](https://github.com/MoonshotAI/kimi-code/commit/2d03874886918d11d2e08533485e2428a80b8b26) Thanks [@sailist](https://github.com/sailist)! - Fix model requests failing with HTTP 400 when an MCP server or user-registered tool provides an empty or untyped parameter schema.

## 1.6.0

### Minor Changes

- [#5723](https://github.com/MoonshotAI/kimi-code/pull/5723) [`5421e73`](https://github.com/MoonshotAI/kimi-code/commit/5421e73f1ff7f8431662428d1eec58a5d41e55cd) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Type / after a space or newline inside a draft to insert a skill pill at the cursor without clearing the surrounding text; typing 、 inside a draft stays plain punctuation. Turn off "Use / for skills in drafts" in Composer settings to open slash commands only at the start of the input.

- [#5579](https://github.com/MoonshotAI/kimi-code/pull/5579) [`6c6021b`](https://github.com/MoonshotAI/kimi-code/commit/6c6021b89e556277b9456ab92f8c52e85143178a) Thanks [@Grapedge](https://github.com/Grapedge)! - Add personal and business workspace switching in the account menu.

- [#5333](https://github.com/MoonshotAI/kimi-code/pull/5333) [`a731006`](https://github.com/MoonshotAI/kimi-code/commit/a731006e0204ffb2aafd5eb5b4f24996fbaaa3d8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Split Settings > Lab into `Beta` (`Context usage` and `Prompt prediction`, with an `Enable all Beta features` switch) and `Experimental` (`Progress updates`, `Session mentions`, `Tabbed session list`, and `Tower multi-agent mode`), store Desktop Lab toggles under `[experimental.desktop]` in `config.toml` (isolated from CLI `[experimental.cli]` and login-shell `KIMI_CODE_EXPERIMENTAL_*` exports) with automatic migration from legacy `localStorage`, and scope `KIMI_CODE_EXPERIMENTAL_FLAG=1` to `Beta` features; the `WaitFor` tool is also no longer enabled by default (set `[experimental.desktop] wait_for = true` or `KIMI_CODE_EXPERIMENTAL_WAIT_FOR=1` to enable it).

- [#5748](https://github.com/MoonshotAI/kimi-code/pull/5748) [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284) Thanks [@sailist](https://github.com/sailist)! - Add organization-managed policy support for enforcing configuration, system-prompt instructions, hooks, MCP servers, read-only managed plugins, and model, permission, tool, and plugin restrictions. Administrators can place `config.toml`, `config.d/*.toml`, `policy.toml`, `AGENTS.md`, `rules/*.md`, `mcp.json`, or `plugins/<dir>/` in `/Library/Application Support/Kimi/Code` (macOS), `/etc/kimi/code` (Linux), or `%ProgramData%\Kimi\Code` (Windows) to apply them to every session, including resumed sessions.

- [#5388](https://github.com/MoonshotAI/kimi-code/pull/5388) [`2d745f1`](https://github.com/MoonshotAI/kimi-code/commit/2d745f1d1dbaeedee647037b6f42a1fdc97f2afd) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Open a session in the desktop app from a `kimi-code://sessions/<session ID>` link, and copy a session's link from the session menu in the header or the sidebar.

- [#5091](https://github.com/MoonshotAI/kimi-code/pull/5091) [`48de2e1`](https://github.com/MoonshotAI/kimi-code/commit/48de2e11765a2190488f2d757c4b9fa20f5ce1c7) Thanks [@chengluyu](https://github.com/chengluyu)! - Add per-session git worktrees. Choose Worktree in the Environment selector when starting a session on a git project to run it on its own branch in a separate directory, and manage worktrees in Settings > Worktrees.

- [#5521](https://github.com/MoonshotAI/kimi-code/pull/5521) [`ccbe111`](https://github.com/MoonshotAI/kimi-code/commit/ccbe111d7203de72eef4128ab478f13f92cec1f1) Thanks [@sailist](https://github.com/sailist)! - Start new sessions with swarm mode on when the `KIMI_CODE_SWARM=1` environment variable is set. Turning swarm mode on no longer injects a workflow reminder into the conversation.

- [#5663](https://github.com/MoonshotAI/kimi-code/pull/5663) [`5eb183d`](https://github.com/MoonshotAI/kimi-code/commit/5eb183d973d818688bf47b6cde5c84648e4b5c80) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Keep pins, sidebar order and layout, and onboarding in the data directory instead of in each window, so Desktop, `kimi web` and Remote Control show the same sidebar. Project names that were only renamed in one window move to the server, so every window shows them.

### Patch Changes

- [#5244](https://github.com/MoonshotAI/kimi-code/pull/5244) [`63338e9`](https://github.com/MoonshotAI/kimi-code/commit/63338e9d06ff31ca4a37c0af1dfba195ff66ab63) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop a running UserPromptSubmit hook when you cancel the turn and discard its result.

- [#5595](https://github.com/MoonshotAI/kimi-code/pull/5595) [`42dc696`](https://github.com/MoonshotAI/kimi-code/commit/42dc696f084a984c800d08bf1fe889f9d3a7d082) Thanks [@sailist](https://github.com/sailist)! - Fix reopening a session sometimes failing with "updated by another client" when an MCP server fails to connect during startup.

- [#5429](https://github.com/MoonshotAI/kimi-code/pull/5429) [`0d50327`](https://github.com/MoonshotAI/kimi-code/commit/0d50327f71cf5413c1726a6eb4d5f4a9507ef484) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Match the timestamp font size and color next to assistant reply feedback buttons with user message timestamps.

- [#5585](https://github.com/MoonshotAI/kimi-code/pull/5585) [`a4bc573`](https://github.com/MoonshotAI/kimi-code/commit/a4bc57319e1ed0840ab5a3217d718b23443fbce8) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopening a session no longer breaks the prompt cache when a permission rule denied a shell command earlier in the session.

- [#5537](https://github.com/MoonshotAI/kimi-code/pull/5537) [`7e728f1`](https://github.com/MoonshotAI/kimi-code/commit/7e728f1cb80136aa6e87319365f08f892cb9388f) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix a styling issue in the plan revision editor.

- [#5394](https://github.com/MoonshotAI/kimi-code/pull/5394) [`4d833db`](https://github.com/MoonshotAI/kimi-code/commit/4d833dbe5d75f6ab208d4fb904280051ba6f8696) Thanks [@RealKai42](https://github.com/RealKai42)! - Prevent prompts cancelled before their first step from reaching the model.

- [#5795](https://github.com/MoonshotAI/kimi-code/pull/5795) [`f70b86a`](https://github.com/MoonshotAI/kimi-code/commit/f70b86aceff659c05672955ced775327dec28e4c) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce stuttering when opening long conversations.

- [#5457](https://github.com/MoonshotAI/kimi-code/pull/5457) [`7331cdc`](https://github.com/MoonshotAI/kimi-code/commit/7331cdc6aa96da6ca4e57f1bec18fcbed9dbfd17) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Preserve blank lines and omit line numbers when copying from code and diff views, and select the terminal buffer when choosing Select All from the menu in a focused terminal.

- [#5511](https://github.com/MoonshotAI/kimi-code/pull/5511) [`cc879bd`](https://github.com/MoonshotAI/kimi-code/commit/cc879bda2eda4b1d78024a8673c27f21c2e12f4c) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Preserve trailing newlines and original LF or CRLF line endings when copying code blocks, and scope select-all to content in diff lists and Bash sub-agent panels.

- [#5639](https://github.com/MoonshotAI/kimi-code/pull/5639) [`c5d039d`](https://github.com/MoonshotAI/kimi-code/commit/c5d039d2ae29430712ecf6e7438e0e6b4f1f93fa) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Wrap the context compaction card in narrow conversation columns so its token delta badge and chevron do not overflow the border.

- [#5538](https://github.com/MoonshotAI/kimi-code/pull/5538) [`2def6b4`](https://github.com/MoonshotAI/kimi-code/commit/2def6b449c0cdf0192c13ec5b544ee04ec9e0efb) Thanks [@7Sageer](https://github.com/7Sageer)! - Compaction close to the context window now summarizes the earliest messages instead of dropping them, and a summary that reaches the output limit fails the compaction instead of being retried.

- [#5639](https://github.com/MoonshotAI/kimi-code/pull/5639) [`c5d039d`](https://github.com/MoonshotAI/kimi-code/commit/c5d039d2ae29430712ecf6e7438e0e6b4f1f93fa) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Exclude discarded thinking tokens from the context token count reported after compaction.

- [#5707](https://github.com/MoonshotAI/kimi-code/pull/5707) [`73b1082`](https://github.com/MoonshotAI/kimi-code/commit/73b108292fc6e7f492881f71955322babb25955b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Align the running steer tip width with the message input and make its spacing consistent with the work pills above and the input below.

- [#5443](https://github.com/MoonshotAI/kimi-code/pull/5443) [`7157001`](https://github.com/MoonshotAI/kimi-code/commit/715700143f299dc1de5211865a4c9ca48448b3e4) Thanks [@RealKai42](https://github.com/RealKai42)! - Show when the composer is waiting for project trust and preserve drafts and attachments.

- [#5464](https://github.com/MoonshotAI/kimi-code/pull/5464) [`7900abe`](https://github.com/MoonshotAI/kimi-code/commit/7900abe6eebc40ff00973b8ef40e2f17f41a83b1) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show a centered loading overlay in the composer while checking project trust.

- [#5785](https://github.com/MoonshotAI/kimi-code/pull/5785) [`83fa756`](https://github.com/MoonshotAI/kimi-code/commit/83fa7566e55579a8b2978390fcbbe86aa62bbcac) Thanks [@sailist](https://github.com/sailist)! - Preserve comments and table order in config.toml when logging in, logging out, or updating settings.

- [#5657](https://github.com/MoonshotAI/kimi-code/pull/5657) [`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864) Thanks [@RealKai42](https://github.com/RealKai42)! - Show config.toml warnings, such as an invalid section or a deprecated key, when the app starts, and keep them on screen until you close them or fix the file.

- [#5489](https://github.com/MoonshotAI/kimi-code/pull/5489) [`c33c8b2`](https://github.com/MoonshotAI/kimi-code/commit/c33c8b297a1ecc4b37980c55b52d7c1ab7c7f716) Thanks [@liruifengv](https://github.com/liruifengv)! - Ask for confirmation before closing Settings from the shortcut or menu with unsaved global AGENTS.md edits.

- [#5436](https://github.com/MoonshotAI/kimi-code/pull/5436) [`b0235b3`](https://github.com/MoonshotAI/kimi-code/commit/b0235b31411f83177192f6e9242782d563072a99) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix dropped requests to open projects or sessions and start new chats during desktop startup or reload.

- [#5685](https://github.com/MoonshotAI/kimi-code/pull/5685) [`fd1e8df`](https://github.com/MoonshotAI/kimi-code/commit/fd1e8dfd154edacfd4e927ad1e48d0d5fa17ff28) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix local network connections from Bash, the terminal, and the built-in browser failing on macOS without a permission prompt.

- [#5724](https://github.com/MoonshotAI/kimi-code/pull/5724) [`46cb5b2`](https://github.com/MoonshotAI/kimi-code/commit/46cb5b2cafc694074d903753f9a2bb2f77efc523) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix an internal error dialog when an SSH host disconnects during in-flight requests.

- [#5551](https://github.com/MoonshotAI/kimi-code/pull/5551) [`05e6d05`](https://github.com/MoonshotAI/kimi-code/commit/05e6d05afd2a555a3ed058a201c2c5503f15760a) Thanks [@liruifengv](https://github.com/liruifengv)! - Open release notes after a manual update check finds a new version, while keeping download confirmation in the dialog.

- [#5592](https://github.com/MoonshotAI/kimi-code/pull/5592) [`10cbda8`](https://github.com/MoonshotAI/kimi-code/commit/10cbda8cc3f4e39e860caba6f321c26023a4e196) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix updated MCP tools appearing unavailable in ongoing and restored conversations.

- [#5454](https://github.com/MoonshotAI/kimi-code/pull/5454) [`5b4fa96`](https://github.com/MoonshotAI/kimi-code/commit/5b4fa96cb8a2ac3bd9398e4d5ffba93b7e631d47) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix automatic compaction being discarded and turns ending as cancelled when `loop_control.compaction_trigger_ratio` is set below 0.85.

- [#5764](https://github.com/MoonshotAI/kimi-code/pull/5764) [`47329e3`](https://github.com/MoonshotAI/kimi-code/commit/47329e3491f403dcbd2282b03d736f77f0ea17ff) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Restore an expanded right panel with Esc or an in-panel restore button without rejecting pending plan approvals.

- [#5452](https://github.com/MoonshotAI/kimi-code/pull/5452) [`90c3ca6`](https://github.com/MoonshotAI/kimi-code/commit/90c3ca6b01d2cd837b1f461eca4e6ecf4f316fe3) Thanks [@RealKai42](https://github.com/RealKai42)! - Rank files excluded by `.gitignore` below equally matching file suggestions outside a git repository when fd is installed.

- [#5725](https://github.com/MoonshotAI/kimi-code/pull/5725) [`318b207`](https://github.com/MoonshotAI/kimi-code/commit/318b2075ec9d86d7848ec4a85271656a139d2381) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Record global feedback dialog and reply rating funnel outcomes in telemetry.

- [#5741](https://github.com/MoonshotAI/kimi-code/pull/5741) [`7ed0981`](https://github.com/MoonshotAI/kimi-code/commit/7ed09816db7ae7c7887badbed9206d68592c1650) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Make feedback session uploads more reliable on Windows by using the system proxy when no proxy environment variable is set, tolerating transient file locks during export, and retrying timed-out uploads.

- [#5665](https://github.com/MoonshotAI/kimi-code/pull/5665) [`5292a6e`](https://github.com/MoonshotAI/kimi-code/commit/5292a6e21f16afdf07269fdcceeb468beed27ccf) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Record feedback submission and attachment upload outcomes in telemetry.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Add a 30-second timeout to FetchURL requests.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Prevent FetchURL from crashing when concurrent HTTPS requests encounter unreachable IPv6 addresses.

- [#5780](https://github.com/MoonshotAI/kimi-code/pull/5780) [`3f6e78b`](https://github.com/MoonshotAI/kimi-code/commit/3f6e78b83a2b067036743510f83ee508f7adf638) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix stretched image previews for cropped images and keep gallery navigation arrows clear of wide images.

- [#5599](https://github.com/MoonshotAI/kimi-code/pull/5599) [`a271189`](https://github.com/MoonshotAI/kimi-code/commit/a27118918d9d170bf7b003d5a5dc058a0518d5e8) Thanks [@sailist](https://github.com/sailist)! - Prevent undone prompts from reappearing and keep follow-up turns correctly assigned when forking older sessions.

- [#5372](https://github.com/MoonshotAI/kimi-code/pull/5372) [`14958e0`](https://github.com/MoonshotAI/kimi-code/commit/14958e050fd38d691b28fe199ca13087962224d4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Replace unintended browser focus outlines and message or scroll container focus rings with theme-consistent keyboard focus styles.

- [#5331](https://github.com/MoonshotAI/kimi-code/pull/5331) [`9788fe0`](https://github.com/MoonshotAI/kimi-code/commit/9788fe0471e5ec12f410c426ab7b52655f64cad4) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Open file links that start with ~/ in previews and native applications.

- [#5761](https://github.com/MoonshotAI/kimi-code/pull/5761) [`13b273f`](https://github.com/MoonshotAI/kimi-code/commit/13b273f487c2bbab214c77e1274a6846d7c7c8d0) Thanks [@sailist](https://github.com/sailist)! - Fix Kimi requests failing with schema validation errors when MCP tools use mixed-type enums, nullable type arrays, unions with a parent type, tuples, or recursive references.

- [#5752](https://github.com/MoonshotAI/kimi-code/pull/5752) [`bfd1ab0`](https://github.com/MoonshotAI/kimi-code/commit/bfd1ab0f1697262c9a16a8da9447ae18e57398e1) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Warn that Lab Beta and Experimental features may be unstable, require confirmation before enabling all Beta features, and allow turning off a single Beta feature while keeping the others enabled.

- [#5708](https://github.com/MoonshotAI/kimi-code/pull/5708) [`c90910b`](https://github.com/MoonshotAI/kimi-code/commit/c90910b77b2a7cfd82d3ed398f82361e4155020f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add a **Wait for background tasks** toggle under **Settings > Lab > Experimental** so you can enable the `WaitFor` tool in the desktop app and web UI.

- [#5505](https://github.com/MoonshotAI/kimi-code/pull/5505) [`d98f858`](https://github.com/MoonshotAI/kimi-code/commit/d98f858e15d2a0d45bc5142d1dc79b39feaa2a3d) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix sessions and Remote Control reporting they are in use after the process holding them exited and another program reused its process ID.

- [#5487](https://github.com/MoonshotAI/kimi-code/pull/5487) [`b8f4b35`](https://github.com/MoonshotAI/kimi-code/commit/b8f4b356dd6b000ec61f1f8c44348ced59bef0c9) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix skills, `AGENTS.md` files, and project configuration created just as file watching starts going unnoticed on macOS.

- [#5762](https://github.com/MoonshotAI/kimi-code/pull/5762) [`8b154cb`](https://github.com/MoonshotAI/kimi-code/commit/8b154cb6b06f007eb41cf072f0e6c853db3d6858) Thanks [@sailist](https://github.com/sailist)! - Show organization-managed plugins as read-only in plugin settings and prevent duplicate configuration warning toasts.

- [#5427](https://github.com/MoonshotAI/kimi-code/pull/5427) [`9640d22`](https://github.com/MoonshotAI/kimi-code/commit/9640d22e881a38cde7b0b23fcbf07c36de49b28b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Make inline code in Markdown headings match the heading font size.

- [#5555](https://github.com/MoonshotAI/kimi-code/pull/5555) [`25b3431`](https://github.com/MoonshotAI/kimi-code/commit/25b343109e15acaadcbc3df2457f6071ad2a3264) Thanks [@sailist](https://github.com/sailist)! - Allow project MCP config files to disable a same-named user server with `{ "enabled": false }` without repeating its connection settings, avoid starting lower-priority MCP servers that are shadowed by a higher-priority source, and share MCP connections across sessions in the same project until the last session releases them.

- [#5433](https://github.com/MoonshotAI/kimi-code/pull/5433) [`357a311`](https://github.com/MoonshotAI/kimi-code/commit/357a3118c5cebea4991fa4c6beb4d6db251499e5) Thanks [@sailist](https://github.com/sailist)! - Load MCP tools on demand by default and cap the startup wait for MCP discovery at 2 seconds (`[mcp] startup_wait_ms`), letting slow-starting servers finish connecting in the background without blocking new sessions. Set `deferred: false` or `[mcp] default_deferred = false` to restore top-level inline tools, and reconnect failed initial stdio servers manually from `/mcp`.

- [#5524](https://github.com/MoonshotAI/kimi-code/pull/5524) [`cf953f4`](https://github.com/MoonshotAI/kimi-code/commit/cf953f403db947aa30403f6c8c397af06e093a4e) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a mobile bottom sheet for model selection, keep recent models and actions fixed while the model list scrolls, keep the desktop menu steady when switching providers, and restyle menu scrollbars.

- [#5483](https://github.com/MoonshotAI/kimi-code/pull/5483) [`08cf9ce`](https://github.com/MoonshotAI/kimi-code/commit/08cf9ced5b727dc3fa726480aad903f73592fa21) Thanks [@liruifengv](https://github.com/liruifengv)! - Finish switching the model on the original session after compact-and-switch completes while viewing another session.

- [#5573](https://github.com/MoonshotAI/kimi-code/pull/5573) [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339) Thanks [@RealKai42](https://github.com/RealKai42)! - Relative `extra_skill_dirs` entries now apply to every folder of a multi-folder project, not only the primary folder.

- [#5745](https://github.com/MoonshotAI/kimi-code/pull/5745) [`e3184e1`](https://github.com/MoonshotAI/kimi-code/commit/e3184e1590746e0f4ef853f6ad25947783625e69) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix sessions with background tasks failing to load their history while open in another client.

- [#5457](https://github.com/MoonshotAI/kimi-code/pull/5457) [`7331cdc`](https://github.com/MoonshotAI/kimi-code/commit/7331cdc6aa96da6ca4e57f1bec18fcbed9dbfd17) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Select only the active content when pressing Cmd+A or Ctrl+A in right-panel file previews, diffs, and side chats, and exclude message timestamps when selecting chat messages.

- [#5659](https://github.com/MoonshotAI/kimi-code/pull/5659) [`d0a3bbe`](https://github.com/MoonshotAI/kimi-code/commit/d0a3bbe172a048a38228a6f15fb0434481f17cb6) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopening or reloading a session no longer breaks the prompt cache after a batch of tool calls in which a permission rule denied one call.

- [#5495](https://github.com/MoonshotAI/kimi-code/pull/5495) [`b30c31d`](https://github.com/MoonshotAI/kimi-code/commit/b30c31d5efa5f63975eb54bd64f8ed0c86a36905) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add browser extension connection guidance and macOS permission setup guidance in plugin settings.

- [#5426](https://github.com/MoonshotAI/kimi-code/pull/5426) [`32b0ddc`](https://github.com/MoonshotAI/kimi-code/commit/32b0ddcab27ca98506baf87bcb8451e6ba44c25e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Hide the enable switch and more-actions menu in plugin settings while an install or update is in progress.

- [#5778](https://github.com/MoonshotAI/kimi-code/pull/5778) [`d9284c0`](https://github.com/MoonshotAI/kimi-code/commit/d9284c04e219b06c94dd627815940672811c23c7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Wait for plugin subagent profile reloads before plugin operations return.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - A model name you change in provider settings is now kept when the provider's model list is refreshed.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - When you add a provider, its name can contain any characters, and the settings page shows the ID used in config.toml, which you can change before saving.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Renaming a model provider in settings now changes only its display name, so the sessions that use its models keep working and no main process error appears; its key in config.toml and its model aliases stay the same. Saving a provider in settings no longer clears a model's protocol or output limit set in config.toml.

- [#5497](https://github.com/MoonshotAI/kimi-code/pull/5497) [`9c1c145`](https://github.com/MoonshotAI/kimi-code/commit/9c1c1451b25ce74e0762e9070c5682a889ea2d03) Thanks [@liruifengv](https://github.com/liruifengv)! - Redesign the model menu with recent models, provider and thinking submenus, bottom search, and hover capability cards, replacing the full model picker and starred models.

- [#5387](https://github.com/MoonshotAI/kimi-code/pull/5387) [`1f5ed30`](https://github.com/MoonshotAI/kimi-code/commit/1f5ed305582cac356ccc514235c730f64c292aaf) Thanks [@liruifengv](https://github.com/liruifengv)! - Fall back to bundled Bash on Windows desktop when Git Bash is unavailable or the temporary directory is redirected, while keeping Git from the Windows PATH or a standard installation available.

- [#5769](https://github.com/MoonshotAI/kimi-code/pull/5769) [`6214c0a`](https://github.com/MoonshotAI/kimi-code/commit/6214c0afa366225f4b0bf27a60688c7b977b7963) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fall back to local media when an uploaded image or video reference no longer exists on the server.

- [#5532](https://github.com/MoonshotAI/kimi-code/pull/5532) [`0235ca0`](https://github.com/MoonshotAI/kimi-code/commit/0235ca0c06d0f80ea8324c3cb557c4fe99ce1403) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix quitting, or changing a remote environment, taking about five extra seconds after a git, gh or ripgrep command failed to start on that host, for example when gh is not installed there.

- [#5613](https://github.com/MoonshotAI/kimi-code/pull/5613) [`4452ad9`](https://github.com/MoonshotAI/kimi-code/commit/4452ad9632d9535a36de34a1f90631179d0f2083) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix Remote Control leaving a stale lock behind after Desktop updates and restarts.

- [#5644](https://github.com/MoonshotAI/kimi-code/pull/5644) [`cc10b4b`](https://github.com/MoonshotAI/kimi-code/commit/cc10b4bb707c1d9e059f85eb21f3f206d2fa5125) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Remove the default model, default permission and default plan mode settings; new sessions use the model and permission last picked in the composer, and `default_plan_mode` in config.toml still applies.

- [#5803](https://github.com/MoonshotAI/kimi-code/pull/5803) [`7e7dbfd`](https://github.com/MoonshotAI/kimi-code/commit/7e7dbfd69164b509fb2c990a06304b91e99c55cd) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Remove the faint inner edge shadow overlay from scrollable code blocks.

- [#5204](https://github.com/MoonshotAI/kimi-code/pull/5204) [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d) Thanks [@Grapedge](https://github.com/Grapedge)! - CLI sessions from the same git repository, including worktrees, now appear under one project and open in their own directory. Projects created by the CLI can no longer change their primary directory.

- [#5591](https://github.com/MoonshotAI/kimi-code/pull/5591) [`63ed5a8`](https://github.com/MoonshotAI/kimi-code/commit/63ed5a898fce429f14a74a36b372c0142c4039f7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix responses being truncated when many deferred tools are available.

- [#5573](https://github.com/MoonshotAI/kimi-code/pull/5573) [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339) Thanks [@RealKai42](https://github.com/RealKai42)! - Resumed chats now tell the model about skills, project folders, AGENTS.md files and subagents that changed while the chat was closed.

- [#5649](https://github.com/MoonshotAI/kimi-code/pull/5649) [`da8bdbb`](https://github.com/MoonshotAI/kimi-code/commit/da8bdbb8a5ed87ec011ecac1e36803477a92a2da) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the experimental Auto Review review status and denial banners from tool cards and approval prompts.

- [#5738](https://github.com/MoonshotAI/kimi-code/pull/5738) [`da0c4b9`](https://github.com/MoonshotAI/kimi-code/commit/da0c4b913d386336ff554422f8dbb8319276f89f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix screenshots failing with some display scaling and text size settings.

- [#5413](https://github.com/MoonshotAI/kimi-code/pull/5413) [`fdd8d24`](https://github.com/MoonshotAI/kimi-code/commit/fdd8d245aca7ec04ee65b53419e415804c6ba648) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep deleted sessions out of the session list after refreshing.

- [#5774](https://github.com/MoonshotAI/kimi-code/pull/5774) [`b3747d0`](https://github.com/MoonshotAI/kimi-code/commit/b3747d026d16f0708f2dd2008d864272b4c4f4bd) Thanks [@wbxl2000](https://github.com/wbxl2000)! - With Settings > Lab > Session mentions on, click a referenced session to open it, or paste a session link to reference it.

- [#5777](https://github.com/MoonshotAI/kimi-code/pull/5777) [`1d88b24`](https://github.com/MoonshotAI/kimi-code/commit/1d88b24871a4093700662bcf22d46e2d150ec57d) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix layout jumps, sliding header buttons, and reloading diffs when switching sessions with the right panel open.

- [#5620](https://github.com/MoonshotAI/kimi-code/pull/5620) [`2c5ce9a`](https://github.com/MoonshotAI/kimi-code/commit/2c5ce9af4534e34101a5fc0b269f8e7375bce253) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix missed skill updates while workspace catalogs are being refreshed on macOS.

- [#5478](https://github.com/MoonshotAI/kimi-code/pull/5478) [`e74f142`](https://github.com/MoonshotAI/kimi-code/commit/e74f14284ea59978506fa0bc7f704bc23c79c618) Thanks [@RealKai42](https://github.com/RealKai42)! - Show a failed context compaction and its reason in the conversation in the desktop app and web UI, instead of only noting that it did not finish.

- [#5737](https://github.com/MoonshotAI/kimi-code/pull/5737) [`764e394`](https://github.com/MoonshotAI/kimi-code/commit/764e394b3e539f0ef60caeb69234441f5fa733c5) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show a localized project label for project skills in the slash and @ mention menus, with the folder name added when multiple projects are open.

- [#5618](https://github.com/MoonshotAI/kimi-code/pull/5618) [`26c2240`](https://github.com/MoonshotAI/kimi-code/commit/26c22409910da4366029937ae24255d3ddbcd48c) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix blank sidebar titles for sessions started by invoking a skill, and generate session titles after the first turn for skill-started sessions.

- [#5396](https://github.com/MoonshotAI/kimi-code/pull/5396) [`9101127`](https://github.com/MoonshotAI/kimi-code/commit/9101127e7d813528bff127495d85b4c48b3e49a8) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Hide the redundant `skill:` prefix from skill names in the slash command menu.

- [#5720](https://github.com/MoonshotAI/kimi-code/pull/5720) [`02aedb3`](https://github.com/MoonshotAI/kimi-code/commit/02aedb3d4ebf42ec5aa46e71ea3fe744b903fe86) Thanks [@7Sageer](https://github.com/7Sageer)! - Automatically reconnect SSH hosts after hostname lookup failures, system wake, or screen unlock.

- [#5358](https://github.com/MoonshotAI/kimi-code/pull/5358) [`1acd13b`](https://github.com/MoonshotAI/kimi-code/commit/1acd13b6206e23ffcaa3e3ec1f3f912dd2ae9e5a) Thanks [@7Sageer](https://github.com/7Sageer)! - Mention the optional port suffix in the SSH address hint when adding a host.

- [#5638](https://github.com/MoonshotAI/kimi-code/pull/5638) [`1f2f714`](https://github.com/MoonshotAI/kimi-code/commit/1f2f71446afd323119650e99b5466aaa29bc0ebb) Thanks [@sailist](https://github.com/sailist)! - Keep the request tool list unchanged when MCP servers connect after startup or add tools mid-session, preserving prompt cache prefixes. On models without dynamic tool loading, these tools are only announced in a reminder; increase `[mcp] startup_wait_ms` or start a new session to call them directly.

- [#5870](https://github.com/MoonshotAI/kimi-code/pull/5870) [`7b9763a`](https://github.com/MoonshotAI/kimi-code/commit/7b9763ad7b08188341af00e651e068ed706694f4) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Start live thinking timers from when the thinking content appears on screen.

- [#5340](https://github.com/MoonshotAI/kimi-code/pull/5340) [`b30a7f4`](https://github.com/MoonshotAI/kimi-code/commit/b30a7f48f522993ea3caae0419c5fe2426153cca) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Route Desktop web tasks between the built-in browser, Kimi Web Extension (formerly known as Kimi WebBridge), and Computer Use by task needs and availability, instead of using Kimi Web Extension only when explicitly requested.

- [#5222](https://github.com/MoonshotAI/kimi-code/pull/5222) [`743fe5c`](https://github.com/MoonshotAI/kimi-code/commit/743fe5ceb2c431ed4c8674b3ac7a50baf83c3d6d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Truncate long URLs in FetchURL tool rows.

- [#5749](https://github.com/MoonshotAI/kimi-code/pull/5749) [`dae55c9`](https://github.com/MoonshotAI/kimi-code/commit/dae55c916d9ea10fea5853b1aa2522b2a8a141a3) Thanks [@sailist](https://github.com/sailist)! - Stop spurious tool update reminders when MCP tools only change loading mode, and deliver updated tool descriptions without disabling the tool.

- [#5640](https://github.com/MoonshotAI/kimi-code/pull/5640) [`2799623`](https://github.com/MoonshotAI/kimi-code/commit/27996233a18748d5644dc5d3fada4b0e98648be1) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopening or reloading a session no longer breaks the prompt cache when the session wrote or edited files earlier.

- [#5730](https://github.com/MoonshotAI/kimi-code/pull/5730) [`d4f14dd`](https://github.com/MoonshotAI/kimi-code/commit/d4f14dda086bdede47bd656386500981e2ba85a5) Thanks [@7Sageer](https://github.com/7Sageer)! - After context compaction, the agent sees the current list of loadable MCP tools right away instead of being told that already disconnected tools are available.

- [#5479](https://github.com/MoonshotAI/kimi-code/pull/5479) [`59dda4a`](https://github.com/MoonshotAI/kimi-code/commit/59dda4ada5a5f0b621d156e580fa9b9032b611bf) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Tower tool calls timing out while waiting for Tower's state or inbox lock when several agents write at the same time. Tower is experimental; enable it with `[experimental] tower = true` in `config.toml` or `KIMI_CODE_EXPERIMENTAL_TOWER=1`.

- [#5481](https://github.com/MoonshotAI/kimi-code/pull/5481) [`b31ad09`](https://github.com/MoonshotAI/kimi-code/commit/b31ad09c4fead200f583f520bdb2a2fe73fb7de0) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Fix Tower mode mutual exclusion with Plan, Swarm, and Goal modes, and remove the NotifyUser tool from Tower worker profiles.

- [#5416](https://github.com/MoonshotAI/kimi-code/pull/5416) [`932e6fe`](https://github.com/MoonshotAI/kimi-code/commit/932e6fe4ffa954d0d9d27b1d10c37a39a836e153) Thanks [@7Sageer](https://github.com/7Sageer)! - Truncate oversized `!` shell command output before adding it to the conversation context.

- [#5626](https://github.com/MoonshotAI/kimi-code/pull/5626) [`18fdf03`](https://github.com/MoonshotAI/kimi-code/commit/18fdf030913e8945702521bead84e69a91433192) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix duplicated or misassigned follow-up messages when reopening or forking older conversations.

- [#5544](https://github.com/MoonshotAI/kimi-code/pull/5544) [`71b385b`](https://github.com/MoonshotAI/kimi-code/commit/71b385b4473233b0d636b10e6cf50d21497f6821) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix undoing a message right after its reply sometimes failing with "Wire journal changed while the undo switch triple was appended".

- [#5406](https://github.com/MoonshotAI/kimi-code/pull/5406) [`23d230f`](https://github.com/MoonshotAI/kimi-code/commit/23d230fe155c48f1dc96dd9440db21c1038549f4) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Unify inline file, mention, attachment, and quote pills and text links with shared colors, consistent icons, compact spacing, and underline hover feedback.

- [#5387](https://github.com/MoonshotAI/kimi-code/pull/5387) [`1f5ed30`](https://github.com/MoonshotAI/kimi-code/commit/1f5ed305582cac356ccc514235c730f64c292aaf) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix Windows Bash home directories containing non-ASCII characters and temporary directories in concurrent desktop sessions.

- [#5608](https://github.com/MoonshotAI/kimi-code/pull/5608) [`92beb60`](https://github.com/MoonshotAI/kimi-code/commit/92beb6061e51754e23adf8b18fb676d777bea791) Thanks [@RealKai42](https://github.com/RealKai42)! - Show and copy Windows project folder paths with backslashes. Copied paths of projects inside a git repository no longer use forward slashes.

- [#5608](https://github.com/MoonshotAI/kimi-code/pull/5608) [`92beb60`](https://github.com/MoonshotAI/kimi-code/commit/92beb6061e51754e23adf8b18fb676d777bea791) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the project editor on Windows listing a folder twice and refusing to save when the same folder was added with different slashes or letter case.

- [#5754](https://github.com/MoonshotAI/kimi-code/pull/5754) [`e88cccc`](https://github.com/MoonshotAI/kimi-code/commit/e88ccccfd8db7eed5c096b0fb2627e26c6195f99) Thanks [@sailist](https://github.com/sailist)! - Reopening long sessions with background task history uses less memory and no longer runs out of heap from repeatedly loading the full session log.

## 1.5.1

### Patch Changes

- [`2ad500f`](https://github.com/MoonshotAI/kimi-code/commit/2ad500f948cf56b9fc2759e64c3f7145653e7f83) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Canceling Gemini and Vertex AI requests now closes the connection immediately.

- [`2ad500f`](https://github.com/MoonshotAI/kimi-code/commit/2ad500f948cf56b9fc2759e64c3f7145653e7f83) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Preserve token usage when canceling a Gemini or Vertex AI request.

- [#5516](https://github.com/MoonshotAI/kimi-code/pull/5516) [`0a9c794`](https://github.com/MoonshotAI/kimi-code/commit/0a9c794c0dadf383b9f19955280be8d6c7e26421) Thanks [@sailist](https://github.com/sailist)! - Fix unloaded_tool session errors when tools change or a session resumes.

## 1.5.0

### Minor Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a prompt prediction switch under Settings > Lab. Turn it on to see a predicted next prompt as the composer placeholder after a turn completes.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the experimental `fork` parameter that let `Agent` and `AgentSwarm` start subagents with the caller's conversation history.

### Patch Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix approval and question prompts occasionally not appearing while the session waits for an answer.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically approve statically verified read-only Bash commands in Always Ask mode. Add an `ask` permission rule to keep confirming them.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve prompt prediction interactions.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Localize session occupied and session updated error messages.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Allow collapsing and expanding the sidebar Projects or Sessions section by clicking its header title or chevron.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a Commands heading, skill icons, and keyboard hints to the / and @ menus, list / commands without the leading slash, label skills that come from plugins, show a searching state in place of outdated file results, and centre the key caps in the composer placeholder.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Open the / menu when a message starts with 、, and the @ menu when @ directly follows Chinese, Japanese, or Korean text.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the / and @ menus closed after Esc until the / or @ is typed again, and close them when clicking outside.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Show how to use @ and / in the message box placeholder.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Tab in the / command menu now fills in the command name instead of running it. Press Enter to run it.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Allow queuing context compaction from the context panel while a turn is running without showing a separate queued toast, show elapsed time beside the compaction status indicator, and render a token-delta summary card when compaction finishes.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add Context usage, an experimental view of context usage and composition in the composer ring and session info sidebar, with a details panel listing each item the model receives. Turn it on in Settings → Lab.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a Feedback item to the Help menu and align reply feedback buttons and tooltips with the copy and fork buttons.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the built-in terminal failing on Windows for SSH remote projects by resolving `ssh.exe` to an absolute path before spawning `node-pty`.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Edit the connected server’s global AGENTS.md in Settings → Agent & Sessions → Custom instructions.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Show a localized error message when plugin authorization fails.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix MCP servers being started when archiving, deleting or forking a session that is not open.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Send saved image and video filenames to the model provider, with their absolute paths in local execution environments.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an experimental Sessions entry to the @ menu for referencing other sessions in a message. Turn it on in Settings > Lab > Session mentions, then type @, open Sessions, and search by title, last message, or session ID.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the jump-to-latest button in the conversation stopping partway instead of reaching the bottom on mobile, especially in Safari.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Stop hover tooltips from opening and staying on screen after taps on touch devices.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix menus that could reopen on their own right after being closed with Escape or a click outside.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix conversation content shaking when switching from a session with the right panel open to one without it.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a display option in the sidebar Pinned section to toggle standalone pinned sessions between compact single-line rows and showing the project name underneath. Open it from the Pinned header options button or by right-clicking the Pinned header or empty space.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix approved plans being marked as failed tool calls in the conversation.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically reclaim session locks recorded under a different hostname. Shared state directories no longer protect live holders across machines or containers.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Continue a failed turn in place without adding a synthetic "Continue" user message. Click Continue on the error card after a failed turn.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the conversation content jumping sideways when the right panel opens or closes while the session info sidebar is shown.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix conversations with image or video attachments sometimes failing to render and showing "Something went wrong".

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep the selected sidebar view when opening a session from search results.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a stop button and double-Escape interrupt to side chats, prompt before closing non-empty or active side-chat tabs, and terminate the background side-chat agent on close.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Show the current `[secondary_model]` model choices to the agent as soon as they change mid-session, without changing subagent tool definitions, and reject `model` when resuming an existing subagent instead of ignoring it.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Place the Kimi Subscription first in the model picker provider tabs.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the reading position jumping when file change cards, code blocks, and images finish loading in a conversation.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the selection quote menu disappearing after triple-clicking to select a paragraph.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Continue running sessions after restarting to install an update. The restart confirmation lists the sessions in progress and continues them after the restart unless you uncheck the option.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Suppress completion notifications in the web and desktop apps between consecutive queued turns, while still notifying when background tasks remain running.

## 1.4.3

### Patch Changes

- [#5246](https://github.com/MoonshotAI/kimi-code/pull/5246) [`f81c924`](https://github.com/MoonshotAI/kimi-code/commit/f81c924b1d70f963b0dc094bcb6859e446c37a49) Thanks [@liruifengv](https://github.com/liruifengv)! - Show an authorization button in chat when an MCP connection needs browser sign-in.

- [#5300](https://github.com/MoonshotAI/kimi-code/pull/5300) [`fce3af9`](https://github.com/MoonshotAI/kimi-code/commit/fce3af9e694a5a572699546ebe8e28ccf004ed88) Thanks [@Grapedge](https://github.com/Grapedge)! - Rate individual replies or send feedback from the account menu or with `/feedback`.

- [#5212](https://github.com/MoonshotAI/kimi-code/pull/5212) [`2348f53`](https://github.com/MoonshotAI/kimi-code/commit/2348f531923616e250639bf66dcbf67c169ee4ab) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix sessions that could not open after their model became unavailable.

- [#5197](https://github.com/MoonshotAI/kimi-code/pull/5197) [`0438be4`](https://github.com/MoonshotAI/kimi-code/commit/0438be4cc0f1b9509f18747472041b2210162e98) Thanks [@liruifengv](https://github.com/liruifengv)! - Detect plugin MCP OAuth requirements automatically and show the correct authorization state in plugin details.

## 1.4.2

### Patch Changes

- [#5191](https://github.com/MoonshotAI/kimi-code/pull/5191) [`7baee3c`](https://github.com/MoonshotAI/kimi-code/commit/7baee3cd9d74ac07efdf4a8587c19c1574fffbd2) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix the draft thinking effort inherited from the global thinking setting reverting to the model default after sending.

## 1.4.1

### Patch Changes

- [#5161](https://github.com/MoonshotAI/kimi-code/pull/5161) [`55c7c7b`](https://github.com/MoonshotAI/kimi-code/commit/55c7c7befda7d907ad1cee3650d407415f78652e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Preserve the first prompt through project creation and sign-in prompts.

- [#5170](https://github.com/MoonshotAI/kimi-code/pull/5170) [`c2bec3f`](https://github.com/MoonshotAI/kimi-code/commit/c2bec3fb8e42aca9a7f7b3b80eff9dc1230d332c) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix draft thinking effort selections reverting to the model default after sending.

- [#5165](https://github.com/MoonshotAI/kimi-code/pull/5165) [`170c729`](https://github.com/MoonshotAI/kimi-code/commit/170c729e5e83472eea276458cf7a6c65489b57a3) Thanks [@sailist](https://github.com/sailist)! - Fix turn-specific fork failures after restoring sessions with in-turn steering.

- [#5174](https://github.com/MoonshotAI/kimi-code/pull/5174) [`3ad2547`](https://github.com/MoonshotAI/kimi-code/commit/3ad25477c23663822c3f0f0ecabe0db514ebcd1e) Thanks [@7Sageer](https://github.com/7Sageer)! - Merge "Select this folder" into the primary button in the folder picker.

## 1.4.0

### Minor Changes

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Connect external agents such as Claude Code, Codex, and Cursor to this desktop app to hand off sessions, review history, and collaborate across turns.

### Patch Changes

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Show background task notifications as collapsible rows styled like tool calls, with correct task duration and status.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Expose `KIMI_CODE_SESSION_ID` and `KIMI_CODE_WORKSPACE_ID` to shell tool subprocesses.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix annotations not working on local HTML files in the built-in browser.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the built-in browser being flagged as insecure when signing in on some websites.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Browser tabs (including the remote control page) now show a dynamic favicon, and the tab title displays the project and current session, configurable in Settings > Appearance.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Select regions, rows, or columns in Markdown tables and copy them via right-click or keyboard shortcuts.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Move the browser tab title preview below the setting and show a single tab.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Shrink the screenshot magnifier and color picker so they cover less of the screen.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Add Qwen Coding Plan (global and China sites) as selectable providers.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix image load failures potentially triggering auth rate limits.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the model and permission popups overflowing the screen on narrow and mobile layouts.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix duplicate unread/read state on earlier steered messages when steering multiple times in a row.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix known issues in session resume, background notifications, model responses, and Windows WebBridge updates.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix repeated cryptic "action failed" toasts when opening the model picker with an expired provider credential.

- [#5098](https://github.com/MoonshotAI/kimi-code/pull/5098) [`63b94bc`](https://github.com/MoonshotAI/kimi-code/commit/63b94bc4c0169bf362dac2071990596933f6c959) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix table action buttons being clipped when the side chat is open.

- [#5102](https://github.com/MoonshotAI/kimi-code/pull/5102) [`0b73b62`](https://github.com/MoonshotAI/kimi-code/commit/0b73b629dea1a8918813d2e3eb46bb597a5dad32) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep local projects visible when an SSH host stops responding and fix loading older project sessions in the sidebar.

- [#5090](https://github.com/MoonshotAI/kimi-code/pull/5090) [`08997af`](https://github.com/MoonshotAI/kimi-code/commit/08997afe2b49b67f790cecb7c2c6a8fab86c40af) Thanks [@liruifengv](https://github.com/liruifengv)! - Show the update button when the browser extension reports an update while in the partial state.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the bottom edge of CJK subscripts being clipped in block math.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Highlight the "send while running" setting when jumping to it from the composer hint bar.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Add mark as unread/read to the session context menu.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the hover tooltip collapsing into a small dot when renaming a pinned session.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Support pinning projects in the sidebar's pinned section, with single-row display and drag-to-reorder alongside pinned sessions.

- [#5037](https://github.com/MoonshotAI/kimi-code/pull/5037) [`3a05a7e`](https://github.com/MoonshotAI/kimi-code/commit/3a05a7ec93f30b7771c101661d21ce1f5b2f2435) Thanks [@sailist](https://github.com/sailist)! - Fix remote control connections ignoring the system HTTP/HTTPS proxy environment variables.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Restore the directory row and action buttons in the new project dialog; the full path now shows on hover.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Messages sent while the agent is running now steer the current turn immediately by default, with a first-time hint; switch back to queueing in Settings.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the macOS IME candidate window being hidden behind the screenshot overlay.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Connect to SSH hosts and create projects on them. Each host uses its own Kimi account, and remote sessions keep running while this machine is asleep or offline.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Show the current session ID in the session status dialog.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Use square stop icons for background tasks and keep completed, failed, and stopped states in the task bar.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix stopping a session waking up sessions that were already closed.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Unify button styles and interactions across the app.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Unify the style of undo, archive, delete, and export toasts and show them centered at the top.

- [#5079](https://github.com/MoonshotAI/kimi-code/pull/5079) [`5db75e0`](https://github.com/MoonshotAI/kimi-code/commit/5db75e0c20dd74fa92225f26c95116fcc4594cb1) Thanks [@liruifengv](https://github.com/liruifengv)! - Support creating a new folder directly while picking a directory when adding a project.

## 1.3.7

### 新功能

- 支持为自定义模型服务商配置搜索和反馈地址。

### 修复

- 修复后台通知导致 Tower 任务意外停止的问题。
- 修复每轮回复完成后外部 Stop 钩子未执行的问题。
- 修复恢复或创建会话分支时后台任务通知意外触发新回复的问题。
- 修复 Windows 上 WebBridge 守护进程运行时无法更新的问题。
- 修复了若干已知的问题。

## 1.3.6

### 修复

- 修复会话加载失败后界面可能卡死的问题。
- 修复重新打开包含大量工具调用的长会话时加载卡顿数秒的问题。
- 修复工具结果含备注、错误或时间头时长会话无法压缩的问题。
- 修复失败或未完成的 Kimi 媒体上传被缓存复用的问题。
- 修复加载会话历史消息时画面上下跳动的问题。
- 修复关闭内置浏览器控制后无法使用其他工具的问题。
- 修复对话中代码块点击开启自动换行后不生效的问题。

## 1.3.5

### 修复

- 修复重新打开长会话时加载卡顿数秒的问题。

## 1.3.4

### 新功能

- 支持自定义界面、对话、代码和终端字体，并提供内置字体。
- 输入框粘贴长文本自动折叠，可点击查看和编辑。
- @ 提及文件支持搜索 .gitignore 忽略的文件。
- 终端标签支持拖拽排序，可在底部与右侧面板间移动。
- 截图新增放大镜与取色功能。
- 内置浏览器支持打开本地文件，标签页默认静音。
- 支持更换项目主目录。
- 自定义模型支持导入 Google GenAI 服务商。

### 修复

- 修复断线重连、网络波动及模型重试时的对话更新异常。
- 修复会话恢复、撤回消息与运行中插话时的状态同步问题。
- 修复停止对话及应用升级后的工具调用异常。
- 修复特殊路径文件预览失败、误触鼠标返回键卡住等界面问题。
- 修复其他已知问题，并优化多处使用体验。

## 1.3.3

### 优化

- 优化 steer 插话逻辑。

### 修复

- 修复闲置会话再次发送消息时只显示“请求中”的问题。
- 修复 Windows 上 npx 等脚本命令配置的 MCP 服务器启动失败。

## 1.3.2

### 修复

- 修复运行中发送插话时消息被错误排队的问题。
- 修复 MCP 工具定义变化时出现重复工具声明错误的问题。

## 1.3.1

### 修复

- 修复更新后启动时正常界面被错误页面覆盖的问题。
- 修复空系统消息导致会话反复请求失败的问题。
- 修复回答过程中工具调用汇总反复展开和收起的问题。
- 修复图片和视频工具结果在实时及历史消息中无法预览的问题。
- 修复新会话首轮对话后不自动生成标题的问题。
- 修复包含空格的本地图片路径无法显示的问题。
- 修复窄屏下信息面板自动悬浮并遮挡聊天消息的问题。
- 修复已删除工作区的会话仍出现在会话列表中的问题。
- 修复出现旧的空工作区的问题。

## 1.3.0

### 新功能

- 支持创建项目，可以在项目中添加多个工作目录。
- 新增右侧会话信息面板，集中查看会话详情。
- 新增诊断信息导出，可打包日志与崩溃报告。
- 支持从任意历史轮次分叉会话，支持运行中分叉。
- 可允许正在运行的子智能体控制内置浏览器。
- Desktop 支持用系统默认应用打开 Markdown 文档。
- 文件树支持展开软链接目录。

### 优化

- 优化插件市场 UI 和交互。
- 界面、代码和终端改用系统字体。
- 对话目录移至左侧，优化 UI 和交互。
- 电脑操作与工具选择调用显示易读标题、参数和结果摘要。
- 后台提问默认折叠，回答后直接展示问题与答案。
- 后台任务面板聚焦运行中任务，详情输出实时累积。
- 子智能体模型设置新增“跟随默认模型”选项。
- 排队消息改为按会话当前权限模式执行。
- 启动时显示加载页面，可直接导出诊断信息或重启应用。
- 右侧面板打开时会话信息默认收起，仍可手动展开。

### 修复

- 修复启动失败、内部错误弹窗卡死及界面异常退出后黑屏的问题。
- 修复 Windows 版在后台阻止电脑自动息屏的问题。
- 修复部分 Windows 电脑无法使用截屏功能的问题。
- 修复 Windows 多处文件路径显示与模型识别异常的问题。
- 修复 Windows 附件重复打开入口及终端退出偶发崩溃的问题。
- 修复审批反馈、已输入内容及多步问答进度偶尔被重置的问题。
- 修复长会话历史翻页停止、位置跳变、重复加载及加载超时的问题。
- 修复长会话与流式输出时的界面冻结和持续卡顿的问题。
- 修复后台续跑及切换会话后回答折叠或停止实时更新的问题。
- 修复侧聊首答串入主会话及历史消息丢失、乱序的问题。
- 修复右侧面板空白、卡顿、刷新异常及最新消息按钮偏移的问题。
- 修复粘贴大段文本后卡顿及图片链接被误当本地文件的问题。
- 修复带行号文件引用无法打开及斜杠菜单误切换选中项的问题。
- 修复标题栏复制及打开外部链接、保存截图时的异常。
- 修复设置子智能体模型后，仍可能回退使用主模型的问题。
- 修复自定义模型注册表导入、刷新及 MCP 工具列表异常的问题。
- 修复睡眠唤醒或网络变化时后台更新可能弹出错误框的问题。
- 修复部分图片、行内公式及设备模拟导致的显示异常或崩溃。
- 修复多目录项目中根目录切换、文件预览及重复目录提示异常的问题。
- 修复设置中按 Esc 无法关闭及流式输出时界面控件异常的问题。
- 修复窄窗口布局及远程控制冲突弹窗按钮被裁切的问题。
- 修复撤销消息后待办列表没有同步回退的问题。

### 其他

- 最低支持的 macOS 版本提高到 13，macOS 12 不再收到更新。

## 1.2.1

### 优化

- 减少读取长中文文件时的上下文占用。
- 优化内置提示词。

## 1.2.0

### 新功能

- 新增防止休眠功能，可在设置 → 通用中开启。
- 支持直接删除归档会话，入口在设置 → 已归档的会话。
- 支持粘贴图片时自动提及，可在设置 → 智能体与会话 → 输入框中开启。

### 优化

- steer 消息增加未读、已读和插入进度提示。
- 优化上翻或加载历史消息时阅读位置跳动的体验。
- 新建会话时可打开文件树并预览工作区文件。

### 修复

- 修复空白会话时 Swarm 模式不生效的问题。
- 修复长对话自动压缩时历史缓存失效的问题。
- 修复内置浏览器崩溃、点击失败和缩放显示异常等问题。

## 1.1.4

### 优化

- 优化模型切换提示。
- 开启 Swarm 模式时不再弹出确认框，直接开启并提示高消耗。

### 修复

- 修复未开启 Swarm 模式时，Agent 发起 Swarm 会显示失败卡片。

## 1.1.3

### 优化

- Agent 默认自己完成任务，需要委派时请明确要求或开启 swarm 模式。
- Agent 不再自行发起 swarm，只有开启 swarm 模式后才会运行。

## 1.1.2

### 新功能

- 会话被占用且重试后仍被占用时，可以选择接管会话。

### 优化

- 会话被占用时，显示正在使用该会话的客户端名称。

### 修复

- 修复 Windows 缺少 Git Bash 时工作区信任检查失败的问题。

## 1.1.1

### 新功能

- 新增工作区信任确认：打开未信任的文件夹时会提示是否信任，拒绝后无法发送消息。
- 切换模型时弹出确认，可选择新建会话、压缩后继续或直接继续。
- 支持在 agent 运行期间排队 /compact 命令，轮到它时自动执行。
- 新增会话重新加载，立即应用外部的 AGENTS.md、技能和配置变更。
- 同一会话在多个客户端打开时，会弹出占用确认框并可一键重试。

### 优化

- 文件树面板可放在左侧或右侧，并更换了开关按钮图标。

### 修复

- 修复长对话流式输出时界面卡顿、电脑发热的问题。
- 修复发送失败时文字、附件和排队中的消息可能丢失的问题。
- 修复 Windows 上 kimi app 无法打开工作区或唤醒桌面端、新会话卡在加载的问题。

## 1.1.0

### 新功能

- 新增 Linux 版本，提供 AppImage、deb、RPM 安装包。
- 新增远程控制（设置 → 远程控制 开启）：通过链接或二维码从其他设备控制本机智能体。
- 右侧栏新增文件树面板，可浏览工作区文件并点击预览。
- 新增「进展更新」：在对话中查看 agent 的实时工作进展（默认关闭，可在 设置 → 实验室 开启）。
- 新增 `kimi app` 命令：在终端中运行即可唤起桌面端，在当前或指定目录开始新会话。

### 优化

- 内置浏览器多项改进：新增下载进度，智能体可接管网页弹窗，可暂停其控制。
- 智能体等待后台任务时，排队和新发送的消息会立即送达。

### 修复

- 修复部分 Mac 上聊天内容包含 emoji 时界面崩溃的问题。
- 修复大文件无法查看逐行差异及差异计算卡顿的问题。
- 修复侧边聊天向上滚动查看历史会被拉回底部的问题。
- 修复多处界面问题：小屏对话目录不显示、@ 菜单文件名竖排、毛玻璃背景不透明。

## 1.0.4

### Patch Changes

- [#797](https://github.com/MoonshotAI/kimi-code-app/pull/797) [`3051a07`](https://github.com/MoonshotAI/kimi-code-app/commit/3051a07fb44860cfc531668c105e433987dc5346) - 修复信任工作区后，仓库自带的 Git 配置（如 hooks）不生效、符号链接目录和项目级 local.toml 无法使用的问题。

- [#797](https://github.com/MoonshotAI/kimi-code-app/pull/797) [`3051a07`](https://github.com/MoonshotAI/kimi-code-app/commit/3051a07fb44860cfc531668c105e433987dc5346) - 恢复默认监听工作区文件变化，在应用外修改配置或 AGENTS.md 后自动生效。

## 1.0.3

### Patch Changes

- [#770](https://github.com/MoonshotAI/kimi-code-app/pull/770) [`732e650`](https://github.com/MoonshotAI/kimi-code-app/commit/732e6503864ac7cd2199f825f66f59051f03e32e) - 设置中新增自动生成会话标题开关，关闭后不再用 AI 命名新会话。

- [#776](https://github.com/MoonshotAI/kimi-code-app/pull/776) [`3f60b29`](https://github.com/MoonshotAI/kimi-code-app/commit/3f60b29e62f8de377311c621d909903bac56d72a) - 修复 Fork 会话继续聊天后标题被自动重新生成覆盖的问题。

- [#781](https://github.com/MoonshotAI/kimi-code-app/pull/781) [`95ea051`](https://github.com/MoonshotAI/kimi-code-app/commit/95ea0512dc489f520d1f52c51960fc284e3e6d91) - 修复展开命令行工具调用时看不到完整命令、且命令输出被误标为 Bash 的问题。

- [#736](https://github.com/MoonshotAI/kimi-code-app/pull/736) [`73e50c4`](https://github.com/MoonshotAI/kimi-code-app/commit/73e50c4de4cd821eecf6d92841a473367132da34) - 内置浏览器地址栏联想会加粗与输入匹配的文字，合并指向同一网页的重复建议，并在网址相似时显示它们不同的部分。

- [#744](https://github.com/MoonshotAI/kimi-code-app/pull/744) [`6d7da93`](https://github.com/MoonshotAI/kimi-code-app/commit/6d7da9303b19f4a22e0697d943d2d1242f0384a2) - 清空下载记录按钮移到下载内容列表顶部的刷新按钮旁边。

- [#744](https://github.com/MoonshotAI/kimi-code-app/pull/744) [`6d7da93`](https://github.com/MoonshotAI/kimi-code-app/commit/6d7da9303b19f4a22e0697d943d2d1242f0384a2) - 下载内容列表中已完成的下载重新显示文件大小。

- [#744](https://github.com/MoonshotAI/kimi-code-app/pull/744) [`6d7da93`](https://github.com/MoonshotAI/kimi-code-app/commit/6d7da9303b19f4a22e0697d943d2d1242f0384a2) - 下载内容列表支持暂停、继续和取消正在进行的下载，中断后可继续的下载也能直接继续。

- [#744](https://github.com/MoonshotAI/kimi-code-app/pull/744) [`6d7da93`](https://github.com/MoonshotAI/kimi-code-app/commit/6d7da9303b19f4a22e0697d943d2d1242f0384a2) - 下载内容列表按日期分成独立卡片，日期分组更清楚。

- [#744](https://github.com/MoonshotAI/kimi-code-app/pull/744) [`6d7da93`](https://github.com/MoonshotAI/kimi-code-app/commit/6d7da9303b19f4a22e0697d943d2d1242f0384a2) - 下载内容列表可以重试已中断的下载，应用重启前中断的下载也能从断点继续。

- [#744](https://github.com/MoonshotAI/kimi-code-app/pull/744) [`6d7da93`](https://github.com/MoonshotAI/kimi-code-app/commit/6d7da9303b19f4a22e0697d943d2d1242f0384a2) - 加大下载内容列表中文件名和状态两行之间的间距，更易阅读。

- [#744](https://github.com/MoonshotAI/kimi-code-app/pull/744) [`6d7da93`](https://github.com/MoonshotAI/kimi-code-app/commit/6d7da9303b19f4a22e0697d943d2d1242f0384a2) - 下载内容列表为进行中的下载显示下载速度和剩余时间。

- [#789](https://github.com/MoonshotAI/kimi-code-app/pull/789) [`b367f9e`](https://github.com/MoonshotAI/kimi-code-app/commit/b367f9e03b43520742865ddb26e0d1951190fbc3) - 修复删除会话后确认弹窗一直转圈无法关闭的问题。

- [#781](https://github.com/MoonshotAI/kimi-code-app/pull/781) [`95ea051`](https://github.com/MoonshotAI/kimi-code-app/commit/95ea0512dc489f520d1f52c51960fc284e3e6d91) - 代码块滚动条在未悬停时颜色更淡。

- [#756](https://github.com/MoonshotAI/kimi-code-app/pull/756) [`0696e65`](https://github.com/MoonshotAI/kimi-code-app/commit/0696e65899a19051cee55c92178bf2711dfc9186) - 删除定时任务的记录支持查看时间规则、提示词和重复方式。

- [#756](https://github.com/MoonshotAI/kimi-code-app/pull/756) [`0696e65`](https://github.com/MoonshotAI/kimi-code-app/commit/0696e65899a19051cee55c92178bf2711dfc9186) - 定时任务在对话记录和触发提醒中显示易读的名称、周期和详情，不再直接展示 Cron 表达式和原始参数。

- [#783](https://github.com/MoonshotAI/kimi-code-app/pull/783) [`c114172`](https://github.com/MoonshotAI/kimi-code-app/commit/c114172b5cbac645c226d8a655303586c28b9adf) - 右键点击会话中的文件名，可以复制路径或在文件夹中显示。

- [#730](https://github.com/MoonshotAI/kimi-code-app/pull/730) [`44d7281`](https://github.com/MoonshotAI/kimi-code-app/commit/44d7281c7a63ee3c7a907f9406e490efdbec7411) - 修复恶意网页可通过本地内嵌服务器执行任意命令的安全漏洞。

- [#726](https://github.com/MoonshotAI/kimi-code-app/pull/726) [`a8e559b`](https://github.com/MoonshotAI/kimi-code-app/commit/a8e559b29d7e0037edf31f75d5f80ed386e022c9) - 修复点击聊天中的本地文件链接会让应用窗口跳离当前界面的问题。

- [#769](https://github.com/MoonshotAI/kimi-code-app/pull/769) [`4f76257`](https://github.com/MoonshotAI/kimi-code-app/commit/4f762576d6ca60570c8f71cbdc027b5f44fda68f) - 修复打开或展开内容较多的长对话时界面长时间卡死的问题。

- [#768](https://github.com/MoonshotAI/kimi-code-app/pull/768) [`300a66f`](https://github.com/MoonshotAI/kimi-code-app/commit/300a66f6f24224bae154896be22731d7c720d46e) - 修复开启消息自动折叠后，后台任务完成通知在对话中显示位置错乱的问题。

- [#772](https://github.com/MoonshotAI/kimi-code-app/pull/772) [`d17a851`](https://github.com/MoonshotAI/kimi-code-app/commit/d17a851d14f032be566c888c74459911513ccf53) - 修复 Windows 截图贴图拖动时尺寸持续变大或弹出错误的问题。

- [#493](https://github.com/MoonshotAI/kimi-code-app/pull/493) [`e91eb8c`](https://github.com/MoonshotAI/kimi-code-app/commit/e91eb8c369b8e015b9c6ea9578d5958a981a33e7) - 在输入框中高亮有效的行首命令，并在未输入参数时显示参数提示。

- [#726](https://github.com/MoonshotAI/kimi-code-app/pull/726) [`a8e559b`](https://github.com/MoonshotAI/kimi-code-app/commit/a8e559b29d7e0037edf31f75d5f80ed386e022c9) - HTML 文件预览工具栏新增「在系统浏览器打开」和「在侧边面板浏览器打开」按钮。

- [#755](https://github.com/MoonshotAI/kimi-code-app/pull/755) [`87b01d5`](https://github.com/MoonshotAI/kimi-code-app/commit/87b01d52a899eda09fd34be65762ef1f237ec429) - 聊天中的 Markdown 表格现在带有圆角外框和列分隔线，单元格内边距更紧凑，加宽与复制按钮位于表格外侧。

- [#741](https://github.com/MoonshotAI/kimi-code-app/pull/741) [`022387c`](https://github.com/MoonshotAI/kimi-code-app/commit/022387c1d15ffbe410185a20d997cf2d2f96e174) - 对话内任务清单的复选框图标从蓝色改为中性灰样式。

- [#782](https://github.com/MoonshotAI/kimi-code-app/pull/782) [`58e26a2`](https://github.com/MoonshotAI/kimi-code-app/commit/58e26a278d23811ca75d47cc94ce288dcd881574) - 修复移动端长对话一次渲染过多内容导致内存占用过高的问题。

- [#726](https://github.com/MoonshotAI/kimi-code-app/pull/726) [`a8e559b`](https://github.com/MoonshotAI/kimi-code-app/commit/a8e559b29d7e0037edf31f75d5f80ed386e022c9) - 在聊天里点击 @ 提及或 Markdown 链接中的本地 HTML 文件，会在右侧内置浏览器中按真实网页打开，脚本和同目录的样式、脚本、图片都能正常加载。

- [#762](https://github.com/MoonshotAI/kimi-code-app/pull/762) [`f017b3b`](https://github.com/MoonshotAI/kimi-code-app/commit/f017b3bf03f3ea2e0c48a712cf6daa7b1be746b4) - 修复长对话中流式输出时界面卡顿掉帧的问题。

- [#790](https://github.com/MoonshotAI/kimi-code-app/pull/790) [`5996327`](https://github.com/MoonshotAI/kimi-code-app/commit/59963273666a4ddaca53711057573362fb1923c6) - 修复设置界面子代理模型与配置文件键名不一致的问题：手动在配置文件里设置子代理模型后界面仍显示未配置，且在界面保存后配置不生效。

- [#686](https://github.com/MoonshotAI/kimi-code-app/pull/686) [`b0fa9d6`](https://github.com/MoonshotAI/kimi-code-app/commit/b0fa9d61ac0395fddd78ba073db3ab7dc2fdcaa6) - 修复窗口较窄时打开右侧面板，左侧边栏先被挤走又弹回、且原有宽度被改小的问题。

- [#779](https://github.com/MoonshotAI/kimi-code-app/pull/779) [`2077bf2`](https://github.com/MoonshotAI/kimi-code-app/commit/2077bf2c273729495f9d97c501980af42b3efda3) - 新会话空状态下，侧边聊天入口、快捷键和 /btw 命令改为禁用。

- [#784](https://github.com/MoonshotAI/kimi-code-app/pull/784) [`be4a7ab`](https://github.com/MoonshotAI/kimi-code-app/commit/be4a7ab520a5207acc4dbd64f235a4e8f7e03cfe) - 修复侧边聊天请求失败时不显示任何错误提示的问题。

- [#754](https://github.com/MoonshotAI/kimi-code-app/pull/754) [`228569e`](https://github.com/MoonshotAI/kimi-code-app/commit/228569e351029975ef869ea55d1bab0cbe62e963) - 缩小并行子任务列表的行间距和内边距。

- [#754](https://github.com/MoonshotAI/kimi-code-app/pull/754) [`228569e`](https://github.com/MoonshotAI/kimi-code-app/commit/228569e351029975ef869ea55d1bab0cbe62e963) - 修复重新打开会话后被中断的 Swarm 成员没有显示真实状态的问题。

- [#754](https://github.com/MoonshotAI/kimi-code-app/pull/754) [`228569e`](https://github.com/MoonshotAI/kimi-code-app/commit/228569e351029975ef869ea55d1bab0cbe62e963) - 修复历史会话里已结束的并行子任务无法查看结果的问题。

- [#754](https://github.com/MoonshotAI/kimi-code-app/pull/754) [`228569e`](https://github.com/MoonshotAI/kimi-code-app/commit/228569e351029975ef869ea55d1bab0cbe62e963) - 修复 Swarm 工具卡片的一系列显示问题：身份误标为子代理、无数据蓝点、冗余已保存结果区、标题被过度截断、边框过淡；成员列表新增滚动渐隐与悬浮滚动条，成员出错时改为错误图标加悬浮提示。

- [#754](https://github.com/MoonshotAI/kimi-code-app/pull/754) [`228569e`](https://github.com/MoonshotAI/kimi-code-app/commit/228569e351029975ef869ea55d1bab0cbe62e963) - 修复排队或暂停的子任务错误显示为进行中的问题。

- [#755](https://github.com/MoonshotAI/kimi-code-app/pull/755) [`87b01d5`](https://github.com/MoonshotAI/kimi-code-app/commit/87b01d52a899eda09fd34be65762ef1f237ec429) - 修复拖动表格列分隔线会把整个表格拉宽、出现横向滚动条的问题。

- [#755](https://github.com/MoonshotAI/kimi-code-app/pull/755) [`87b01d5`](https://github.com/MoonshotAI/kimi-code-app/commit/87b01d52a899eda09fd34be65762ef1f237ec429) - 加宽表格现在占满会话整宽，加宽期间右侧目录自动隐藏；横向滚动时左右两侧都会淡出提示还有内容。

- [#755](https://github.com/MoonshotAI/kimi-code-app/pull/755) [`87b01d5`](https://github.com/MoonshotAI/kimi-code-app/commit/87b01d52a899eda09fd34be65762ef1f237ec429) - 表格的横向滚动条改为覆盖式，不再撑高表格，未与表格交互时隐藏。

- [#786](https://github.com/MoonshotAI/kimi-code-app/pull/786) [`d244166`](https://github.com/MoonshotAI/kimi-code-app/commit/d244166de1e9905b8982fe5cab6c1369bc7bc144) - 修复焦点在终端时按 Cmd+K 误弹出搜索面板的问题。

- [#787](https://github.com/MoonshotAI/kimi-code-app/pull/787) [`69c6f10`](https://github.com/MoonshotAI/kimi-code-app/commit/69c6f10a13c3eef3f80a13a3407edfadae1557fe) - 修复 Windows 内置终端选中文字后按 Ctrl+C 仍中断进程、无法复制的问题。

- [#779](https://github.com/MoonshotAI/kimi-code-app/pull/779) [`2077bf2`](https://github.com/MoonshotAI/kimi-code-app/commit/2077bf2c273729495f9d97c501980af42b3efda3) - 右侧面板启动器的终端条目现在显示快捷键。

## 1.0.2

### Patch Changes

- [#753](https://github.com/MoonshotAI/kimi-code-app/pull/753) [`6c1569f`](https://github.com/MoonshotAI/kimi-code-app/commit/6c1569f7ed4dbc62fe256ca8771aaaa7b76a8cff) - 命令运行中的活动提示不再显示完整命令内容。

- [#693](https://github.com/MoonshotAI/kimi-code-app/pull/693) [`b2a1bf8`](https://github.com/MoonshotAI/kimi-code-app/commit/b2a1bf8c91514df5eddb8494f5b7d74d21de6bbf) - Agent 在内置浏览器中点击、输入等操作前会保存一张局部截图，可以在对话里查看每一步当时的页面。

- [#705](https://github.com/MoonshotAI/kimi-code-app/pull/705) [`a01a955`](https://github.com/MoonshotAI/kimi-code-app/commit/a01a95526c6b46b0f55b67c246e86144ca21e951) - Agent 使用内置浏览器时，工具分组标题会写出正在做的事和浏览了哪些页面；自己恢复的失败合成一行并标明重试次数；回答下方列出本次读过的网页，可直接打开；面板收起时可一键查看 Agent 正在操作的网页。

- [#713](https://github.com/MoonshotAI/kimi-code-app/pull/713) [`57f21b8`](https://github.com/MoonshotAI/kimi-code-app/commit/57f21b802f60198c3dc29ec44140525ac2fb6829) - 修复内置浏览器地址栏输入时联想列表每按一个键就闪烁的问题。

- [#740](https://github.com/MoonshotAI/kimi-code-app/pull/740) [`c1cacdd`](https://github.com/MoonshotAI/kimi-code-app/commit/c1cacdd835033216c989c34face7d51480f7afb4) - 修复智能体读取网页文字时因范围参数格式不对而反复失败的问题。

- [#738](https://github.com/MoonshotAI/kimi-code-app/pull/738) [`395d4da`](https://github.com/MoonshotAI/kimi-code-app/commit/395d4da1ede9e741d4303ba720e3ad8c90fb1884) - 智能体可以在内置浏览器中用设置里选择的搜索引擎搜索网页。

- [#737](https://github.com/MoonshotAI/kimi-code-app/pull/737) [`778f2d5`](https://github.com/MoonshotAI/kimi-code-app/commit/778f2d540b5aa7ec3efe45a332daefec17ccd1bd) - 修复智能体打开网页时网址被截断成无效字符、变成错误搜索的问题。

- [#693](https://github.com/MoonshotAI/kimi-code-app/pull/693) [`b2a1bf8`](https://github.com/MoonshotAI/kimi-code-app/commit/b2a1bf8c91514df5eddb8494f5b7d74d21de6bbf) - Agent 操作内置浏览器时，状态条会说明当前在读取、点击还是输入，并在网页上框出目标元素。

- [#717](https://github.com/MoonshotAI/kimi-code-app/pull/717) [`a612502`](https://github.com/MoonshotAI/kimi-code-app/commit/a612502a8208511ecde70bed38b313a5bf6ba2bd) - Agent 操作内置浏览器时，网页四周会亮起缓慢流动的光晕，纯色背景的网页上也能看清。

- [#723](https://github.com/MoonshotAI/kimi-code-app/pull/723) [`7f8b140`](https://github.com/MoonshotAI/kimi-code-app/commit/7f8b140f32e3cfffc9403acc835394c133487bb2) - 修复内置浏览器下载文件时，保存对话框偶尔出现在一个空白灰色窗口上的问题。

- [#716](https://github.com/MoonshotAI/kimi-code-app/pull/716) [`e443be4`](https://github.com/MoonshotAI/kimi-code-app/commit/e443be41eab4d87774ab0394bc9d05c1b862906b) - 浏览器下载记录实时显示下载进度，点击文件名确认后即可打开文件（程序和脚本不会从应用内打开），并可复制下载链接、在文件夹中显示或从列表中移除，文件被删除后会标注"已删除"。

- [#704](https://github.com/MoonshotAI/kimi-code-app/pull/704) [`6a667c1`](https://github.com/MoonshotAI/kimi-code-app/commit/6a667c1324e1666003c59ed67a3df5c0870ede27) - 修复 Agent 操作的浏览器标签不在界面上显示、或应用窗口最小化和隐藏时，页面截图会卡住一分钟、操作前画面缺失的问题。

- [#715](https://github.com/MoonshotAI/kimi-code-app/pull/715) [`499feba`](https://github.com/MoonshotAI/kimi-code-app/commit/499febac44c1a2815e121d5df3270773cec71229) - 修复内置浏览器中按住 Command（Windows / Linux 为 Ctrl）点击或中键点击链接时没有在新标签页打开的问题。

- [#725](https://github.com/MoonshotAI/kimi-code-app/pull/725) [`b98a747`](https://github.com/MoonshotAI/kimi-code-app/commit/b98a74763618da4d5e486eb39e0dbb017d0b565e) - 内置浏览器地址栏新增「在默认浏览器中打开」按钮，可将当前网页用系统默认浏览器打开。

- [#705](https://github.com/MoonshotAI/kimi-code-app/pull/705) [`a01a955`](https://github.com/MoonshotAI/kimi-code-app/commit/a01a95526c6b46b0f55b67c246e86144ca21e951) - 修复点击浏览器操作前画面时，预览从别处飞入、闪一下、又换成对话里另一张截图的问题；图片预览现在从点击的图片放大，关闭时缩回原处。打开图片预览或弹窗时，右侧内置浏览器不再闪白。

- [#745](https://github.com/MoonshotAI/kimi-code-app/pull/745) [`7f4795e`](https://github.com/MoonshotAI/kimi-code-app/commit/7f4795ede0e7a335c9c9855e73dd2a6e3cbf114e) - 修复 Agent 操作内置浏览器时网页画面短暂缩成左上角小框的问题。

- [#714](https://github.com/MoonshotAI/kimi-code-app/pull/714) [`5a03442`](https://github.com/MoonshotAI/kimi-code-app/commit/5a03442202d2a4133c16e96d21fcc0d79313e236) - 修复助手按要求打开网页后浏览器面板仍保持收起、看不到页面的问题。

- [#727](https://github.com/MoonshotAI/kimi-code-app/pull/727) [`7cb9ccd`](https://github.com/MoonshotAI/kimi-code-app/commit/7cb9ccd6d9cadce541ab7580866edc7aebd13f16) - 回答下方的来源按钮直接显示网站图标，不再套圆形外框，没有图标的网站改用灰底地球图标。

- [#732](https://github.com/MoonshotAI/kimi-code-app/pull/732) [`7996a67`](https://github.com/MoonshotAI/kimi-code-app/commit/7996a6708b7637c99d1f20d0bef881603d2a1058) - Canary 内测版的「重新打包 Canary」改为基于 main 分支构建（原先基于 dev 分支）。

- [#749](https://github.com/MoonshotAI/kimi-code-app/pull/749) [`a405523`](https://github.com/MoonshotAI/kimi-code-app/commit/a4055230cc405e414b787b7d3f2ee6ba9a549947) - 修复拖动调整聊天区宽度时消息内容上下跳动的问题。

- [#749](https://github.com/MoonshotAI/kimi-code-app/pull/749) [`a405523`](https://github.com/MoonshotAI/kimi-code-app/commit/a4055230cc405e414b787b7d3f2ee6ba9a549947) - 修复开关后台任务面板时聊天内容和「最新消息」按钮轻微跳动的问题。

- [#699](https://github.com/MoonshotAI/kimi-code-app/pull/699) [`6a36554`](https://github.com/MoonshotAI/kimi-code-app/commit/6a365549702dbbf541a5d77215245223a7054a5e) - 修复输入框上方的后台任务条在宽度充足时也塌缩成图标的问题，现在按实际可用宽度逐个展开或收起，优先保留最近活跃的任务。

- [#727](https://github.com/MoonshotAI/kimi-code-app/pull/727) [`7cb9ccd`](https://github.com/MoonshotAI/kimi-code-app/commit/7cb9ccd6d9cadce541ab7580866edc7aebd13f16) - 修复 GitHub 等纯黑或纯白的网站图标在深色、浅色模式下看不清的问题。

- [#712](https://github.com/MoonshotAI/kimi-code-app/pull/712) [`c7d7ca0`](https://github.com/MoonshotAI/kimi-code-app/commit/c7d7ca0ad4c6cc1b5381939f1e8a4d2f1d1d3206) - 修复登录账号后当前页面被跳转到最近会话的问题。

- [#748](https://github.com/MoonshotAI/kimi-code-app/pull/748) [`2b581fc`](https://github.com/MoonshotAI/kimi-code-app/commit/2b581fc3c4bd9c5575193775ecff78fdf231f8a2) - 修复会话分叉后发送消息不显示、一直显示请求中的问题。

- [#720](https://github.com/MoonshotAI/kimi-code-app/pull/720) [`3cd544b`](https://github.com/MoonshotAI/kimi-code-app/commit/3cd544bee66d718f01796cc35f6e619f2d065b8b) - 修复 Windows 客户端退出全屏后顶部标题栏消失的问题。

- [#728](https://github.com/MoonshotAI/kimi-code-app/pull/728) [`a9dc2c8`](https://github.com/MoonshotAI/kimi-code-app/commit/a9dc2c8c27f28f284d8bbae3e1ac881d630c544e) - 修复在工具输出上滚动、按 End 键或轻碰滚轮后，对话不再自动跟随最新内容的问题。

- [#728](https://github.com/MoonshotAI/kimi-code-app/pull/728) [`a9dc2c8`](https://github.com/MoonshotAI/kimi-code-app/commit/a9dc2c8c27f28f284d8bbae3e1ac881d630c544e) - 修复调整字号后，正在阅读的对话位置发生跳动的问题。

- [#719](https://github.com/MoonshotAI/kimi-code-app/pull/719) [`2b0f62c`](https://github.com/MoonshotAI/kimi-code-app/commit/2b0f62cf35bab913f7d6b5f07b16d6d152f9c341) - 更新安装完成前启动应用时，显示友好的等待界面，安装完成后自动进入，不再误报「无法启动本地服务」。

- [#747](https://github.com/MoonshotAI/kimi-code-app/pull/747) [`9c3ad63`](https://github.com/MoonshotAI/kimi-code-app/commit/9c3ad6368bf7406d8eab1aef2803217b4007f00d) - 修复对话中插入的转向消息仍显示撤销按钮的问题。

- [#728](https://github.com/MoonshotAI/kimi-code-app/pull/728) [`a9dc2c8`](https://github.com/MoonshotAI/kimi-code-app/commit/a9dc2c8c27f28f284d8bbae3e1ac881d630c544e) - 修复对话和右侧面板里稍微向上滚动就冒出「最新消息」「回到底部」按钮的问题。

- [#721](https://github.com/MoonshotAI/kimi-code-app/pull/721) [`715d178`](https://github.com/MoonshotAI/kimi-code-app/commit/715d17838011a6180be5cc03ff5498361c349f51) - 解除对助手访问工作目录之外文件的限制。

- [#698](https://github.com/MoonshotAI/kimi-code-app/pull/698) [`661e172`](https://github.com/MoonshotAI/kimi-code-app/commit/661e172605447bc4fef427cd58a041bef0308174) - 修复右侧面板顶部按钮间距不一致、关闭按钮与面板顶部和右侧边缘距离不等的问题。

- [#743](https://github.com/MoonshotAI/kimi-code-app/pull/743) [`afb380f`](https://github.com/MoonshotAI/kimi-code-app/commit/afb380f6099ea4ed3ba7459a85ac1cc29f07fc99) - 窗口在后台时暂停会话列表和后台任务的计时刷新，减少耗电。

- [#721](https://github.com/MoonshotAI/kimi-code-app/pull/721) [`715d178`](https://github.com/MoonshotAI/kimi-code-app/commit/715d17838011a6180be5cc03ff5498361c349f51) - 自定义模型供应商的 API Key 支持改为引用环境变量。

- [#742](https://github.com/MoonshotAI/kimi-code-app/pull/742) [`200bca9`](https://github.com/MoonshotAI/kimi-code-app/commit/200bca9393b0565a669d82e118456b7d201e282a) - 优化设置页模型供应商配置，支持快速接入 GLM、Minimax 等 Coding Plan

- [#702](https://github.com/MoonshotAI/kimi-code-app/pull/702) [`a4c9f9a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4c9f9abc4daa0b0c13a89664a2e2488c0c5e35e) - 修复对话进行中插入的消息会在会话末尾再留一条的问题。

- [#685](https://github.com/MoonshotAI/kimi-code-app/pull/685) [`94c9eb1`](https://github.com/MoonshotAI/kimi-code-app/commit/94c9eb11e75574ca2e029c440505c51d75a1db5d) - 优化退出应用确认弹窗。

- [#743](https://github.com/MoonshotAI/kimi-code-app/pull/743) [`afb380f`](https://github.com/MoonshotAI/kimi-code-app/commit/afb380f6099ea4ed3ba7459a85ac1cc29f07fc99) - 缩短应用启动后界面首次显示所需的时间。

- [#711](https://github.com/MoonshotAI/kimi-code-app/pull/711) [`8ff472a`](https://github.com/MoonshotAI/kimi-code-app/commit/8ff472a63b372abeee345ad3f8ef6e8bd929a2d9) - 修复终端快捷键。

- [#722](https://github.com/MoonshotAI/kimi-code-app/pull/722) [`3edbe86`](https://github.com/MoonshotAI/kimi-code-app/commit/3edbe86690049c33caa83ca17676d5bb67f1b1dd) - 修复关闭图片预览时偶发的画面跳动。

- [#718](https://github.com/MoonshotAI/kimi-code-app/pull/718) [`2d2502e`](https://github.com/MoonshotAI/kimi-code-app/commit/2d2502e46ac411e079f5e0f9f8bb10e346a1303c) - 修复重复发送同一条带附件的消息时，历史消息里的附件卡片变成一段提示文字的问题。

- [#709](https://github.com/MoonshotAI/kimi-code-app/pull/709) [`d162b79`](https://github.com/MoonshotAI/kimi-code-app/commit/d162b79056dc9e09defd1d51c7315983a1ddc66c) - 修复截图标注在添加到对话、复制、保存或贴图时画面短暂卡顿的问题。

- [#752](https://github.com/MoonshotAI/kimi-code-app/pull/752) [`66558fa`](https://github.com/MoonshotAI/kimi-code-app/commit/66558fa5aaa3c1755570c7bf92d27b68491db853) - Canary 与 Preview 版本不再注册截图快捷键。

- [#743](https://github.com/MoonshotAI/kimi-code-app/pull/743) [`afb380f`](https://github.com/MoonshotAI/kimi-code-app/commit/afb380f6099ea4ed3ba7459a85ac1cc29f07fc99) - 修复搜索会话时匹配到大量工作区导致输入卡顿的问题。

- [#721](https://github.com/MoonshotAI/kimi-code-app/pull/721) [`715d178`](https://github.com/MoonshotAI/kimi-code-app/commit/715d17838011a6180be5cc03ff5498361c349f51) - 修复删除会话时偶尔卡住的问题。

- [#759](https://github.com/MoonshotAI/kimi-code-app/pull/759) [`3f21a65`](https://github.com/MoonshotAI/kimi-code-app/commit/3f21a655bb218a206d3062d8952e6f4f75bd2fb6) - 切换需要加载的会话时显示加载提示，不再长时间空白。

- [#759](https://github.com/MoonshotAI/kimi-code-app/pull/759) [`3f21a65`](https://github.com/MoonshotAI/kimi-code-app/commit/3f21a655bb218a206d3062d8952e6f4f75bd2fb6) - 修复向上滚动过的会话切换再切回时画面闪烁、首次滚动卡顿的问题。

- [#721](https://github.com/MoonshotAI/kimi-code-app/pull/721) [`715d178`](https://github.com/MoonshotAI/kimi-code-app/commit/715d17838011a6180be5cc03ff5498361c349f51) - 加快大型工作区中恢复会话和加载会话列表的速度。

- [#728](https://github.com/MoonshotAI/kimi-code-app/pull/728) [`a9dc2c8`](https://github.com/MoonshotAI/kimi-code-app/commit/a9dc2c8c27f28f284d8bbae3e1ac881d630c544e) - 修复切换会话后立刻滚动时，对话内容短暂空白的问题。

- [#733](https://github.com/MoonshotAI/kimi-code-app/pull/733) [`e2f3da8`](https://github.com/MoonshotAI/kimi-code-app/commit/e2f3da88ece3d335c074e1d1650d39d2a67803be) - 加大设置页选项描述的行距，并在标题与描述之间增加间距。

- [#733](https://github.com/MoonshotAI/kimi-code-app/pull/733) [`e2f3da8`](https://github.com/MoonshotAI/kimi-code-app/commit/e2f3da88ece3d335c074e1d1650d39d2a67803be) - 「数据与隐私」设置项更名「帮助改进 Kimi Code」，说明文案明确不收集代码与对话内容。

- [#729](https://github.com/MoonshotAI/kimi-code-app/pull/729) [`0f3ab08`](https://github.com/MoonshotAI/kimi-code-app/commit/0f3ab08c4b41e5ecdf3569c5e18a987b588c8f1f) - 修复侧边栏的按钮和列表文字容易被误选中的问题。

- [#743](https://github.com/MoonshotAI/kimi-code-app/pull/743) [`afb380f`](https://github.com/MoonshotAI/kimi-code-app/commit/afb380f6099ea4ed3ba7459a85ac1cc29f07fc99) - 减少会话较多时切换会话、出现审批或未读提醒时的侧栏卡顿。

- [#721](https://github.com/MoonshotAI/kimi-code-app/pull/721) [`715d178`](https://github.com/MoonshotAI/kimi-code-app/commit/715d17838011a6180be5cc03ff5498361c349f51) - 修复在回复进行中追加发送的消息，重新打开会话后可能错位、重复或丢失的问题。

- [#728](https://github.com/MoonshotAI/kimi-code-app/pull/728) [`a9dc2c8`](https://github.com/MoonshotAI/kimi-code-app/commit/a9dc2c8c27f28f284d8bbae3e1ac881d630c544e) - 修复回复生成时稍微向上滚动后，对话仍被拖回底部的问题。

- [#734](https://github.com/MoonshotAI/kimi-code-app/pull/734) [`bb603be`](https://github.com/MoonshotAI/kimi-code-app/commit/bb603be4ed0032fe2a86fccfbc2e80051ae7b5b0) - 修复后台子 agent 发起的授权请求不显示授权卡片、会话一直提示待授权的问题。

- [#710](https://github.com/MoonshotAI/kimi-code-app/pull/710) [`26e3654`](https://github.com/MoonshotAI/kimi-code-app/commit/26e36540839b3a2183f399213816a3e0f5468a3d) - 右侧详情面板的 Agent 标签页和「后台 Agent」面板中，悬停被省略截断的名字时显示完整名称。

- [#765](https://github.com/MoonshotAI/kimi-code-app/pull/765) [`0bd66ea`](https://github.com/MoonshotAI/kimi-code-app/commit/0bd66eaf2d3c058fd7d99285b9f897a57ac8a58d) - 修复低分辨率（1x）屏幕上开关滑块贴住右下边缘、不再居中的问题。

- [#722](https://github.com/MoonshotAI/kimi-code-app/pull/722) [`3edbe86`](https://github.com/MoonshotAI/kimi-code-app/commit/3edbe86690049c33caa83ca17676d5bb67f1b1dd) - 修复图片预览里来回切换图片时出现图片加载报错的问题。

- [#764](https://github.com/MoonshotAI/kimi-code-app/pull/764) [`86a7e62`](https://github.com/MoonshotAI/kimi-code-app/commit/86a7e62e0d7a4d94701beb0bbf5686c67943b843) - 加大工具调用列表的行间距。

- [#759](https://github.com/MoonshotAI/kimi-code-app/pull/759) [`3f21a65`](https://github.com/MoonshotAI/kimi-code-app/commit/3f21a655bb218a206d3062d8952e6f4f75bd2fb6) - 文件变更卡片只为最近 3 轮对话展示，更早的轮次不再展示。

- [#721](https://github.com/MoonshotAI/kimi-code-app/pull/721) [`715d178`](https://github.com/MoonshotAI/kimi-code-app/commit/715d17838011a6180be5cc03ff5498361c349f51) - 修复助手偶尔尝试调用不存在的工具并报错的问题。

- [#721](https://github.com/MoonshotAI/kimi-code-app/pull/721) [`715d178`](https://github.com/MoonshotAI/kimi-code-app/commit/715d17838011a6180be5cc03ff5498361c349f51) - 修复项目目录内文件变更过于频繁时界面卡顿的问题。

- [#720](https://github.com/MoonshotAI/kimi-code-app/pull/720) [`3cd544b`](https://github.com/MoonshotAI/kimi-code-app/commit/3cd544bee66d718f01796cc35f6e619f2d065b8b) - Windows 客户端全屏时保留顶部标题栏和菜单。

- [#720](https://github.com/MoonshotAI/kimi-code-app/pull/720) [`3cd544b`](https://github.com/MoonshotAI/kimi-code-app/commit/3cd544bee66d718f01796cc35f6e619f2d065b8b) - 修复 Windows 客户端图片和视频预览的关闭按钮与窗口按钮重叠的问题。

- [#757](https://github.com/MoonshotAI/kimi-code-app/pull/757) [`cd9e1c5`](https://github.com/MoonshotAI/kimi-code-app/commit/cd9e1c5378711368d4330509bb73ff3a2d2e96ec) - 修复 Windows 上编辑器装在自定义目录时，「打开方式」菜单里不显示 VS Code 等应用的问题。

## 1.0.1

### Patch Changes

- [#687](https://github.com/MoonshotAI/kimi-code-app/pull/687) [`b7e2da5`](https://github.com/MoonshotAI/kimi-code-app/commit/b7e2da5f76947442a463e7b397ec09090f607b30) - 修复新会话第一轮里智能体打开内置浏览器时报「需要正在进行的轮次」而失败的问题。

- [#697](https://github.com/MoonshotAI/kimi-code-app/pull/697) [`efbee93`](https://github.com/MoonshotAI/kimi-code-app/commit/efbee93bd796d2639296c0eb11ed3d8f71b466e7) - 浏览器菜单的「模拟页面聚焦」选项更名为「总是保持焦点在页面上」。

- [#675](https://github.com/MoonshotAI/kimi-code-app/pull/675) [`b76d3bc`](https://github.com/MoonshotAI/kimi-code-app/commit/b76d3bc3cebd0a0e62a76768d6cf53ade74aae7e) - 修复 macOS 上内置浏览器中代理按下复制、剪切、粘贴、撤销和重做快捷键没有反应的问题。

- [#697](https://github.com/MoonshotAI/kimi-code-app/pull/697) [`efbee93`](https://github.com/MoonshotAI/kimi-code-app/commit/efbee93bd796d2639296c0eb11ed3d8f71b466e7) - 浏览器菜单宽度随内容自适应，较长的菜单项不再被截断。

- [#688](https://github.com/MoonshotAI/kimi-code-app/pull/688) [`ee69b07`](https://github.com/MoonshotAI/kimi-code-app/commit/ee69b07a037253d20f22ca058aa1b749dbaa34b6) - 浏览器工具调用按动作类型显示不同图标，展开后只列出这一步改变了的页面状态，网址分段显示。

- [#681](https://github.com/MoonshotAI/kimi-code-app/pull/681) [`0989e63`](https://github.com/MoonshotAI/kimi-code-app/commit/0989e633c46aa04041b831bf24025d734e8adea4) - 修复部分模型因浏览器工具参数格式不兼容而无法调用浏览器的问题。

- [#688](https://github.com/MoonshotAI/kimi-code-app/pull/688) [`ee69b07`](https://github.com/MoonshotAI/kimi-code-app/commit/ee69b07a037253d20f22ca058aa1b749dbaa34b6) - 浏览器工具调用的展开详情改为可视化展示，可查看截图并在截图上标出点击、滚动和拖拽位置，原始数据仍可完整查看。

- [#680](https://github.com/MoonshotAI/kimi-code-app/pull/680) [`e4937d8`](https://github.com/MoonshotAI/kimi-code-app/commit/e4937d81ffab45ea59a33c569796a60ab79f8ac6) - 修复 Windows 上编辑和视图菜单中剪切、拷贝、粘贴等条目显示为英文的问题。

- [#673](https://github.com/MoonshotAI/kimi-code-app/pull/673) [`527cf1a`](https://github.com/MoonshotAI/kimi-code-app/commit/527cf1afbde0f9c508e4e48703979520898298ef) - 右侧栏「改动」的 diff 详情页新增「打开文件」按钮，可直接查看文件内容。

- [#682](https://github.com/MoonshotAI/kimi-code-app/pull/682) [`4581f5b`](https://github.com/MoonshotAI/kimi-code-app/commit/4581f5bd2bc15cc52783853b365afb43a46d273d) - 修复 macOS 桌面端图片预览关闭按钮点不中的问题，图片预览支持左右切换会话图片，并新增右键菜单（复制图片、复制路径、另存为、在文件夹中显示、用默认应用打开）。

- [#692](https://github.com/MoonshotAI/kimi-code-app/pull/692) [`8db4e21`](https://github.com/MoonshotAI/kimi-code-app/commit/8db4e21792e9f48a0bef1dbb5a412b5f4580689d) - 修复 macOS 桌面端图片预览关闭按钮点不中的问题。

- [#666](https://github.com/MoonshotAI/kimi-code-app/pull/666) [`f29355c`](https://github.com/MoonshotAI/kimi-code-app/commit/f29355ce89c69cd390847c6065313ef596f9548f) - 链接悬停气泡新增「外部打开」「侧边栏打开」文字按钮，一键打开链接。

- [#697](https://github.com/MoonshotAI/kimi-code-app/pull/697) [`efbee93`](https://github.com/MoonshotAI/kimi-code-app/commit/efbee93bd796d2639296c0eb11ed3d8f71b466e7) - 聊天消息链接悬停气泡的「侧边栏打开」按钮更名为「右侧面板打开」。

- [#665](https://github.com/MoonshotAI/kimi-code-app/pull/665) [`c2ab71d`](https://github.com/MoonshotAI/kimi-code-app/commit/c2ab71d66d4a47c2514d26ca02eb5dd0f9dc4e42) - 悬停聊天消息中的链接时显示完整网址气泡，注册域名加粗，超长网址自动省略截断。

- [#695](https://github.com/MoonshotAI/kimi-code-app/pull/695) [`1088228`](https://github.com/MoonshotAI/kimi-code-app/commit/108822851c9fd5b9f6d50010b22af9d7b05eb51c) - Windows 显示缩放比例较低时，界面边框和分割线不再模糊发虚。

- [#695](https://github.com/MoonshotAI/kimi-code-app/pull/695) [`1088228`](https://github.com/MoonshotAI/kimi-code-app/commit/108822851c9fd5b9f6d50010b22af9d7b05eb51c) - Windows 显示缩放比例较低时，界面文字颜色加深、阅读更清晰。

- [#676](https://github.com/MoonshotAI/kimi-code-app/pull/676) [`e6f35e9`](https://github.com/MoonshotAI/kimi-code-app/commit/e6f35e99536bd644567b1244cff7871b97a97e8a) - 修复内置浏览器里点击邮件、电话等非网页链接会导致页面变空白的问题。

- [#677](https://github.com/MoonshotAI/kimi-code-app/pull/677) [`115f443`](https://github.com/MoonshotAI/kimi-code-app/commit/115f443f6560b5242c55530e64991bcb5f289d7c) - 修复浏览器等待页面条件时，界面响应稍慢就直接报浏览器不可用的问题。

- [#690](https://github.com/MoonshotAI/kimi-code-app/pull/690) [`3b290ef`](https://github.com/MoonshotAI/kimi-code-app/commit/3b290efdb634ac49a2194f1d1dcb7ae108c13585) - 修复打开右侧工作面板时整个界面瞬间左移再弹回的问题。

- [#683](https://github.com/MoonshotAI/kimi-code-app/pull/683) [`deba3a4`](https://github.com/MoonshotAI/kimi-code-app/commit/deba3a4f155b5694235e00af4f1b2650c466fec5) - 截图标注工具栏的操作图标顺序调整为关闭、贴图、保存、复制，复制移到最右侧。

- [#684](https://github.com/MoonshotAI/kimi-code-app/pull/684) [`f418aae`](https://github.com/MoonshotAI/kimi-code-app/commit/f418aae72e5feacac40ca505a4999f3deb3be269) - 统一设置页「供应商」「插件」「快捷键」「浏览器」标签页的样式，与其他标签页保持一致；「浏览器」标签移至「供应商」与「插件」之间。

- [#694](https://github.com/MoonshotAI/kimi-code-app/pull/694) [`6eb12a5`](https://github.com/MoonshotAI/kimi-code-app/commit/6eb12a5264de4d5c24320bf5a092cfce9d56d4e2) - 优化侧边聊天交互。

- [#678](https://github.com/MoonshotAI/kimi-code-app/pull/678) [`7b91414`](https://github.com/MoonshotAI/kimi-code-app/commit/7b91414b6b5d7f76083fdd85cf961ddd2d8486ef) - 修复浏览器里未命中可交互元素的试探点击会让已有元素编号失效的问题。

- [#691](https://github.com/MoonshotAI/kimi-code-app/pull/691) [`de30d3d`](https://github.com/MoonshotAI/kimi-code-app/commit/de30d3de50075f8214d887094406f84ae3d825b7) - 侧边栏新建终端标签页的默认快捷键改为 Control+反引号，切换底部终端面板改为 Control+撇号。

- [#689](https://github.com/MoonshotAI/kimi-code-app/pull/689) [`479c2af`](https://github.com/MoonshotAI/kimi-code-app/commit/479c2afe9a699b1edf593a29c7f13e16da0c4c08) - 修复设置弹窗打开时，保存成功等提示消息被弹窗遮挡的问题。

- [#701](https://github.com/MoonshotAI/kimi-code-app/pull/701) [`a0b8bb6`](https://github.com/MoonshotAI/kimi-code-app/commit/a0b8bb6b74695bc1e862617f90324ad110749a46) - 切换底部终端面板不再默认占用 Control+撇号快捷键，终端统一使用 Control+反引号新建标签页，需要切换快捷键可在设置中自行配置。

- [#679](https://github.com/MoonshotAI/kimi-code-app/pull/679) [`7f5034c`](https://github.com/MoonshotAI/kimi-code-app/commit/7f5034c081bf02f2dea4d8abe9547232b0a84688) - 修复模型请求失败卡片中的报错信息被截断、无法查看完整内容的问题。

## 1.0.0

### Patch Changes

- [#660](https://github.com/MoonshotAI/kimi-code-app/pull/660) [`9810d2d`](https://github.com/MoonshotAI/kimi-code-app/commit/9810d2d9782c605393713cc435faa9a82423af32) - 你的账号，你的生态：kimi.com / kimi.ai 一键登录，套餐用量随时可查；插件市场扩展能力，也可接入自己的模型供应商。

- [#664](https://github.com/MoonshotAI/kimi-code-app/pull/664) [`da6e37a`](https://github.com/MoonshotAI/kimi-code-app/commit/da6e37a84e04fc2f36a682a7ab25a6152ba0d1fa) - 修复内置浏览器新建标签页时地址栏自动聚焦会立即弹出历史记录建议的问题。

- [#660](https://github.com/MoonshotAI/kimi-code-app/pull/660) [`9810d2d`](https://github.com/MoonshotAI/kimi-code-app/commit/9810d2d9782c605393713cc435faa9a82423af32) - 内置浏览器：浏览器进驻右侧面板，标签页随会话常驻，页面信息与 Agent 共享——查文档、看效果、验证页面，无需切到其他窗口。

- [#667](https://github.com/MoonshotAI/kimi-code-app/pull/667) [`9eb9cdb`](https://github.com/MoonshotAI/kimi-code-app/commit/9eb9cdb9618311b7b78bf2ca9eee20957982329f) - 修复切换会话时整个窗口短暂出现画面错乱的问题。

- [#660](https://github.com/MoonshotAI/kimi-code-app/pull/660) [`9810d2d`](https://github.com/MoonshotAI/kimi-code-app/commit/9810d2d9782c605393713cc435faa9a82423af32) - 不用离开窗口：内置终端、代码差异查看、文件预览与 Markdown 渲染都在应用内，聊天里提到的任何文件路径都可以直接点开。

- [#671](https://github.com/MoonshotAI/kimi-code-app/pull/671) [`fade162`](https://github.com/MoonshotAI/kimi-code-app/commit/fade162be2bcdfaf98bc6793b40bfbb29e37495f) - 修复 Windows 下从会话顶部或文件预览打开文件夹时错误跳转到桌面的问题。

- [#660](https://github.com/MoonshotAI/kimi-code-app/pull/660) [`9810d2d`](https://github.com/MoonshotAI/kimi-code-app/commit/9810d2d9782c605393713cc435faa9a82423af32) - 管理你的所有项目：多工作区、多会话并行，标签页、置顶、批量管理、AI 自动命名、全局搜索，再多项目也不乱。

- [#662](https://github.com/MoonshotAI/kimi-code-app/pull/662) [`03cb6d4`](https://github.com/MoonshotAI/kimi-code-app/commit/03cb6d469d44a9640611ce367f10651c8717d9c8) - 修复右侧面板新建菜单与空态启动器中面板快捷键显示不一致、排列顺序不同的问题。

- [#660](https://github.com/MoonshotAI/kimi-code-app/pull/660) [`9810d2d`](https://github.com/MoonshotAI/kimi-code-app/commit/9810d2d9782c605393713cc435faa9a82423af32) - 从对话到交付的完整工作流：先出计划再动手，计划可评审、可反馈；长任务可转后台继续运行、随时接管；tower 多智能体协作模式（实验）让多个 Agent 并行推进。

- [#660](https://github.com/MoonshotAI/kimi-code-app/pull/660) [`9810d2d`](https://github.com/MoonshotAI/kimi-code-app/commit/9810d2d9782c605393713cc435faa9a82423af32) - 指哪改哪：截图标注、划词评论、@ 提及文件、直接把文件夹拖进输入框；网页上也能点选元素、框选区域，写句评论发给 Agent。

- [#656](https://github.com/MoonshotAI/kimi-code-app/pull/656) [`fb0795d`](https://github.com/MoonshotAI/kimi-code-app/commit/fb0795dec9b6571a6f93f747994a60ba7ddbfba0) - 修复会话输出时界面和输入明显卡顿、审批卡片弹出时输入框闪烁的问题。

- [#607](https://github.com/MoonshotAI/kimi-code-app/pull/607) [`177fcfc`](https://github.com/MoonshotAI/kimi-code-app/commit/177fcfca3e011d9b0f241aedd3765e085da850b9) - 修复会话标题菜单复制反馈闪烁的问题，并按用途整理菜单分组。

- [#663](https://github.com/MoonshotAI/kimi-code-app/pull/663) [`6b06423`](https://github.com/MoonshotAI/kimi-code-app/commit/6b06423dff866fa9d54a9f464b5d254367cb0384) - 修复窗口大小变化后按钮悬停提示文字被挤压换行、需要多次悬停才恢复正常的问题。

- [#660](https://github.com/MoonshotAI/kimi-code-app/pull/660) [`9810d2d`](https://github.com/MoonshotAI/kimi-code-app/commit/9810d2d9782c605393713cc435faa9a82423af32) - 看得见的 AI 编程：Agent 的每一步都清晰可见——工具调用、思考过程、每轮修改了哪些文件；敏感操作会弹出审批提示，三档权限模式（始终询问 / 必要时询问 / 完全自动）由你掌控。

## 1.0.0-beta.1

### Patch Changes

- [#651](https://github.com/MoonshotAI/kimi-code-app/pull/651) [`2044b9f`](https://github.com/MoonshotAI/kimi-code-app/commit/2044b9fd1823c4b55971eb331edb6d0292cf7fb9) - Agent 工具卡片运行时的进度点阵改为圆形加载动画。

- [#651](https://github.com/MoonshotAI/kimi-code-app/pull/651) [`2044b9f`](https://github.com/MoonshotAI/kimi-code-app/commit/2044b9fd1823c4b55971eb331edb6d0292cf7fb9) - Agent 工具卡片展开后不再显示任务 ID、续跑提示等内部字段，只保留结果摘要或错误信息。

- [#651](https://github.com/MoonshotAI/kimi-code-app/pull/651) [`2044b9f`](https://github.com/MoonshotAI/kimi-code-app/commit/2044b9fd1823c4b55971eb331edb6d0292cf7fb9) - 修复写入和编辑文件的授权卡片中文件路径与代码预览紧贴在一起的问题。

- [#646](https://github.com/MoonshotAI/kimi-code-app/pull/646) [`c061002`](https://github.com/MoonshotAI/kimi-code-app/commit/c061002604a2f4cb032829a575c517f0026ce448) - 修复 Beta 发布后固定下载链接仍提供旧版安装包的问题。

- [#581](https://github.com/MoonshotAI/kimi-code-app/pull/581) [`a8bf96c`](https://github.com/MoonshotAI/kimi-code-app/commit/a8bf96c8ee7d0be9a9108aef047a8b0c8b41eea5) - 修复 macOS 按 Command W 时关闭窗口而非当前右侧面板标签的问题。

- [#581](https://github.com/MoonshotAI/kimi-code-app/pull/581) [`a8bf96c`](https://github.com/MoonshotAI/kimi-code-app/commit/a8bf96c8ee7d0be9a9108aef047a8b0c8b41eea5) - 桌面端新增应用内浏览器，可在对话旁浏览网页、验证本地应用、标注页面，并让 Agent 操作网页完成任务。

  - **在对话旁浏览网页**

    - 从右侧面板的「+」菜单打开浏览器，支持同时打开多个网页，在地址栏输入网址、本地开发地址或搜索内容，并通过历史记录补全快速返回访问过的页面。
    - 空白标签页展示 Agent 可代为完成的浏览操作，方便快速上手；浏览器标签支持展开和恢复面板大小。
    - 支持前进、后退、刷新、页内查找、缩放、截图和打印，也可在外部浏览器中打开当前网页。
    - 标签页支持复制、重命名、静音，以及关闭其他标签或右侧标签；切换对话后保留各自的标签，重启应用后恢复标签与网址，分叉会话时一并复制浏览器标签。
    - 支持使用常见的浏览器快捷键操作，例如 Command/Control + T 新建标签、Command/Control + L 聚焦地址栏、Command/Control + R 刷新网页。

  - **把网页标注带入对话**

    - 选取网页元素或框选页面区域，添加评论后直接引用到消息输入框，方便指出需要修改的界面、说明问题或提供页面上下文。
    - 元素标注可查看标签、ID、类名、尺寸等属性，支持复制类名或插入评论，并可选择附带截图；区域标注附带截图。
    - 引用保留网页来源、选取位置和捕获时间，可在发送前查看详情，也可在历史消息中回看。

  - **预览不同设备上的页面**

    - 提供手机、平板和桌面尺寸预设，支持横竖屏旋转；响应式模式可输入宽高，也可拖动页面边缘调整尺寸。
    - 支持适应可用空间或按固定比例显示，并可设置预览区域的背景颜色，方便检查不同尺寸下的布局。
    - 提供「模拟页面聚焦」选项，方便检查失焦后会隐藏的菜单等页面内容。

  - **让 Agent 操作浏览器**

    - Agent 可在当前会话中打开和导航网页、读取页面元素与截图，执行点击、输入、选择、滚动和拖拽，也可切换设备预设或调整响应式尺寸。
    - Agent 可按视口、文档或元素范围分页读取网页文字，筛选和分页读取页面元素，查看截图的局部高清细节，并等待元素、文字或网址满足指定条件。
    - 支持在后台标签中执行任务；标签栏显示控制状态，页面提供操作指针与点击反馈，用户可手动接管。
    - 对话中的操作记录展示具体动作、目标和输入内容，需要审批时可查看操作说明与参数。
    - Agent 可查询浏览历史和下载记录，查看下载状态与文件保存位置。

  - **管理浏览偏好与网站数据**
    - 设置中提供浏览器偏好、历史记录、下载和网站设置，可选择默认搜索引擎、默认缩放及下载保存方式，按日期浏览或搜索历史与下载记录。
    - 支持管理网站的位置、摄像头、麦克风、通知等权限；权限请求在浏览器区域内处理，对应标签和侧边栏提示待处理请求；被系统拒绝的摄像头和麦克风权限会单独标出，并提供直达系统设置的入口。
    - 支持清理浏览数据，并管理网站的权限与存储。

- [#651](https://github.com/MoonshotAI/kimi-code-app/pull/651) [`2044b9f`](https://github.com/MoonshotAI/kimi-code-app/commit/2044b9fd1823c4b55971eb331edb6d0292cf7fb9) - 修复展开工作面板时，面板与下方工作胶囊之间的间距比胶囊与输入框之间更宽的问题。

- [#651](https://github.com/MoonshotAI/kimi-code-app/pull/651) [`2044b9f`](https://github.com/MoonshotAI/kimi-code-app/commit/2044b9fd1823c4b55971eb331edb6d0292cf7fb9) - 模型选择按钮、子代理模型信息和辅助模型选择器中的思考程度统一为首字母大写。

- [`df546fb`](https://github.com/MoonshotAI/kimi-code-app/commit/df546fbf525a89ab6ac1ccee3fb50152db3c71ca) - 修复空会话时右上角终端和面板按钮图标比会话内小一号的问题。

- [#581](https://github.com/MoonshotAI/kimi-code-app/pull/581) [`a8bf96c`](https://github.com/MoonshotAI/kimi-code-app/commit/a8bf96c8ee7d0be9a9108aef047a8b0c8b41eea5) - 修复键盘聚焦图标按钮时不显示提示的问题。

- [#649](https://github.com/MoonshotAI/kimi-code-app/pull/649) [`b86174c`](https://github.com/MoonshotAI/kimi-code-app/commit/b86174c7384716a015488f100f929bbae79e58f3) - 模型选择器和设置中的 Kimi 订阅供应商显示为“Kimi 订阅”，不再显示内部标识 managed:kimi-code。

- [#581](https://github.com/MoonshotAI/kimi-code-app/pull/581) [`a8bf96c`](https://github.com/MoonshotAI/kimi-code-app/commit/a8bf96c8ee7d0be9a9108aef047a8b0c8b41eea5) - 修复菜单顶部无法操作、二次点击按钮重新打开及点击拖拽区域无法关闭的问题。

- [#581](https://github.com/MoonshotAI/kimi-code-app/pull/581) [`a8bf96c`](https://github.com/MoonshotAI/kimi-code-app/commit/a8bf96c8ee7d0be9a9108aef047a8b0c8b41eea5) - 加号菜单显示浏览器和终端快捷键，并支持 Control+撇号新建侧边栏终端。

- [#581](https://github.com/MoonshotAI/kimi-code-app/pull/581) [`a8bf96c`](https://github.com/MoonshotAI/kimi-code-app/commit/a8bf96c8ee7d0be9a9108aef047a8b0c8b41eea5) - 修复切换会话后迟到的菜单操作可能作用于错误会话的问题。

- [#651](https://github.com/MoonshotAI/kimi-code-app/pull/651) [`2044b9f`](https://github.com/MoonshotAI/kimi-code-app/commit/2044b9fd1823c4b55971eb331edb6d0292cf7fb9) - 夹在两段正文之间的单个工具调用，上下间距与步骤组保持一致。

- [#651](https://github.com/MoonshotAI/kimi-code-app/pull/651) [`2044b9f`](https://github.com/MoonshotAI/kimi-code-app/commit/2044b9fd1823c4b55971eb331edb6d0292cf7fb9) - 等待回复时的吉祥物旁重新显示“请求中…”或“思考中…”提示。

- [`2205d25`](https://github.com/MoonshotAI/kimi-code-app/commit/2205d254f9739dd44bcef3935e674a4229ff7fb0) - 空会话页的工作区选择器向右移动了 16px，与输入框对齐更协调。

## 1.0.0-beta.0

### Major Changes

- [#627](https://github.com/MoonshotAI/kimi-code-app/pull/627) [`fab7b9b`](https://github.com/MoonshotAI/kimi-code-app/commit/fab7b9b37b5829e481e45ad800f80c6b766f34a4) - 桌面端版本升级至 1.0.0-beta.0，进入 Beta 测试阶段并在主界面标注 Beta。

### Patch Changes

- [#627](https://github.com/MoonshotAI/kimi-code-app/pull/627) [`fab7b9b`](https://github.com/MoonshotAI/kimi-code-app/commit/fab7b9b37b5829e481e45ad800f80c6b766f34a4) - 精简设置「关于」的版本区：应用版本只显示版本号，移除服务器地址行，服务端版本改为内置服务的代码版本。

- [#620](https://github.com/MoonshotAI/kimi-code-app/pull/620) [`e8eb822`](https://github.com/MoonshotAI/kimi-code-app/commit/e8eb8229c5912a1575f11fb93b170f73a6082d59) - 折叠摘要中的失败数量改为与所在摘要相同的样式显示，不再标红。

- [#620](https://github.com/MoonshotAI/kimi-code-app/pull/620) [`e8eb822`](https://github.com/MoonshotAI/kimi-code-app/commit/e8eb8229c5912a1575f11fb93b170f73a6082d59) - 审批卡片改用 Enter 批准、Esc 拒绝、⌘/Ctrl+Enter 本会话内批准，数字键仍可使用。

- [#627](https://github.com/MoonshotAI/kimi-code-app/pull/627) [`fab7b9b`](https://github.com/MoonshotAI/kimi-code-app/commit/fab7b9b37b5829e481e45ad800f80c6b766f34a4) - Beta 版本与正式版共用同一更新通道，Beta 用户在正式版发布后会自动升级，无需手动重装。

- [#645](https://github.com/MoonshotAI/kimi-code-app/pull/645) [`08831c3`](https://github.com/MoonshotAI/kimi-code-app/commit/08831c35d40b3da3fc66cecea0c1b77155311860) - 修复历史会话中中断回复后重新发送的消息没有生成新一轮回复的问题。

- [#641](https://github.com/MoonshotAI/kimi-code-app/pull/641) [`fbb5789`](https://github.com/MoonshotAI/kimi-code-app/commit/fbb5789afaf74d2755dd18143624ba703c69a16e) - 按新设计调整输入框上方的状态标签与目标、计划面板的样式。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 关闭仍有程序运行的终端时显示确认，批量关闭时集中列出受影响的标签页和进程。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 支持使用 Control+Tab 和 Control+Shift+Tab 循环切换面板标签页。

- [#618](https://github.com/MoonshotAI/kimi-code-app/pull/618) [`0efdf1a`](https://github.com/MoonshotAI/kimi-code-app/commit/0efdf1a921a57e4851048168cf9a58d32d5d559a) - 支持在输入框内两秒内连按两次 Esc 中断运行中的会话，首次按下时停止按钮显示 ESC 提示，并取消 Esc 自动撤回回填。

- [#614](https://github.com/MoonshotAI/kimi-code-app/pull/614) [`f50d5eb`](https://github.com/MoonshotAI/kimi-code-app/commit/f50d5ebce0b6947055de5fbcd5f336da01e2b54b) - 修复打开「关于」窗口时按 ⌘W 弹出主进程错误的问题。

- [#622](https://github.com/MoonshotAI/kimi-code-app/pull/622) [`3bd9b2c`](https://github.com/MoonshotAI/kimi-code-app/commit/3bd9b2c784191d4dcb5eddf1cc8bbcf2e3775912) - 修复撤销引导消息后聊天内容丢失或重新出现的问题。

- [#620](https://github.com/MoonshotAI/kimi-code-app/pull/620) [`e8eb822`](https://github.com/MoonshotAI/kimi-code-app/commit/e8eb8229c5912a1575f11fb93b170f73a6082d59) - 展开或收起工作过程、最小化提问卡片时增加过渡动画。

- [#632](https://github.com/MoonshotAI/kimi-code-app/pull/632) [`f47f08e`](https://github.com/MoonshotAI/kimi-code-app/commit/f47f08ea17ca405a1449e64f996f41bbf81d99e4) - 修复斜杠菜单误显示终端专属技能 /custom-theme 的问题。

- [#620](https://github.com/MoonshotAI/kimi-code-app/pull/620) [`e8eb822`](https://github.com/MoonshotAI/kimi-code-app/commit/e8eb8229c5912a1575f11fb93b170f73a6082d59) - 修复浅色模式下代码差异行背景过深、增删符号看不清的问题。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 修复图片说明遮罩误显示、表格边缘错色及代码排版受正文样式影响的问题。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 统一 Markdown 的标题、列表、表格和代码块样式，支持 Markdown 代码块切换预览，并为代码滚动区域增加转角平滑过渡的渐隐边缘与不透明行号栏。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 恢复 Markdown 对字号设置的响应，并提高浅色数字和深色关键词的可读性。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 图片加载失败的占位提示不再被选中。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 修复连续行内代码之间的中文标点被换到行首的问题。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 恢复代码块标题栏语言名前的图标。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 修复 Markdown 链接悬停时下划线位置跳动的问题。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 修复有序列表的两位数及更长编号被裁切的问题。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 修复 Markdown 预览的状态恢复、部分围栏识别及嵌套代码复制问题。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 修复宽表格滚动条错位及长 diff、纯文本代码块未限制高度的问题。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 补齐 Markdown 代码块中标题、强调、链接等语法的高亮颜色。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - Markdown 表格使用与代码块一致的滚动条样式。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 修复会话中英文自动间距未生效及表格链接前缺少间距的问题。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 移除任务列表勾选框后多余的正文空格。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - Mermaid 提示气泡在附近按钮间平滑移动，远距离切换时改为淡入淡出。

- [#601](https://github.com/MoonshotAI/kimi-code-app/pull/601) [`b3620e0`](https://github.com/MoonshotAI/kimi-code-app/commit/b3620e0f28ec663c8f4ea5a23db1f92d0e022261) - 修复打开 HTML 预览后，点击预览区域无法收起「打开方式」下拉菜单的问题。

- [#620](https://github.com/MoonshotAI/kimi-code-app/pull/620) [`e8eb822`](https://github.com/MoonshotAI/kimi-code-app/commit/e8eb8229c5912a1575f11fb93b170f73a6082d59) - 用户消息操作栏、回复底部的时间与复制按钮以及等待中的加载标识改为新样式。

- [#604](https://github.com/MoonshotAI/kimi-code-app/pull/604) [`d196201`](https://github.com/MoonshotAI/kimi-code-app/commit/d1962011d93365433d10cb527b5ebb9353b1506d) - 优化消息流加载性能

- [#601](https://github.com/MoonshotAI/kimi-code-app/pull/601) [`b3620e0`](https://github.com/MoonshotAI/kimi-code-app/commit/b3620e0f28ec663c8f4ea5a23db1f92d0e022261) - 修复打开 HTML、PDF 等文件时，默认打开方式没有优先选中浏览器等推荐应用的问题。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 修复切换会话后后台终端丢失最新输出的问题。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 面板标签页右键菜单的关闭操作添加统一图标。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 修复标签页右键菜单文字会被选中的问题。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 修复页面缩放后标签页菜单位置偏移的问题。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 修复会话增多后标签页状态无法保存的问题。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 支持右键关闭面板标签页、其他标签页或右侧标签页。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 刷新、重启和切换对话后恢复之前打开的面板标签页、顺序和选中状态。

- [#620](https://github.com/MoonshotAI/kimi-code-app/pull/620) [`e8eb822`](https://github.com/MoonshotAI/kimi-code-app/commit/e8eb8229c5912a1575f11fb93b170f73a6082d59) - 提问卡片和审批卡片改为新样式，按钮上直接显示对应快捷键。

- [#615](https://github.com/MoonshotAI/kimi-code-app/pull/615) [`95f443d`](https://github.com/MoonshotAI/kimi-code-app/commit/95f443de00bafb0019a4a29973764e8937b5fc81) - 修复开发环境下终端关闭后退出应用时弹出"主进程发生 JavaScript 错误"的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 新增完整截图工具，支持窗口吸附、图片标注、评论、复制、保存和贴图。

- [#599](https://github.com/MoonshotAI/kimi-code-app/pull/599) [`00fd2c6`](https://github.com/MoonshotAI/kimi-code-app/commit/00fd2c6a178d13a457de3447b4f8a156c9a77092) - 退出应用时，如果本机有正在进行的会话，会先弹出确认提示，避免误退出中断会话。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 支持拖动面板标签页调整顺序，也可使用 Alt 加左右方向键排序。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复取消退出应用后截图被中断及后续启动变慢的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 截图后可直接输入评论，并与图片作为同一条标注添加到对话。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复在正文中间插入截图评论时与后文粘连的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复 macOS 主窗口隐藏时通过全局快捷键截图后贴图不可见的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复 Linux 关闭主窗口后因截图浮层残留而无法退出的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复 macOS 进入和退出截图时闪出空白画面的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复较旧 macOS 上无法加载截图组件的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复添加菜单中截屏入口的悬停背景未覆盖整行的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 截图评论支持多行输入，并随内容自动调整高度。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复小尺寸贴图和缩放时图片变形的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 补齐贴图的中文无障碍描述。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 禁止预览窗口发起或取消主应用的截图。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复截图资源协议重复注册带来的启动兼容性问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 移除截图预选阶段底部的全屏按钮浮条。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 在输入框的截屏菜单项旁显示快捷键及占用提示，点击可直达对应设置。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复截屏快捷键按钮悬停时叠加两层灰色背景的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复修改截图快捷键时无法正确回退被占用组合的问题。

- [#638](https://github.com/MoonshotAI/kimi-code-app/pull/638) [`5bb2b3f`](https://github.com/MoonshotAI/kimi-code-app/commit/5bb2b3f63c6e631d2d9e9eac250574352f21bb9e) - 切换会话时提前发出会话内容请求，缩短切换后的空白时间。

- [#591](https://github.com/MoonshotAI/kimi-code-app/pull/591) [`3068da2`](https://github.com/MoonshotAI/kimi-code-app/commit/3068da2d001dbb5040b610d2122d1e9b14b0e95f) - 侧边聊天更换新空态，输入框与主输入框统一样式并支持上传文件。

- [#625](https://github.com/MoonshotAI/kimi-code-app/pull/625) [`7976e00`](https://github.com/MoonshotAI/kimi-code-app/commit/7976e00c562bc5b4f837e3f1dd73e9ae3525214c) - 修复刷新页面后侧边栏宽度闪动的问题。

- [#591](https://github.com/MoonshotAI/kimi-code-app/pull/591) [`3068da2`](https://github.com/MoonshotAI/kimi-code-app/commit/3068da2d001dbb5040b610d2122d1e9b14b0e95f) - 调整侧边栏：视图菜单按钮和「按工作区分组」更换新图标，会话右键菜单重新分组并去掉底部时间、删除项悬停背景不再标红，底部设置按钮与列表操作按钮对齐。

- [#645](https://github.com/MoonshotAI/kimi-code-app/pull/645) [`08831c3`](https://github.com/MoonshotAI/kimi-code-app/commit/08831c35d40b3da3fc66cecea0c1b77155311860) - 修复终端专属的主题设置技能出现在桌面端技能列表中的问题。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 右侧面板增加滑入和滑出动画。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 修复标签页拖动排序不流畅及长标签栏难以拖到可视区域之外的问题。

- [#598](https://github.com/MoonshotAI/kimi-code-app/pull/598) [`688284f`](https://github.com/MoonshotAI/kimi-code-app/commit/688284ffccedeeb6b3f5a48638eb876974bb9d64) - 右侧面板开合按钮在展开和收起时保持原位。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复三击选中文字时评论气泡消失的问题。

- [#610](https://github.com/MoonshotAI/kimi-code-app/pull/610) [`79aa374`](https://github.com/MoonshotAI/kimi-code-app/commit/79aa374a8c8e7349f113276f4cfc17879019f37c) - 支持在对话运行中使用 ⌘+Enter 直接发送引导消息。

- [#621](https://github.com/MoonshotAI/kimi-code-app/pull/621) [`93af421`](https://github.com/MoonshotAI/kimi-code-app/commit/93af421ee7f381e5c8f54164cb95371be25eb6bf) - 修复会话较多时流式输出过程中界面反复卡顿、滚动不跟手的问题。

- [#545](https://github.com/MoonshotAI/kimi-code-app/pull/545) [`1578b77`](https://github.com/MoonshotAI/kimi-code-app/commit/1578b77dbd38e844d925c9ab94b66b8e0ba1ec64) - 终端标签直接显示当前运行的程序名称，方便区分多个终端。

- [#620](https://github.com/MoonshotAI/kimi-code-app/pull/620) [`e8eb822`](https://github.com/MoonshotAI/kimi-code-app/commit/e8eb8229c5912a1575f11fb93b170f73a6082d59) - 对话中的工具调用、思考过程和折叠摘要改为新的条带与卡片样式，展开后输出内容更清晰。

- [#606](https://github.com/MoonshotAI/kimi-code-app/pull/606) [`4e62de4`](https://github.com/MoonshotAI/kimi-code-app/commit/4e62de4a1bded1c8884565b1738400a7282dfb72) - 会话内容中的中文与英文、数字之间自动增加排版间距。

- [#601](https://github.com/MoonshotAI/kimi-code-app/pull/601) [`b3620e0`](https://github.com/MoonshotAI/kimi-code-app/commit/b3620e0f28ec663c8f4ea5a23db1f92d0e022261) - 本轮改动面板的打开文件按钮更换了新图标。

- [#601](https://github.com/MoonshotAI/kimi-code-app/pull/601) [`b3620e0`](https://github.com/MoonshotAI/kimi-code-app/commit/b3620e0f28ec663c8f4ea5a23db1f92d0e022261) - 本轮改动标签页的标题统一显示为「本轮改动」。

- [#588](https://github.com/MoonshotAI/kimi-code-app/pull/588) [`ccfcc05`](https://github.com/MoonshotAI/kimi-code-app/commit/ccfcc056bcbf7497d158a121b08e15d955bcc7d3) - 修复撤回消息的确认弹窗没说清撤销不影响文件和代码的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复 Windows 贴图不显示、不置顶和边缘缩放失效的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复 Windows 首次截图等待过久、任务栏重复显示和多屏缩放下窗口选区错位的问题。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 缩短 Windows 高分辨率和多屏截图的启动等待。

- [#602](https://github.com/MoonshotAI/kimi-code-app/pull/602) [`a4a342a`](https://github.com/MoonshotAI/kimi-code-app/commit/a4a342a552c36b3e38a30d2a970953c1cae2537e) - 修复 Windows 截图准备期间界面卡顿和辅助控制台闪现的问题。

- [#645](https://github.com/MoonshotAI/kimi-code-app/pull/645) [`08831c3`](https://github.com/MoonshotAI/kimi-code-app/commit/08831c35d40b3da3fc66cecea0c1b77155311860) - 修复 Windows 上部分目录路径导致文件监听进程崩溃的问题。

- [#617](https://github.com/MoonshotAI/kimi-code-app/pull/617) [`812a54a`](https://github.com/MoonshotAI/kimi-code-app/commit/812a54ac58f6a286091e8c33b3dd3708785fd683) - 修复重命名工作区后点击其他地方不会保存的问题。

## 0.0.26

### Patch Changes

- [#573](https://github.com/MoonshotAI/kimi-code-app/pull/573) [`eefa579`](https://github.com/MoonshotAI/kimi-code-app/commit/eefa57940e02328e749ffaf8a6b9bd422ab5938a) - 设置「关于」页新增用户协议与隐私协议入口。

- [#578](https://github.com/MoonshotAI/kimi-code-app/pull/578) [`185e62e`](https://github.com/MoonshotAI/kimi-code-app/commit/185e62e02668a7513e469587404ef1a001e1f440) - AI 会话标题正式启用：首轮对话后自动生成标题，重命名时可重新生成，无需再开实验开关。

- [#583](https://github.com/MoonshotAI/kimi-code-app/pull/583) [`79640ea`](https://github.com/MoonshotAI/kimi-code-app/commit/79640eace35222094ebb7f8d51d9c569cac4bc71) - 支持 AI 自动生成会话标题。

- [#554](https://github.com/MoonshotAI/kimi-code-app/pull/554) [`8c8f104`](https://github.com/MoonshotAI/kimi-code-app/commit/8c8f10445afcdd4506a4ff7f0e30014afdcf0e2d) - Canary 内测构建改为基于 dev 分支打包。

- [#539](https://github.com/MoonshotAI/kimi-code-app/pull/539) [`72cb015`](https://github.com/MoonshotAI/kimi-code-app/commit/72cb0156704e9e6390049857524ef0c2b4099c88) - 修复会话滚动条过细、难以点击拖动的问题。

- [#582](https://github.com/MoonshotAI/kimi-code-app/pull/582) [`20601f7`](https://github.com/MoonshotAI/kimi-code-app/commit/20601f7a3ac52f502796f16172d64820b103b44a) - 修复 Ctrl/Cmd+S 会把队列中所有消息合并发送的问题。

- [#555](https://github.com/MoonshotAI/kimi-code-app/pull/555) [`ebda1e4`](https://github.com/MoonshotAI/kimi-code-app/commit/ebda1e44e18f23ea1aafae6d4cdb857068937faf) - 修复恢复含大量括号或反斜杠的会话时加载卡住的问题。

- [#585](https://github.com/MoonshotAI/kimi-code-app/pull/585) [`d1e25d5`](https://github.com/MoonshotAI/kimi-code-app/commit/d1e25d592c548c3483fad0f2ca23f14bb31c8527) - 修复全局搜索仍显示已删除会话的问题。

- [#560](https://github.com/MoonshotAI/kimi-code-app/pull/560) [`1cc8a2a`](https://github.com/MoonshotAI/kimi-code-app/commit/1cc8a2a51e4eb4fb9381373c838ad700c6a4c1c3) - 修复长会话中流式输出时界面持续卡顿的问题。

- [#555](https://github.com/MoonshotAI/kimi-code-app/pull/555) [`ebda1e4`](https://github.com/MoonshotAI/kimi-code-app/commit/ebda1e44e18f23ea1aafae6d4cdb857068937faf) - 修复部分公式、链接、工具结果和日志内容导致界面卡顿或无响应的问题。

- [#574](https://github.com/MoonshotAI/kimi-code-app/pull/574) [`6af2f03`](https://github.com/MoonshotAI/kimi-code-app/commit/6af2f030b188a7ca57470ab628c9b0f66fc7f5aa) - 修复新建会话时发送按钮一直置灰无法发送的问题。

- [#562](https://github.com/MoonshotAI/kimi-code-app/pull/562) [`ac44a19`](https://github.com/MoonshotAI/kimi-code-app/commit/ac44a190d808a9daab81459089c2b0cb6d8a094b) - 修复新建对话后旧对话被误标为未读并弹出"回合完成"通知的问题。

- [#552](https://github.com/MoonshotAI/kimi-code-app/pull/552) [`e83e5eb`](https://github.com/MoonshotAI/kimi-code-app/commit/e83e5eba9260cc51231ef8f76c63c5a6432a6cac) - 修复后台任务通知在后续工具调用期间持续停留在会话底部的问题。

- [#544](https://github.com/MoonshotAI/kimi-code-app/pull/544) [`4a96008`](https://github.com/MoonshotAI/kimi-code-app/commit/4a96008245bd78b55a1d64b79e7616e5052490a5) - Preview 体验版使用独立绿色图标，方便与正式版和 Canary 区分。

- [#540](https://github.com/MoonshotAI/kimi-code-app/pull/540) [`da30ce4`](https://github.com/MoonshotAI/kimi-code-app/commit/da30ce45eed3aa5f971e9df5cc6c58d3b48bd6f7) - 支持与正式版及 Canary 并存安装的 Preview 体验版。

- [#535](https://github.com/MoonshotAI/kimi-code-app/pull/535) [`e7f9e48`](https://github.com/MoonshotAI/kimi-code-app/commit/e7f9e483ddb913c557bd9df544fa7386d2e2e2c0) - 修复刷新包含大量后台任务的会话时瞬间发出数百个请求、页面卡顿的问题。

- [#557](https://github.com/MoonshotAI/kimi-code-app/pull/557) [`0c0dbb8`](https://github.com/MoonshotAI/kimi-code-app/commit/0c0dbb8881ae0f8aa1b8614f42408fda068150d9) - Markdown 预览支持将文档元数据显示为键值卡片和标签列表。

- [#539](https://github.com/MoonshotAI/kimi-code-app/pull/539) [`72cb015`](https://github.com/MoonshotAI/kimi-code-app/commit/72cb0156704e9e6390049857524ef0c2b4099c88) - 减少长会话打开和回看时的卡顿，保留消息及工具的展开状态。

- [#569](https://github.com/MoonshotAI/kimi-code-app/pull/569) [`f1772a2`](https://github.com/MoonshotAI/kimi-code-app/commit/f1772a2808ffa760a65c8ece37513c8e27597a5c) - 修复安装版应用中新会话页动画和桌面吉祥物无法显示的问题。

- [#528](https://github.com/MoonshotAI/kimi-code-app/pull/528) [`1d6e14f`](https://github.com/MoonshotAI/kimi-code-app/commit/1d6e14f69e480459565a574815ca49a0503f5717) - 支持在会话右键菜单中永久删除会话，删除前会弹窗确认。

- [#573](https://github.com/MoonshotAI/kimi-code-app/pull/573) [`eefa579`](https://github.com/MoonshotAI/kimi-code-app/commit/eefa57940e02328e749ffaf8a6b9bd422ab5938a) - 调整设置页结构：「账户」前移到「通用」之后，「Agent」改名「智能体与会话」并纳入消息折叠设置，「高级」改名「关于」，数据与隐私设置移入「通用」。

- [#542](https://github.com/MoonshotAI/kimi-code-app/pull/542) [`6136981`](https://github.com/MoonshotAI/kimi-code-app/commit/61369810b366fd07a06270cf8d02e1dc325d5c29) - 修复会话进行中新建的 skill 要重启才能出现在 slash 列表的问题。

- [#538](https://github.com/MoonshotAI/kimi-code-app/pull/538) [`734f7b6`](https://github.com/MoonshotAI/kimi-code-app/commit/734f7b6bd8a6396955a8c8ac4563e5eb70bc567a) - 修复代码块流式输出时末尾反引号短暂闪现的问题。

- [#556](https://github.com/MoonshotAI/kimi-code-app/pull/556) [`7eedcdb`](https://github.com/MoonshotAI/kimi-code-app/commit/7eedcdb10d8d8d8d1509b03636db84b0f926b598) - 修复设置页分段选择器加载时选中底板闪烁、偏移的问题。

- [#565](https://github.com/MoonshotAI/kimi-code-app/pull/565) [`9d01f79`](https://github.com/MoonshotAI/kimi-code-app/commit/9d01f7959a7b606b27fd141ffa9b99b35ed6649b) - 修复开关滑块悬停拉伸时两端变形的问题。

- [#575](https://github.com/MoonshotAI/kimi-code-app/pull/575) [`3b09ed0`](https://github.com/MoonshotAI/kimi-code-app/commit/3b09ed09de30054a39902875e7331942b484adf1) - 修复鼠标未移动时 tooltip 无故弹出的问题。

- [#559](https://github.com/MoonshotAI/kimi-code-app/pull/559) [`80fb495`](https://github.com/MoonshotAI/kimi-code-app/commit/80fb495e39ba66420427f492331df744c691de34) - ⌘W（Windows/Linux 为 Ctrl+W）不再直接关闭窗口：先关闭当前会话页面回到新建会话页，再按一次才关闭窗口，可在设置 → 快捷键中改绑。

- [#532](https://github.com/MoonshotAI/kimi-code-app/pull/532) [`02676c9`](https://github.com/MoonshotAI/kimi-code-app/commit/02676c98e103ff2110ddb1b3452f4429a5a63244) - Composer 现以可排序的媒体栏集中预览图片和视频，支持按需在正文中提及，并在排队和发送后保留预览。

## 0.0.25

### 新功能

- 新增 tower 多智能体协作模式（实验），/tower 或加号菜单开启。
- 新增划词标注：选中消息、预览、diff 或终端的文字，可添加评论或引用到对话。

### 优化

- 三档权限模式更名为「始终询问 / 必要时询问 / 完全自动」，描述文案同步更新。
- Esc 不再关闭右侧详情面板。
- 优化 Bash 命令在右侧面板的样式交互。

### 修复

- 修复文件改动预览中增删行统计不准确、可能凭空出现的问题。
- 修复后台 Agent 的消息卡片误显示运行中指示的问题。
- 修复设置中默认思考强度无法设为最高档（Max）的问题。

## 0.0.24

### Patch Changes

- [#498](https://github.com/MoonshotAI/kimi-code-app/pull/498) [`6277463`](https://github.com/MoonshotAI/kimi-code-app/commit/6277463e85183d965aa6d96abc02ffa05bb4773e) - 内置 Kimi Code 更新至 main 最新 commit a23ff5635。

- [#472](https://github.com/MoonshotAI/kimi-code-app/pull/472) [`60ff93f`](https://github.com/MoonshotAI/kimi-code-app/commit/60ff93f9cbcf125fa5181fe4c5481a181a10847b) - 升级内置 Kimi Code 到 0.39.1，修复权限模式在不同会话间互相影响、工作区较多时启动长时间卡在连接中等多项问题。

- [#468](https://github.com/MoonshotAI/kimi-code-app/pull/468) [`02620fa`](https://github.com/MoonshotAI/kimi-code-app/commit/02620fa7772bc207bc3127996aa0b4db1ae0e4d3) - 修复自动压缩后新内容不显示（分隔线后一直「请求中…」）：压缩点之后的输出现在渲染在分隔线下方。

- [#446](https://github.com/MoonshotAI/kimi-code-app/pull/446) [`94fdd4b`](https://github.com/MoonshotAI/kimi-code-app/commit/94fdd4b3fb7eeeced083ad0fa321e05162c53e02) - 连接中的启动页现在显示当前加载阶段，连接失败时显示原因。

- [#458](https://github.com/MoonshotAI/kimi-code-app/pull/458) [`4fc48bf`](https://github.com/MoonshotAI/kimi-code-app/commit/4fc48bfdc905f6ad49350f9b08d6dc29d268f891) - 移除了侧栏长按 logo 打开的设计系统文档页。

- [#466](https://github.com/MoonshotAI/kimi-code-app/pull/466) [`7931c93`](https://github.com/MoonshotAI/kimi-code-app/commit/7931c93f92b0d7d2ea13a797276c626d2351c994) - 修复排队或插队发送的消息开始运行后，按 Esc 会被意外撤回的问题。

- [#482](https://github.com/MoonshotAI/kimi-code-app/pull/482) [`6417476`](https://github.com/MoonshotAI/kimi-code-app/commit/6417476efbfa55aa2604d42bf594e218f1c55131) - 在预览右侧边栏文件变动时显示刷新按钮。

- [#428](https://github.com/MoonshotAI/kimi-code-app/pull/428) [`050ceb6`](https://github.com/MoonshotAI/kimi-code-app/commit/050ceb6d4d255a3ea09ae5122f6187a8cb44d2e5) - 修复发送文件后自己的消息气泡里露出附件服务端说明原文的问题。

- [#478](https://github.com/MoonshotAI/kimi-code-app/pull/478) [`c443461`](https://github.com/MoonshotAI/kimi-code-app/commit/c443461fea05ca341b4f0b4c059b6e5c7243d9be) - 修复 Composer 附件提示中内容未对齐的问题。

- [#445](https://github.com/MoonshotAI/kimi-code-app/pull/445) [`07c23ac`](https://github.com/MoonshotAI/kimi-code-app/commit/07c23acd142545c928e6e7088020eda8640199dc) - 修复 Agent 运行中用 Ctrl+S 发送的消息在刷新页面后消失的问题。

- [#486](https://github.com/MoonshotAI/kimi-code-app/pull/486) [`d13daf1`](https://github.com/MoonshotAI/kimi-code-app/commit/d13daf13432ae5da31fcaa87b26e1e1bf563b179) - 修复中途追加消息后会话偶尔一直显示「工作中」的问题。

- [#442](https://github.com/MoonshotAI/kimi-code-app/pull/442) [`9dd9a78`](https://github.com/MoonshotAI/kimi-code-app/commit/9dd9a78c59c7c21228ace6c9faeabec081b4e9c0) - 修复开启目标或计划模式后中文输入法首个拼音字母被输入为英文的问题。

- [#464](https://github.com/MoonshotAI/kimi-code-app/pull/464) [`65e9410`](https://github.com/MoonshotAI/kimi-code-app/commit/65e941076aba850cbfa2b6f5524ee8bb3e9987e7) - 修复会话偶尔一直显示「工作中」、实际早已回复完成的问题。

- [#425](https://github.com/MoonshotAI/kimi-code-app/pull/425) [`f03174a`](https://github.com/MoonshotAI/kimi-code-app/commit/f03174a8ef50c9c86ad91d7f0ac5cc3acea2a00e) - @ 文件菜单中按 Tab 键可把高亮候选项的名称补全到输入中，菜单保持打开继续过滤。

- [#423](https://github.com/MoonshotAI/kimi-code-app/pull/423) [`9ff0862`](https://github.com/MoonshotAI/kimi-code-app/commit/9ff086226b961eb5a70252a345cf945e8b5c202f) - 支持在一条消息中同时激活多个技能。

- [#453](https://github.com/MoonshotAI/kimi-code-app/pull/453) [`4c98cd4`](https://github.com/MoonshotAI/kimi-code-app/commit/4c98cd499b9f8e513532a01febffc6b35856a630) - 后台任务通知卡的来源行改为「由后台发送 · bash」，卡片内文重组为一行「状态：任务描述」。

- [#484](https://github.com/MoonshotAI/kimi-code-app/pull/484) [`6c1bacb`](https://github.com/MoonshotAI/kimi-code-app/commit/6c1bacb86fbca9c4c4b46ee0d1e1a34ad3c34f0b) - 后台任务通知卡的来源行改为「由后台发送（Bash）/（Agent）」。

- [#424](https://github.com/MoonshotAI/kimi-code-app/pull/424) [`c6f7dbf`](https://github.com/MoonshotAI/kimi-code-app/commit/c6f7dbf676bb2253a20ab8eff894feb8e8272887) - 快速连续输入 @ 文件名时及时取消过期搜索，减少后台占用。

- [#450](https://github.com/MoonshotAI/kimi-code-app/pull/450) [`4fcb388`](https://github.com/MoonshotAI/kimi-code-app/commit/4fcb3884daa17fd7eff995544f8f563fba17d783) - 修复消息里手打的 > 引用块被误显示为引用标注的问题，现在按普通文本显示。

- [#479](https://github.com/MoonshotAI/kimi-code-app/pull/479) [`b148ad5`](https://github.com/MoonshotAI/kimi-code-app/commit/b148ad57808e531b6d9c5fa3d57db99c8139fd08) - 修复 macOS 上 ⌘H 无法隐藏应用及系统原生应用菜单项缺失的问题。

- [#467](https://github.com/MoonshotAI/kimi-code-app/pull/467) [`b12cde8`](https://github.com/MoonshotAI/kimi-code-app/commit/b12cde85c7a8fb4d016284012e8611115cc80d05) - 优化右侧边栏文件打开方式。

- [#460](https://github.com/MoonshotAI/kimi-code-app/pull/460) [`bf76f31`](https://github.com/MoonshotAI/kimi-code-app/commit/bf76f314fedf2b7db666a8e3dd0cc8e1d61e615b) - 修复发送被服务器拒绝时可能不显示任何失败提示的问题。

- [#422](https://github.com/MoonshotAI/kimi-code-app/pull/422) [`060b744`](https://github.com/MoonshotAI/kimi-code-app/commit/060b744733abee26e87795f89ed9fbae81dd2432) - 从斜杠菜单选择技能时插入与 @ 菜单一致的技能标签。

- [#496](https://github.com/MoonshotAI/kimi-code-app/pull/496) [`af64e02`](https://github.com/MoonshotAI/kimi-code-app/commit/af64e021909a5e4f82b9e510ed616f5a4717b3a4) - 修复 steer 消息导致文件修改汇总卡片提前显示的问题。

- [#465](https://github.com/MoonshotAI/kimi-code-app/pull/465) [`acc3530`](https://github.com/MoonshotAI/kimi-code-app/commit/acc3530db1e95b13ef550e21a0c804a167bc9d1a) - 修复压缩后上下文用量圆环不刷新的问题，会话用量改为随 transcript 元数据实时更新。

- [#485](https://github.com/MoonshotAI/kimi-code-app/pull/485) [`21076c9`](https://github.com/MoonshotAI/kimi-code-app/commit/21076c9a858d8a25eda5c2b716c640cfa8e4161d) - Web 版设置新增「插件」面板，可浏览插件市场并安装、启停、移除插件。

## 0.0.22

### Patch Changes

- [#438](https://github.com/MoonshotAI/kimi-code-app/pull/438) [`c3e7e59`](https://github.com/MoonshotAI/kimi-code-app/commit/c3e7e59f59d82fceaf0f45624ff496fe9f3d021b) - 修复执行命令时工具行高度明显大于其他工具行的问题。

- [#429](https://github.com/MoonshotAI/kimi-code-app/pull/429) [`a7e0202`](https://github.com/MoonshotAI/kimi-code-app/commit/a7e020294e28957d82b14d477870a47f18665523) - 修复在空输入框点击占位文字后，输入法（及键盘）首个字符被静默吞掉的问题。

- [#383](https://github.com/MoonshotAI/kimi-code-app/pull/383) [`0c9d15b`](https://github.com/MoonshotAI/kimi-code-app/commit/0c9d15ba92fa7be935ed2509c5721004864ab11f) - 优化权限模式状态管理

- [#436](https://github.com/MoonshotAI/kimi-code-app/pull/436) [`2139742`](https://github.com/MoonshotAI/kimi-code-app/commit/2139742c91c097a1e26cec7044970067a7e3d736) - 修复图片和视频附件预览浮窗闪烁及交互异常的问题。

- [#432](https://github.com/MoonshotAI/kimi-code-app/pull/432) [`fb9d803`](https://github.com/MoonshotAI/kimi-code-app/commit/fb9d8038f40f2f3763c653bed9e67c88ba288d90) - 修复新建会话中附件上传完成后仍显示正在上传的问题。

- [#439](https://github.com/MoonshotAI/kimi-code-app/pull/439) [`6f8f60f`](https://github.com/MoonshotAI/kimi-code-app/commit/6f8f60ffe48f042a4464a43d03bfd08aff591317) - 修复空输入框点击占位提示后，首个键盘或输入法字符可能被吞掉的问题。

- [#420](https://github.com/MoonshotAI/kimi-code-app/pull/420) [`8eedeff`](https://github.com/MoonshotAI/kimi-code-app/commit/8eedeff72423c4bc04305804d87ed2669fae23a8) - 优化右侧边栏交互。

- [#433](https://github.com/MoonshotAI/kimi-code-app/pull/433) [`4c55a50`](https://github.com/MoonshotAI/kimi-code-app/commit/4c55a50c08988066a14b4a0891bed74200323124) - 修复工作区数量很多时启动长时间卡在「连接中」的问题。

## 0.0.21

### Patch Changes

- [#404](https://github.com/MoonshotAI/kimi-code-app/pull/404) [`a2cde90`](https://github.com/MoonshotAI/kimi-code-app/commit/a2cde9083540721c66d18111a246f7238f35faee) - 添加工作区时兼容带引号的路径（如 Windows「复制为路径」）。

- [#284](https://github.com/MoonshotAI/kimi-code-app/pull/284) [`54df746`](https://github.com/MoonshotAI/kimi-code-app/commit/54df746a323776a9206121a6c200c276a2afc329) - 优化右侧面板中的 subagent 交互。

- [#333](https://github.com/MoonshotAI/kimi-code-app/pull/333) [`557fa6a`](https://github.com/MoonshotAI/kimi-code-app/commit/557fa6aa7360d3b381a2223ed31a61b4e3e6baa2) - 修复切换会话后输入框里还没传完的图片丢失的问题。

- [#372](https://github.com/MoonshotAI/kimi-code-app/pull/372) [`2f13c07`](https://github.com/MoonshotAI/kimi-code-app/commit/2f13c07bb4683455fc158813dff8268bfb108db7) - 设置里的加油包余额一栏改为只显示余额，不再显示总额分母。

- [#421](https://github.com/MoonshotAI/kimi-code-app/pull/421) [`10e8d2e`](https://github.com/MoonshotAI/kimi-code-app/commit/10e8d2e462a08dce0645f3f376bbbd2a66c9026d) - 升级内置 Kimi Code 到 0.39.0，支持实验性远程控制，并修复会话归档、中断会话恢复崩溃等多项问题。

- [#377](https://github.com/MoonshotAI/kimi-code-app/pull/377) [`f0448ec`](https://github.com/MoonshotAI/kimi-code-app/commit/f0448ec81559f53d913fda5ec6468bea3a6e8d58) - Kimi Code Canary 的更新改为应用内一键增量更新：只下载变化的部分（通常十几 MB），下完一键重启安装，不再需要手动下载安装包。

- [#397](https://github.com/MoonshotAI/kimi-code-app/pull/397) [`1821f9a`](https://github.com/MoonshotAI/kimi-code-app/commit/1821f9ab4631ebcdfebccf2ec61ac5e5f97a49b1) - Canary 支持从正式版导入界面设置（置顶、外观等 localStorage 偏好），在 debug 菜单中使用。

- [#283](https://github.com/MoonshotAI/kimi-code-app/pull/283) [`070ec2c`](https://github.com/MoonshotAI/kimi-code-app/commit/070ec2c64126f568f42f8547f6e071d3c86e7d4c) - 会话头部的终端与右侧面板开关固定在最右侧同一位置，窗口变窄时自动隐藏分支与 PR 信息。

- [#364](https://github.com/MoonshotAI/kimi-code-app/pull/364) [`aa73baa`](https://github.com/MoonshotAI/kimi-code-app/commit/aa73baa1b237c5d72eac37a65edd8382bfb61b04) - 优化代码块交互与显示。

- [#364](https://github.com/MoonshotAI/kimi-code-app/pull/364) [`aa73baa`](https://github.com/MoonshotAI/kimi-code-app/commit/aa73baa1b237c5d72eac37a65edd8382bfb61b04) - 优化输入框交互。

- [#368](https://github.com/MoonshotAI/kimi-code-app/pull/368) [`9a4d500`](https://github.com/MoonshotAI/kimi-code-app/commit/9a4d50046fafd0d5b0de5bdf443367b7c7e37757) - debug 入口的标识改为显示当前分支名（如 main），点开还能看到版本号、commit 和精确构建时间。

- [#364](https://github.com/MoonshotAI/kimi-code-app/pull/364) [`aa73baa`](https://github.com/MoonshotAI/kimi-code-app/commit/aa73baa1b237c5d72eac37a65edd8382bfb61b04) - 优化桌面端交互体验。

- [#364](https://github.com/MoonshotAI/kimi-code-app/pull/364) [`aa73baa`](https://github.com/MoonshotAI/kimi-code-app/commit/aa73baa1b237c5d72eac37a65edd8382bfb61b04) - 修复反复切换会话或反复开关右侧面板后内存占用持续增长的问题。

- [#406](https://github.com/MoonshotAI/kimi-code-app/pull/406) [`b8a9f74`](https://github.com/MoonshotAI/kimi-code-app/commit/b8a9f748f231521eec1d5ebef7cd9ccb968328da) - 修复侧边栏多 Tab 或全屏切换时，划词评论输入框位置错乱或意外消失的问题。

- [#406](https://github.com/MoonshotAI/kimi-code-app/pull/406) [`b8a9f74`](https://github.com/MoonshotAI/kimi-code-app/commit/b8a9f748f231521eec1d5ebef7cd9ccb968328da) - 修复侧聊中划词引用后继续输入的文字在发送后错误显示为引用评论的问题。

- [#419](https://github.com/MoonshotAI/kimi-code-app/pull/419) [`758f458`](https://github.com/MoonshotAI/kimi-code-app/commit/758f4587d10e28de8ac04678df8e379ca0f10387) - 暂时下线划词标注功能，选择文本不再弹出评论或添加到对话的气泡。

- [#358](https://github.com/MoonshotAI/kimi-code-app/pull/358) [`dbba312`](https://github.com/MoonshotAI/kimi-code-app/commit/dbba312abdd394f8a9af82a140b39f2b52916c57) - 新增 Kimi Code Canary 内测版（黄色图标，与正式版并存安装），侧栏会提示有新的内测构建并可一键下载，设置页可手动检查更新或触发新构建，还可在其中直接预览任意 PR 或分支的界面。

- [#381](https://github.com/MoonshotAI/kimi-code-app/pull/381) [`13de9e3`](https://github.com/MoonshotAI/kimi-code-app/commit/13de9e3ecea6db31e4c8031cb49b78ff84e78a00) - 图片和视频也可以像文件一样直接拖进输入框变成附件发送，悬停可预览和全屏查看，还能实时看到上传进度。

- [#366](https://github.com/MoonshotAI/kimi-code-app/pull/366) [`7e38870`](https://github.com/MoonshotAI/kimi-code-app/commit/7e388705893c39c473ef245c4bda9b0c3c5f60b2) - 设置 → 高级新增两个折叠开关：消息自动折叠（默认关闭）和工具调用汇总（默认开启）。

- [#411](https://github.com/MoonshotAI/kimi-code-app/pull/411) [`b346da9`](https://github.com/MoonshotAI/kimi-code-app/commit/b346da9bb20935c7a539f6ab3dcba853e13d095d) - 在授权页取消登录时显示明确的已取消状态，不再卡在等待页或误报连接断开。

- [#384](https://github.com/MoonshotAI/kimi-code-app/pull/384) [`46aa7dd`](https://github.com/MoonshotAI/kimi-code-app/commit/46aa7dd1fc16d524490390ec5fe3dab03a0fb9a3) - PR 预览时，窗口左上角的 debug pill 会显示正在预览的分支或 PR。

- [#378](https://github.com/MoonshotAI/kimi-code-app/pull/378) [`05e1780`](https://github.com/MoonshotAI/kimi-code-app/commit/05e1780188016f9d41ce6afad9644f2e4248f9ad) - PR 预览改为在独立窗口中打开，不再替换当前窗口的内容。

- [#403](https://github.com/MoonshotAI/kimi-code-app/pull/403) [`3c43ae0`](https://github.com/MoonshotAI/kimi-code-app/commit/3c43ae00cba5c7405823de599b61c60f6e1c5e6a) - 修复问题卡片选项字段（多选、Other 标签与描述）丢失的问题

- [#400](https://github.com/MoonshotAI/kimi-code-app/pull/400) [`1bba6e5`](https://github.com/MoonshotAI/kimi-code-app/commit/1bba6e531c1e3032249efb7c173d05f89f97c8f9) - 划词标注：操作弹窗跟随指针显示，多个标注可在同一行排列，悬停详情卡片中引用和评论可分开复制。

- [#418](https://github.com/MoonshotAI/kimi-code-app/pull/418) [`79f6a8a`](https://github.com/MoonshotAI/kimi-code-app/commit/79f6a8a911c037c2bcc29d628e351aebc3ecc29d) - 划词引用标注的蓝色与链接颜色统一，引用和评论之间改用间隔号分隔。

- [#386](https://github.com/MoonshotAI/kimi-code-app/pull/386) [`f1c73b9`](https://github.com/MoonshotAI/kimi-code-app/commit/f1c73b90d9242facf0a5eacec240c7c1785855a5) - 发出的消息里大段引用折叠为引用 chip：评论和引用合并为一个整体显示（与输入框一致），悬停即可查看完整引用和评论。

- [#408](https://github.com/MoonshotAI/kimi-code-app/pull/408) [`e588360`](https://github.com/MoonshotAI/kimi-code-app/commit/e58836035df8754adb336bcd9c8cc3c63b17a7d7) - 划词标注的引用标签改版：更精致的浅蓝小胶囊，评论以蓝色显示，字号略小、留白更舒展。

- [#416](https://github.com/MoonshotAI/kimi-code-app/pull/416) [`c51a572`](https://github.com/MoonshotAI/kimi-code-app/commit/c51a572b1bd88cb27a0854dbf196fda30b919a8f) - 划词引用标注改为无底色的蓝色文字样式，与文件提及样式统一。

- [#386](https://github.com/MoonshotAI/kimi-code-app/pull/386) [`f1c73b9`](https://github.com/MoonshotAI/kimi-code-app/commit/f1c73b90d9242facf0a5eacec240c7c1785855a5) - 从文件预览划词标注时，引用会附带文件路径和行号来源，方便模型定位出处。

- [#416](https://github.com/MoonshotAI/kimi-code-app/pull/416) [`c51a572`](https://github.com/MoonshotAI/kimi-code-app/commit/c51a572b1bd88cb27a0854dbf196fda30b919a8f) - 去掉划词菜单里的「添加到侧聊」入口，划词只保留评论与添加到对话。

- [#283](https://github.com/MoonshotAI/kimi-code-app/pull/283) [`070ec2c`](https://github.com/MoonshotAI/kimi-code-app/commit/070ec2c64126f568f42f8547f6e071d3c86e7d4c) - 优化右侧边栏，改为多标签页形式。

- [#373](https://github.com/MoonshotAI/kimi-code-app/pull/373) [`175c9a2`](https://github.com/MoonshotAI/kimi-code-app/commit/175c9a21a468bca78ca09cfbf6eefc3683836d42) - 划词操作气泡默认显示在选区下方（下方空间不足时才翻到上方），操作更顺手。

- [#364](https://github.com/MoonshotAI/kimi-code-app/pull/364) [`aa73baa`](https://github.com/MoonshotAI/kimi-code-app/commit/aa73baa1b237c5d72eac37a65edd8382bfb61b04) - 新增划选内容并添加到当前对话或侧聊的功能。

- [#352](https://github.com/MoonshotAI/kimi-code-app/pull/352) [`8de46e9`](https://github.com/MoonshotAI/kimi-code-app/commit/8de46e91bb59391d535f11fb297bc7a41db7aa8f) - 新会话现在会遵循 Settings 里配置的默认思考档位，不再总是回退到模型目录的默认值。

- [#389](https://github.com/MoonshotAI/kimi-code-app/pull/389) [`ecb681c`](https://github.com/MoonshotAI/kimi-code-app/commit/ecb681cebaf4ee4095e9d44673fd91bf5de17bb5) - 修复点击侧边栏会话后，其时间被错误刷新成“刚刚”并跳到列表顶部的问题。

- [#349](https://github.com/MoonshotAI/kimi-code-app/pull/349) [`ff3e73b`](https://github.com/MoonshotAI/kimi-code-app/commit/ff3e73b79e3ca56eb1be9b0b66037e13ac4a14a2) - 设置里的"默认思考"从单一开关改为分档控件：当默认模型支持思考档位（如 low/high/max）时可直接选择具体档位，不再只能开/关。

- [#363](https://github.com/MoonshotAI/kimi-code-app/pull/363) [`643f94d`](https://github.com/MoonshotAI/kimi-code-app/commit/643f94d57bc8871074bd1766a522a70a297358d3) - 修复侧聊在上一轮完成与新一轮发送交错时偶发提前结束或串入旧输出的问题。

- [#361](https://github.com/MoonshotAI/kimi-code-app/pull/361) [`254369a`](https://github.com/MoonshotAI/kimi-code-app/commit/254369a4ad47fef315b5c804033876de111bdf67) - 修复侧聊偶发卡死在“发送中”以及回复内容重复的问题。

- [#398](https://github.com/MoonshotAI/kimi-code-app/pull/398) [`b18bb79`](https://github.com/MoonshotAI/kimi-code-app/commit/b18bb799187f1481fc48585d0b3ced420289cf45) - 修复直接发送无参数的 skill 斜杠命令（如 /update-config）时，气泡在 skill 名后面重复显示原始命令文本的问题（该文本也曾被一并当作 skill 参数发给模型）。

- [#361](https://github.com/MoonshotAI/kimi-code-app/pull/361) [`254369a`](https://github.com/MoonshotAI/kimi-code-app/commit/254369a4ad47fef315b5c804033876de111bdf67) - 修复技能还在执行时队列里的下一条消息被提前发出的问题。

- [#403](https://github.com/MoonshotAI/kimi-code-app/pull/403) [`3c43ae0`](https://github.com/MoonshotAI/kimi-code-app/commit/3c43ae00cba5c7405823de599b61c60f6e1c5e6a) - 修复 steer 消息在聊天中不显示的问题

- [#407](https://github.com/MoonshotAI/kimi-code-app/pull/407) [`113e274`](https://github.com/MoonshotAI/kimi-code-app/commit/113e2744d548ca027b85e5d433b371e6c37c05b0) - 修复 steer 消息在生成期间重复显示或丢失的问题

- [#417](https://github.com/MoonshotAI/kimi-code-app/pull/417) [`3a4f824`](https://github.com/MoonshotAI/kimi-code-app/commit/3a4f824afd19061b16a5e17f1a0842720db2aa68) - 修复 steer 消息无法撤回、且导致更早消息撤回时少撤一轮的问题。

- [#401](https://github.com/MoonshotAI/kimi-code-app/pull/401) [`a87ccaf`](https://github.com/MoonshotAI/kimi-code-app/commit/a87ccaf8b13b89e6fdf01dc5e1e39446f6788d0a) - 支持将正在运行的前台 Bash 命令和子代理转为后台任务，点击运行中卡片上的「转为后台」按钮即可。

- [#361](https://github.com/MoonshotAI/kimi-code-app/pull/361) [`254369a`](https://github.com/MoonshotAI/kimi-code-app/commit/254369a4ad47fef315b5c804033876de111bdf67) - 修复前台子代理的任务被错误标记为后台运行的问题。

- [#380](https://github.com/MoonshotAI/kimi-code-app/pull/380) [`8d829ab`](https://github.com/MoonshotAI/kimi-code-app/commit/8d829ab895a0be1ede90db9aaa02081412e2c249) - 思考时长改为从首个可见思考内容起算，不再把模型排队与首 token 等待计入

- [#405](https://github.com/MoonshotAI/kimi-code-app/pull/405) [`40630dd`](https://github.com/MoonshotAI/kimi-code-app/commit/40630ddb43e2b827b4605be037bc69e3bccff7c3) - 修复弹窗突然出现或窗口切回前台时，光标处无故弹出工具提示的问题。

- [#365](https://github.com/MoonshotAI/kimi-code-app/pull/365) [`7401c92`](https://github.com/MoonshotAI/kimi-code-app/commit/7401c92c31cc8119adceec3ab99db8df1855fe21) - 修复历史分页与内容刷新同时发生时偶发消息状态被旧数据覆盖的问题。

- [#364](https://github.com/MoonshotAI/kimi-code-app/pull/364) [`aa73baa`](https://github.com/MoonshotAI/kimi-code-app/commit/aa73baa1b237c5d72eac37a65edd8382bfb61b04) - 修复切换会话或断线重连后消息重复、丢失及会话状态未及时更新的问题。

- [#361](https://github.com/MoonshotAI/kimi-code-app/pull/361) [`254369a`](https://github.com/MoonshotAI/kimi-code-app/commit/254369a4ad47fef315b5c804033876de111bdf67) - 修复快速切换会话后偶发消息状态过期、历史或侧聊内容重复的问题。

- [#402](https://github.com/MoonshotAI/kimi-code-app/pull/402) [`fb00ace`](https://github.com/MoonshotAI/kimi-code-app/commit/fb00ace929798f61839d91f7d9c86a99c369db52) - 撤回编辑支持撤回到任意一条用户消息。

- [#364](https://github.com/MoonshotAI/kimi-code-app/pull/364) [`aa73baa`](https://github.com/MoonshotAI/kimi-code-app/commit/aa73baa1b237c5d72eac37a65edd8382bfb61b04) - 优化 Web 移动端交互。

## 0.0.20

### Patch Changes

- [#275](https://github.com/MoonshotAI/kimi-code-app/pull/275) [`fcd48d4`](https://github.com/MoonshotAI/kimi-code-app/commit/fcd48d438d71f05b92e6072a111e379dadf5157b) - 消息流里的子代理卡片现在会标注「前台」或「后台」。

- [#277](https://github.com/MoonshotAI/kimi-code-app/pull/277) [`2eaf627`](https://github.com/MoonshotAI/kimi-code-app/commit/2eaf6275fcd5b578be0dac499aa8c24639c0961d) - 修复输入框工具条在窗口很窄时按钮互相挤压遮挡的问题。

- [#268](https://github.com/MoonshotAI/kimi-code-app/pull/268) [`89a7946`](https://github.com/MoonshotAI/kimi-code-app/commit/89a79466c3a881fa5f77b3e6603fabffd7a4b0ae) - 设置里的服务端版本和服务器地址旁边新增复制按钮，一键复制对应信息。

- [#280](https://github.com/MoonshotAI/kimi-code-app/pull/280) [`afae048`](https://github.com/MoonshotAI/kimi-code-app/commit/afae048dad06d5c32536183a88f0e12350ff2861) - 修复归档最后一个会话后工作区从侧边栏消失的问题。

- [#292](https://github.com/MoonshotAI/kimi-code-app/pull/292) [`b6af878`](https://github.com/MoonshotAI/kimi-code-app/commit/b6af8789d71ec04502da0331ce6a9591e28db871) - 修复打开下拉菜单后按钮的悬停提示仍停留在菜单上方的问题。

- [#263](https://github.com/MoonshotAI/kimi-code-app/pull/263) [`86b67a6`](https://github.com/MoonshotAI/kimi-code-app/commit/86b67a6b2cc358729dcd1119518b485d0798dbdb) - 修复工作空间主页模型选择菜单显示不全的问题。

- [#298](https://github.com/MoonshotAI/kimi-code-app/pull/298) [`5ef5e67`](https://github.com/MoonshotAI/kimi-code-app/commit/5ef5e6733becdbaa990ff00f1319b3eb67fb77f6) - 修复搜索弹窗里工作区分组标题显示为未翻译文本的问题。

- [#269](https://github.com/MoonshotAI/kimi-code-app/pull/269) [`323fc9f`](https://github.com/MoonshotAI/kimi-code-app/commit/323fc9f520beeda60cc34bd3b2cbf8a871b73f06) - 修复设置对话框里的下拉选择列表会被滚动区域截断、展开时背后内容仍在滚动的问题。

- [#263](https://github.com/MoonshotAI/kimi-code-app/pull/263) [`86b67a6`](https://github.com/MoonshotAI/kimi-code-app/commit/86b67a6b2cc358729dcd1119518b485d0798dbdb) - 修复工作空间主页斜杠命令和 @ 面板显示不全的问题。

- [#267](https://github.com/MoonshotAI/kimi-code-app/pull/267) [`90e7cdf`](https://github.com/MoonshotAI/kimi-code-app/commit/90e7cdffeeededc05a8b29cc9740dfcab3a4596d) - 修复侧边栏用户菜单及套餐用量子菜单里的文字可以被鼠标拖选高亮的问题。

- [#289](https://github.com/MoonshotAI/kimi-code-app/pull/289) [`866bb62`](https://github.com/MoonshotAI/kimi-code-app/commit/866bb62dffef105a685a805cd655cdd4c4206962) - 修复工作区较多时会话列表加载缓慢的问题。

- [#215](https://github.com/MoonshotAI/kimi-code-app/pull/215) [`f0a7f5a`](https://github.com/MoonshotAI/kimi-code-app/commit/f0a7f5a0d97ebcd332977f86f43c3b2bb4dbf112) - 登录选区后自动打开浏览器授权页并重设计授权等待页；应用被授权深链唤起或窗口重新聚焦时立即刷新登录状态，不再等待轮询周期。

- [#266](https://github.com/MoonshotAI/kimi-code-app/pull/266) [`03af189`](https://github.com/MoonshotAI/kimi-code-app/commit/03af18953b4bcbbf7ff78c7b880fafbf35b8b198) - @ 菜单升级：文件与技能候选合并按匹配度排序，文件搜索更快，支持路径片段匹配与命中字符高亮。

- [#295](https://github.com/MoonshotAI/kimi-code-app/pull/295) [`1d0ade7`](https://github.com/MoonshotAI/kimi-code-app/commit/1d0ade75077aa778dc42485f8cae8e617f25245e) - 修复菜单项与菜单边框圆角不同心的问题。

- [#302](https://github.com/MoonshotAI/kimi-code-app/pull/302) [`ad8a98f`](https://github.com/MoonshotAI/kimi-code-app/commit/ad8a98ff10c3f17dbcd6d67d3a3131e5645586e6) - 优化移动端样式。

- [#277](https://github.com/MoonshotAI/kimi-code-app/pull/277) [`2eaf627`](https://github.com/MoonshotAI/kimi-code-app/commit/2eaf6275fcd5b578be0dac499aa8c24639c0961d) - 空间不足时输入框的模型选择器会折叠为图标，悬停仍可查看模型与推理强度。

- [#277](https://github.com/MoonshotAI/kimi-code-app/pull/277) [`2eaf627`](https://github.com/MoonshotAI/kimi-code-app/commit/2eaf6275fcd5b578be0dac499aa8c24639c0961d) - 修复输入框空间充足时权限模式文字被隐藏的问题。

- [#296](https://github.com/MoonshotAI/kimi-code-app/pull/296) [`f6942c0`](https://github.com/MoonshotAI/kimi-code-app/commit/f6942c06d917e13b137d948b1fd1c11605b8fdd0) - 会话右上角「...」菜单新增「置顶」，一键把当前会话固定到侧栏置顶区。

- [#270](https://github.com/MoonshotAI/kimi-code-app/pull/270) [`97421a6`](https://github.com/MoonshotAI/kimi-code-app/commit/97421a6bca51bd6b542d4042bc4636b7105f9188) - 侧边栏置顶会话较多时，可拖动置顶区与会话列表之间的分隔条调整两个区域的高度，置顶区内部滚动时边缘会显示渐隐提示。

- [#299](https://github.com/MoonshotAI/kimi-code-app/pull/299) [`b68e3a4`](https://github.com/MoonshotAI/kimi-code-app/commit/b68e3a450f8d6d67a3fb7d8a8f53a647970d682f) - 优化队列交互。

- [#215](https://github.com/MoonshotAI/kimi-code-app/pull/215) [`f0a7f5a`](https://github.com/MoonshotAI/kimi-code-app/commit/f0a7f5a0d97ebcd332977f86f43c3b2bb4dbf112) - 登录入口新增 kimi.com / kimi.ai 两种 OAuth 登录选项，软件更新与帮助链接的站点随当前登录切换。

- [#288](https://github.com/MoonshotAI/kimi-code-app/pull/288) [`9168642`](https://github.com/MoonshotAI/kimi-code-app/commit/9168642f59978ba13091c51dd11cebb7eed6a0c8) - 修复其他客户端归档会话后，会话列表需要刷新才会移除该会话的问题。

- [#271](https://github.com/MoonshotAI/kimi-code-app/pull/271) [`198881a`](https://github.com/MoonshotAI/kimi-code-app/commit/198881a4299c5dff67d0794a50626fd6c2f09c7f) - 会话右键菜单底部的时间标注为「最后更新」，并收紧了该行间距。

- [#294](https://github.com/MoonshotAI/kimi-code-app/pull/294) [`ce32c1a`](https://github.com/MoonshotAI/kimi-code-app/commit/ce32c1a239a765395afac1412d15dae997ce4d2d) - 修复侧栏「会话」「置顶」标题右侧按钮与会话条目右侧按钮不对齐的问题。

- [#274](https://github.com/MoonshotAI/kimi-code-app/pull/274) [`bb4cb0b`](https://github.com/MoonshotAI/kimi-code-app/commit/bb4cb0b5bdc85533c19ffeb11f10ad493ebd55e9) - 删掉 skill 激活消息上的「已激活技能」卡片。

- [#274](https://github.com/MoonshotAI/kimi-code-app/pull/274) [`bb4cb0b`](https://github.com/MoonshotAI/kimi-code-app/commit/bb4cb0b5bdc85533c19ffeb11f10ad493ebd55e9) - 修复 skill 激活的消息无法撤销重发的问题。

- [#293](https://github.com/MoonshotAI/kimi-code-app/pull/293) [`d92d68b`](https://github.com/MoonshotAI/kimi-code-app/commit/d92d68b3304994196820dc253ba3b68b4e7698db) - 收紧左下角用户菜单及其子菜单的行高与间距，密度与其他菜单一致。

- [#291](https://github.com/MoonshotAI/kimi-code-app/pull/291) [`2556a22`](https://github.com/MoonshotAI/kimi-code-app/commit/2556a223e6e7fda4f4ee94d0388ee5ca409cbbe3) - 等待后台任务的工具调用现在有专属展示，已完成的任务、等待超时和仍在运行的任务数一目了然。

## 0.0.19

### Patch Changes

- [#260](https://github.com/MoonshotAI/kimi-code-app/pull/260) [`824dca3`](https://github.com/MoonshotAI/kimi-code-app/commit/824dca3db83edbd0c81fddd1515a90ddb838cf7c) - 子代理详情面板不再折叠工作过程，并移除回合结尾的时间栏。

- [#265](https://github.com/MoonshotAI/kimi-code-app/pull/265) [`d96494d`](https://github.com/MoonshotAI/kimi-code-app/commit/d96494db0602378cb5f9032c8e1e1230dc06817a) - 设置页新增「实验室」，内含「多标签页侧边栏」开关（默认关闭），开启后侧边栏显示「进行中 / 已完成 / 工作空间」标签页。

## 0.0.18

### Patch Changes

- [#226](https://github.com/MoonshotAI/kimi-code-app/pull/226) [`dfa3d31`](https://github.com/MoonshotAI/kimi-code-app/commit/dfa3d317599aff0d6bcf2cabcc1aae4baac55793) - @ 提及的文件、文件夹和技能显示为带图标的胶囊，输入框和消息气泡中一致；单技能提及发送时直接激活对应技能。

- [#256](https://github.com/MoonshotAI/kimi-code-app/pull/256) [`a7501ef`](https://github.com/MoonshotAI/kimi-code-app/commit/a7501ef6c2e1bed7f4b2b928abf7cba813cf9a22) - 子 Agent 面板更名为「后台 Agent」。

- [#253](https://github.com/MoonshotAI/kimi-code-app/pull/253) [`c81b815`](https://github.com/MoonshotAI/kimi-code-app/commit/c81b8154c23890171d2c992289c2e40a7d40a51c) - 修复 Windows 上"打开方式"菜单点击 Terminal 没有反应的问题。

- [#239](https://github.com/MoonshotAI/kimi-code-app/pull/239) [`a43de83`](https://github.com/MoonshotAI/kimi-code-app/commit/a43de83237935b82fc25adf717de9f0495ab4062) - 修复消息中 YAML frontmatter 被渲染成巨型标题的问题。

- [#250](https://github.com/MoonshotAI/kimi-code-app/pull/250) [`a031f9c`](https://github.com/MoonshotAI/kimi-code-app/commit/a031f9c1e8b35408e918fd307476d41e35ccae36) - 修复消息中 (c)、(tm)、-- 等普通文本被渲染成 ©、™、破折号等符号的问题。

- [#226](https://github.com/MoonshotAI/kimi-code-app/pull/226) [`dfa3d31`](https://github.com/MoonshotAI/kimi-code-app/commit/dfa3d317599aff0d6bcf2cabcc1aae4baac55793) - @ 提及的文件、文件夹和技能在悬停时显示详情气泡：文件和文件夹展示完整路径，技能展示描述并可直接打开技能文件；消息中的技能和文件提及现在可以点击打开；过长的文件名会中间省略显示；悬停时会检测目标文件是否仍存在，已被删除的会以删除线标出。

- [#243](https://github.com/MoonshotAI/kimi-code-app/pull/243) [`59cd03b`](https://github.com/MoonshotAI/kimi-code-app/commit/59cd03bdee368a961542272dedfba416870beeb1) - 修复任务详情面板长标题把状态标签、复制按钮和关闭按钮挤出可视区的问题：标题超长时省略号截断，悬停可查看完整标题。

- [#259](https://github.com/MoonshotAI/kimi-code-app/pull/259) [`d74636c`](https://github.com/MoonshotAI/kimi-code-app/commit/d74636c5edbef3d32572bc0e839113f64582023c) - 修复复制的文件夹粘贴进输入框会报错的问题。

- [#240](https://github.com/MoonshotAI/kimi-code-app/pull/240) [`b90b406`](https://github.com/MoonshotAI/kimi-code-app/commit/b90b406185b416eacf0213ff7e6d26476156a119) - 降低动画功耗：Rive 吉祥物与首页涂鸦在页面隐藏或滚出视口时暂停渲染循环；running 状态圆点的脉冲改为合成器动画；系统开启「减弱动态效果」时无限动画播放一次即停止，不再永久空转。

- [#245](https://github.com/MoonshotAI/kimi-code-app/pull/245) [`1e8983d`](https://github.com/MoonshotAI/kimi-code-app/commit/1e8983ddc0ea407988a044c7cc7f26dab7015c46) - 审批卡的反馈输入框随内容自动增高，写较长的驳回理由更方便。

- [#237](https://github.com/MoonshotAI/kimi-code-app/pull/237) [`8a4c4bc`](https://github.com/MoonshotAI/kimi-code-app/commit/8a4c4bcf12f50eebad4a86274aad043b4192cc42) - 搜索面板支持搜索工作区，点击工作区或会话结果后侧边栏会展开并滚动置顶定位到对应位置。

- [#221](https://github.com/MoonshotAI/kimi-code-app/pull/221) [`1fb57f0`](https://github.com/MoonshotAI/kimi-code-app/commit/1fb57f0ee3c424675d8768dcc70e56f5c953cd9f) - 新增会话批量管理页面。

- [#221](https://github.com/MoonshotAI/kimi-code-app/pull/221) [`1fb57f0`](https://github.com/MoonshotAI/kimi-code-app/commit/1fb57f0ee3c424675d8768dcc70e56f5c953cd9f) - 侧边栏显示「进行中 / 已完成 / 工作空间」标签，可以标记你已完成的任务。

- [#254](https://github.com/MoonshotAI/kimi-code-app/pull/254) [`29ce233`](https://github.com/MoonshotAI/kimi-code-app/commit/29ce233ce1fdbfaa4c81cb8b4d89e1204cd68c71) - 修复手动停止回答后，重启客户端时空回复下方仍显示完成时间的问题。

- [#256](https://github.com/MoonshotAI/kimi-code-app/pull/256) [`a7501ef`](https://github.com/MoonshotAI/kimi-code-app/commit/a7501ef6c2e1bed7f4b2b928abf7cba813cf9a22) - 修复后台子 Agent 任务刚开始运行时无法取消的问题。

- [#256](https://github.com/MoonshotAI/kimi-code-app/pull/256) [`a7501ef`](https://github.com/MoonshotAI/kimi-code-app/commit/a7501ef6c2e1bed7f4b2b928abf7cba813cf9a22) - 修复前台子代理误入子 Agent 面板导致数量不对、完成后仍显示运行中且无法停止的问题。

- [#243](https://github.com/MoonshotAI/kimi-code-app/pull/243) [`59cd03b`](https://github.com/MoonshotAI/kimi-code-app/commit/59cd03bdee368a961542272dedfba416870beeb1) - 任务详情面板的两个复制图标合并为单个按钮加下拉菜单（复制命令 / 复制输出 / 复制全部），支持键盘操作与触屏尺寸。

- [#256](https://github.com/MoonshotAI/kimi-code-app/pull/256) [`a7501ef`](https://github.com/MoonshotAI/kimi-code-app/commit/a7501ef6c2e1bed7f4b2b928abf7cba813cf9a22) - 修复被取消或异常结束的后台任务误显示为已完成的问题。

- [#247](https://github.com/MoonshotAI/kimi-code-app/pull/247) [`eab2517`](https://github.com/MoonshotAI/kimi-code-app/commit/eab251726b2eed8c5a7a5e1ffd0567abcef1cd76) - 更新弹窗的下载进度从进度条改为在按钮上实时显示，标题保持「发现新版本」不变。

- [#242](https://github.com/MoonshotAI/kimi-code-app/pull/242) [`3421273`](https://github.com/MoonshotAI/kimi-code-app/commit/3421273c044918282dddfe7784a0dab4bec72aba) - 浏览器标签页标题默认显示当前工作区目录名，启动时加 `--web-title` 可自定义，方便区分多台机器的实例。

- [#248](https://github.com/MoonshotAI/kimi-code-app/pull/248) [`edab01d`](https://github.com/MoonshotAI/kimi-code-app/commit/edab01da9d4a5d3571c22d85b2069a626164c040) - 修复 Mac 上输入框里按 Ctrl+K 被会话搜索弹窗抢走、无法删除到行尾的问题。

## 0.0.17

### Patch Changes

- [#229](https://github.com/MoonshotAI/kimi-code-app/pull/229) [`fb090fa`](https://github.com/MoonshotAI/kimi-code-app/commit/fb090fa9a755cc9bf8993c067f898082c8d673fd) - AI 回复下方的时间改为显示消息时间，不再显示工作时长。

- [#211](https://github.com/MoonshotAI/kimi-code-app/pull/211) [`51f725f`](https://github.com/MoonshotAI/kimi-code-app/commit/51f725fdef815059ddd868dd661a79ba144f3c40) - 新增实验性的自动生成会话标题功能

- [#218](https://github.com/MoonshotAI/kimi-code-app/pull/218) [`b85fdf3`](https://github.com/MoonshotAI/kimi-code-app/commit/b85fdf35df759dfda2d90db1a6c8fdf87c406745) - 斜杠命令和 @ 文件引用菜单更换新样式：斜杠命令菜单中匹配的片段会加粗高亮；两个菜单的长列表滚动时都有渐隐效果和可拖动的悬浮滚动条。

- [#209](https://github.com/MoonshotAI/kimi-code-app/pull/209) [`dda9935`](https://github.com/MoonshotAI/kimi-code-app/commit/dda9935db80963b380c2a7ec1e5bd6dac63cb62d) - 后台 Bash 面板支持按状态筛选，点击任务可在右侧查看命令与输出。

- [#230](https://github.com/MoonshotAI/kimi-code-app/pull/230) [`ce891bb`](https://github.com/MoonshotAI/kimi-code-app/commit/ce891bb015ad8d82b791e2022d24b3c56ecf5591) - 修复斜杠命令面板在切换会话或输入框失焦后仍然显示的问题。

- [#220](https://github.com/MoonshotAI/kimi-code-app/pull/220) [`c2d2bc3`](https://github.com/MoonshotAI/kimi-code-app/commit/c2d2bc36a2320ac4a00cab60cf04c9a88c4cd954) - 聊天输入框的撤销/重做现在按会话独立保留，切换会话不会丢失。

- [#219](https://github.com/MoonshotAI/kimi-code-app/pull/219) [`a7f0cc9`](https://github.com/MoonshotAI/kimi-code-app/commit/a7f0cc943c528bdf0067597767c8a15ac4221bc8) - 删除模式菜单：计划与目标改为输入区左侧的互斥模式 pill（/plan、/goal 启用，× 退出），Swarm 拆分为独立的工具栏开关。

- [#209](https://github.com/MoonshotAI/kimi-code-app/pull/209) [`dda9935`](https://github.com/MoonshotAI/kimi-code-app/commit/dda9935db80963b380c2a7ec1e5bd6dac63cb62d) - 输入框上方的工作状态胶囊更换为无边框圆角的新样式。

- [#235](https://github.com/MoonshotAI/kimi-code-app/pull/235) [`af7ed8f`](https://github.com/MoonshotAI/kimi-code-app/commit/af7ed8fa03278bbe2f988732b3195649e7a6f2bc) - 插件设置页的浏览器扩展安装提示收为一行，商店入口改为按钮。

- [#222](https://github.com/MoonshotAI/kimi-code-app/pull/222) [`db79803`](https://github.com/MoonshotAI/kimi-code-app/commit/db79803a9c9c0f1cb38c3c88d61612d616ffe365) - 修复行内代码中的 `$` 内容被误渲染为数学公式的问题。

- [#213](https://github.com/MoonshotAI/kimi-code-app/pull/213) [`db76891`](https://github.com/MoonshotAI/kimi-code-app/commit/db7689160bb4eb9edc823372f82b9f576dfc8aa6) - 修复子智能体模型选择列表最后一个模型时思考强度选不到的问题。

- [#223](https://github.com/MoonshotAI/kimi-code-app/pull/223) [`da12e2a`](https://github.com/MoonshotAI/kimi-code-app/commit/da12e2a9d69bd7e87b72537378ee03b7f0b1d699) - 修复复制历史很长的会话时 fork 操作总是超时失败的问题。

- [#219](https://github.com/MoonshotAI/kimi-code-app/pull/219) [`a7f0cc9`](https://github.com/MoonshotAI/kimi-code-app/commit/a7f0cc943c528bdf0067597767c8a15ac4221bc8) - 在斜杠菜单中选择「/goal」会立即在输入框中启用目标标记（可撤销），输入内容后发送即创建目标，不再要求先在命令后补全目标文本。

- [#209](https://github.com/MoonshotAI/kimi-code-app/pull/209) [`dda9935`](https://github.com/MoonshotAI/kimi-code-app/commit/dda9935db80963b380c2a7ec1e5bd6dac63cb62d) - 目标面板的目标与已运行时间移到头部展示，操作改为图标按钮。

- [#233](https://github.com/MoonshotAI/kimi-code-app/pull/233) [`a52cdbc`](https://github.com/MoonshotAI/kimi-code-app/commit/a52cdbcfbab8ba3d9a3f3936671e1d21de95548c) - 修复链接后紧跟中文时中文被错误并入链接、点击后打不开的问题。

- [#219](https://github.com/MoonshotAI/kimi-code-app/pull/219) [`a7f0cc9`](https://github.com/MoonshotAI/kimi-code-app/commit/a7f0cc943c528bdf0067597767c8a15ac4221bc8) - 调整计划模式的启用时机：开启后先作为输入框内的「计划」标记（可随时撤销），发送消息时才真正生效，与目标模式的行为保持一致。

- [#219](https://github.com/MoonshotAI/kimi-code-app/pull/219) [`a7f0cc9`](https://github.com/MoonshotAI/kimi-code-app/commit/a7f0cc943c528bdf0067597767c8a15ac4221bc8) - 新增计划查看面板：点击工作栏的计划条目即可查看完整计划、评审结果与反馈。

- [#217](https://github.com/MoonshotAI/kimi-code-app/pull/217) [`330ab27`](https://github.com/MoonshotAI/kimi-code-app/commit/330ab2725f9c33de4bcab2dc828bf4aa3e26fe68) - 设置新增「插件」页：内置能力（Kimi Computer Use、Kimi WebBridge）带实时安装进度；官方与第三方插件市场支持安装/更新、启用/禁用与移除；支持从 zip 链接、GitHub 仓库或本地路径直接安装自定义插件；本地装载的插件也会在「已安装」区单独展示。

- [#217](https://github.com/MoonshotAI/kimi-code-app/pull/217) [`330ab27`](https://github.com/MoonshotAI/kimi-code-app/commit/330ab2725f9c33de4bcab2dc828bf4aa3e26fe68) - 修复插件设置页已安装的插件偶尔闪现"安装"按钮的问题。

- [#216](https://github.com/MoonshotAI/kimi-code-app/pull/216) [`09bbd11`](https://github.com/MoonshotAI/kimi-code-app/commit/09bbd11f79f0b33285b6cc3bbcbdfb86b6cc5b82) - 导出会话增加明确的完成反馈(web 端为顶部居中提示,与归档样式一致;桌面端以系统保存对话框为确认),并为会话过大导致的导出失败补充明确的提示。

- [#218](https://github.com/MoonshotAI/kimi-code-app/pull/218) [`b85fdf3`](https://github.com/MoonshotAI/kimi-code-app/commit/b85fdf35df759dfda2d90db1a6c8fdf87c406745) - 斜杠命令支持模糊搜索：输入描述文字、拼音或拼音首字母都能找到命令。

- [#209](https://github.com/MoonshotAI/kimi-code-app/pull/209) [`dda9935`](https://github.com/MoonshotAI/kimi-code-app/commit/dda9935db80963b380c2a7ec1e5bd6dac63cb62d) - 子 Agent 面板改为卡片网格布局，支持按状态过滤，默认展示进行中与最近完成的任务。

- [#227](https://github.com/MoonshotAI/kimi-code-app/pull/227) [`acc0738`](https://github.com/MoonshotAI/kimi-code-app/commit/acc07381f3a1d3947aa1b8e28701e708cd83b2c0) - 修复终端输出较多时最后一行被挤出可视区域的问题。

- [#227](https://github.com/MoonshotAI/kimi-code-app/pull/227) [`acc0738`](https://github.com/MoonshotAI/kimi-code-app/commit/acc07381f3a1d3947aa1b8e28701e708cd83b2c0) - 修复终端面板里输出的链接无法点击打开的问题。

- [#223](https://github.com/MoonshotAI/kimi-code-app/pull/223) [`da12e2a`](https://github.com/MoonshotAI/kimi-code-app/commit/da12e2a9d69bd7e87b72537378ee03b7f0b1d699) - 修复请求服务器超时被误报为“无法连接到 Kimi 服务器”的问题。

- [#209](https://github.com/MoonshotAI/kimi-code-app/pull/209) [`dda9935`](https://github.com/MoonshotAI/kimi-code-app/commit/dda9935db80963b380c2a7ec1e5bd6dac63cb62d) - 待办面板改为磨砂卡片样式，新增「当前进度」完成计数。

- [#225](https://github.com/MoonshotAI/kimi-code-app/pull/225) [`72585bf`](https://github.com/MoonshotAI/kimi-code-app/commit/72585bf09d31b8ca66a34ca093df6b91a87d1aca) - 用户菜单及套餐用量浮层的字号和行高调大了一档。

- [#225](https://github.com/MoonshotAI/kimi-code-app/pull/225) [`72585bf`](https://github.com/MoonshotAI/kimi-code-app/commit/72585bf09d31b8ca66a34ca093df6b91a87d1aca) - 用户菜单的「升级」更名为「会员升级」，套餐用量的百分比增加「已使用」标注。

## 0.0.16

### Patch Changes

- [#204](https://github.com/MoonshotAI/kimi-code-app/pull/204) [`c5440b8`](https://github.com/MoonshotAI/kimi-code-app/commit/c5440b863d02f99457f48520c16c609eae73f12b) - 减少长会话中 AI 流式输出时的界面卡顿。

- [#192](https://github.com/MoonshotAI/kimi-code-app/pull/192) [`5a0c0ef`](https://github.com/MoonshotAI/kimi-code-app/commit/5a0c0ef746638f5112573cb9bcdb173580fbb762) - 为没有文字说明的图标按钮补充悬停提示。

- [#200](https://github.com/MoonshotAI/kimi-code-app/pull/200) [`d8790b9`](https://github.com/MoonshotAI/kimi-code-app/commit/d8790b9bc225ab89d8419f45619a8f0449eb2067) - 全屏图片预览四周增加留白，图片不再顶到屏幕边缘。

- [#200](https://github.com/MoonshotAI/kimi-code-app/pull/200) [`d8790b9`](https://github.com/MoonshotAI/kimi-code-app/commit/d8790b9bc225ab89d8419f45619a8f0449eb2067) - 统一图片和视频全屏预览的样式：共用同一个视口右上角的圆形关闭按钮和相同的背景遮罩。

- [#194](https://github.com/MoonshotAI/kimi-code-app/pull/194) [`863da83`](https://github.com/MoonshotAI/kimi-code-app/commit/863da8345795b2fbfd4067a6336e8389362c9173) - 加宽侧边栏可拖拽的最小宽度。

- [#212](https://github.com/MoonshotAI/kimi-code-app/pull/212) [`4707ee6`](https://github.com/MoonshotAI/kimi-code-app/commit/4707ee6c77737f44cd0059b52aff2082f25e264d) - 修复会话内新建 PR 后，会话列表上的 PR 标记不刷新的问题。

- [#212](https://github.com/MoonshotAI/kimi-code-app/pull/212) [`4707ee6`](https://github.com/MoonshotAI/kimi-code-app/commit/4707ee6c77737f44cd0059b52aff2082f25e264d) - 会话列表的 PR 标记改为带背景的小标签样式。

- [#201](https://github.com/MoonshotAI/kimi-code-app/pull/201) [`aa78dac`](https://github.com/MoonshotAI/kimi-code-app/commit/aa78dac9903514f06477cbb0fc5275946d274e44) - 优化侧边栏 session 状态和排序逻辑。

- [#200](https://github.com/MoonshotAI/kimi-code-app/pull/200) [`d8790b9`](https://github.com/MoonshotAI/kimi-code-app/commit/d8790b9bc225ab89d8419f45619a8f0449eb2067) - 查看图片或视频的工具结果现在点击后全屏预览，图片支持缩放。

- [#202](https://github.com/MoonshotAI/kimi-code-app/pull/202) [`2b72850`](https://github.com/MoonshotAI/kimi-code-app/commit/2b728505b03ef293ac052d2e6d5e9fea36c253fb) - 减少窗口长时间运行后的内存和 CPU 占用。

- [#203](https://github.com/MoonshotAI/kimi-code-app/pull/203) [`61ba25b`](https://github.com/MoonshotAI/kimi-code-app/commit/61ba25b278ac7ff7af9808e275749b0276915188) - 减少长会话使用过程中的内存占用和卡顿。

- [#210](https://github.com/MoonshotAI/kimi-code-app/pull/210) [`852d2cc`](https://github.com/MoonshotAI/kimi-code-app/commit/852d2ccb22c46a7d259f05411a2700677996145d) - 按工作区分组视图新增「按最近活动」排序选项，在视图选项菜单中切换；新增工作区默认排到最上面。

## 0.0.15

### Patch Changes

- [#169](https://github.com/MoonshotAI/kimi-code-app/pull/169) [`6fc20c6`](https://github.com/MoonshotAI/kimi-code-app/commit/6fc20c68dd5b47d5ad0c5f3f06b5a15641faa289) - 优化归档会话的交互：归档后列表会自动补上后面的会话。

- [#180](https://github.com/MoonshotAI/kimi-code-app/pull/180) [`db6b8ce`](https://github.com/MoonshotAI/kimi-code-app/commit/db6b8ce1e567a270e0ece15d90642c143ec7be27) - 修复可用模型较多时模型切换菜单超出屏幕、底部选项不可见的问题。

- [#179](https://github.com/MoonshotAI/kimi-code-app/pull/179) [`3568f49`](https://github.com/MoonshotAI/kimi-code-app/commit/3568f49671a02f48f0b7ab13f5e439a3bb38be10) - 支持把文件夹拖入输入框直接插入文件夹路径。

- [#178](https://github.com/MoonshotAI/kimi-code-app/pull/178) [`897e5fd`](https://github.com/MoonshotAI/kimi-code-app/commit/897e5fd24d87de74980c8bea7dd29816feb3f293) - 模型请求失败导致对话中断时，会话内会常驻显示失败卡片并可一键继续。

- [#174](https://github.com/MoonshotAI/kimi-code-app/pull/174) [`1a4dc18`](https://github.com/MoonshotAI/kimi-code-app/commit/1a4dc18ce750cdc4d10e184ee84f9b0c1d3b2a1d) - 修复聊天中代码块没有使用等宽字体、字号偏小的问题。

- [#174](https://github.com/MoonshotAI/kimi-code-app/pull/174) [`1a4dc18`](https://github.com/MoonshotAI/kimi-code-app/commit/1a4dc18ce750cdc4d10e184ee84f9b0c1d3b2a1d) - 修复新会话还未发送消息时 @ 文件提及搜索不到文件的问题。

- [#170](https://github.com/MoonshotAI/kimi-code-app/pull/170) [`413f7ad`](https://github.com/MoonshotAI/kimi-code-app/commit/413f7ad5baf29e74f8bda55b305b7aa450d27437) - 修复侧边栏开合或流式消息结束折叠时「最新消息」按钮误出现的问题。

- [#165](https://github.com/MoonshotAI/kimi-code-app/pull/165) [`739b693`](https://github.com/MoonshotAI/kimi-code-app/commit/739b693110625af5b1703d61c95a6a60612a9953) - 「内部测试」标识从设置菜单里移到侧边栏底部用户名旁边。

- [#172](https://github.com/MoonshotAI/kimi-code-app/pull/172) [`ec74eab`](https://github.com/MoonshotAI/kimi-code-app/commit/ec74eab9ce8c66ec93b350a6abff5f2b9aa2cd6d) - 支持预览工作区外的文件，聊天中提到的任意文件路径都可以点开查看。

- [#168](https://github.com/MoonshotAI/kimi-code-app/pull/168) [`852e549`](https://github.com/MoonshotAI/kimi-code-app/commit/852e5493f5a47b257ebcd605557c0f2e5df487bc) - 会话列表的置顶和归档按钮增加了悬停文字提示。

- [#171](https://github.com/MoonshotAI/kimi-code-app/pull/171) [`d17567e`](https://github.com/MoonshotAI/kimi-code-app/commit/d17567e6217d5da9e8b056f4349646eff4feab1e) - 优化设置页排版。

- [#178](https://github.com/MoonshotAI/kimi-code-app/pull/178) [`897e5fd`](https://github.com/MoonshotAI/kimi-code-app/commit/897e5fd24d87de74980c8bea7dd29816feb3f293) - 侧栏会话的异常标记改为仅在上一轮对话失败时显示，手动终止的会话不再被标记。

- [#183](https://github.com/MoonshotAI/kimi-code-app/pull/183) [`277af5d`](https://github.com/MoonshotAI/kimi-code-app/commit/277af5dd9b07cbab156c913bf0ac06390d4027d1) - 侧栏会话列表新增平铺视图

- [#176](https://github.com/MoonshotAI/kimi-code-app/pull/176) [`8ef34c2`](https://github.com/MoonshotAI/kimi-code-app/commit/8ef34c22aeb0eff374433a9ad5c713992a312f09) - 侧栏滚动时置顶会话和「工作区」标题保持固定，置顶区可折叠。

- [#191](https://github.com/MoonshotAI/kimi-code-app/pull/191) [`4c1f7b5`](https://github.com/MoonshotAI/kimi-code-app/commit/4c1f7b58d88b6754be2c4fb58088f1498a4d91b2) - 修复 Skill 命令与附件一起发送时附件被静默丢弃的问题。

- [#182](https://github.com/MoonshotAI/kimi-code-app/pull/182) [`bfac055`](https://github.com/MoonshotAI/kimi-code-app/commit/bfac05512857f005d8506159eda2a891f94a4865) - 修复新会话页面手动切换思考档位后，发送技能（/skill）命令会使档位被重置回模型默认的问题。

- [#177](https://github.com/MoonshotAI/kimi-code-app/pull/177) [`9c23755`](https://github.com/MoonshotAI/kimi-code-app/commit/9c2375588a8dae75cebe0bb07436efa7b2a541b9) - 修复重命名会话时拼音输入中按回车会直接提交、按 Esc 会直接退出的问题。

- [#188](https://github.com/MoonshotAI/kimi-code-app/pull/188) [`9d67d3c`](https://github.com/MoonshotAI/kimi-code-app/commit/9d67d3ce150d43cbefde4b2f25b1f3829979edf1) - 子代理任务现在显示它使用的模型和思考档位。

- [#177](https://github.com/MoonshotAI/kimi-code-app/pull/177) [`9c23755`](https://github.com/MoonshotAI/kimi-code-app/commit/9c2375588a8dae75cebe0bb07436efa7b2a541b9) - 修复重命名会话或工作区时无法拖选文字、拖动会移动整个列表项的问题。

- [#190](https://github.com/MoonshotAI/kimi-code-app/pull/190) [`4c5d9e7`](https://github.com/MoonshotAI/kimi-code-app/commit/4c5d9e7777a27d6947017aa3e0b7a5f7193dc063) - 修复文件变更总结卡片"收起"按钮箭头方向错误的问题。

- [#178](https://github.com/MoonshotAI/kimi-code-app/pull/178) [`897e5fd`](https://github.com/MoonshotAI/kimi-code-app/commit/897e5fd24d87de74980c8bea7dd29816feb3f293) - 模型请求失败后的自动重试期间，工作状态会显示重试进度（第几次/共几次），不再像无响应。

- [#175](https://github.com/MoonshotAI/kimi-code-app/pull/175) [`d445135`](https://github.com/MoonshotAI/kimi-code-app/commit/d44513598868420cdfd8bde5d630cd5368ee082a) - 修复 Windows 上同一个文件夹因路径写法不同（大小写、斜杠方向）被显示成多个工作区的问题。

- [#181](https://github.com/MoonshotAI/kimi-code-app/pull/181) [`278c8f4`](https://github.com/MoonshotAI/kimi-code-app/commit/278c8f4d72d984e26bc9cc34f92b36aab5be4b4e) - 修复计划审批弹窗展开后，后台任务和待办入口被顶到窗口顶部的问题。

- [#175](https://github.com/MoonshotAI/kimi-code-app/pull/175) [`d445135`](https://github.com/MoonshotAI/kimi-code-app/commit/d44513598868420cdfd8bde5d630cd5368ee082a) - 添加工作区对话框不再显示 git 标记，移动端工作区列表不再显示分支。

## 0.0.14

### Patch Changes

- [#164](https://github.com/MoonshotAI/kimi-code-app/pull/164) [`5272a23`](https://github.com/MoonshotAI/kimi-code-app/commit/5272a23f59bc23bef87b2448e212c16e18121b5f) - 优化会话归档交互。

- [#156](https://github.com/MoonshotAI/kimi-code-app/pull/156) [`6e1c9da`](https://github.com/MoonshotAI/kimi-code-app/commit/6e1c9da713b52d7ed862c821096412fa204418fa) - 网页授权登录完成后，支持一键唤起桌面端。

- [#158](https://github.com/MoonshotAI/kimi-code-app/pull/158) [`54cf068`](https://github.com/MoonshotAI/kimi-code-app/commit/54cf068ebaf7213799c0e40a64c8ccecd3b14c5d) - 修复复制会话 ID 后菜单项出现对号图标的问题。

- [#160](https://github.com/MoonshotAI/kimi-code-app/pull/160) [`0c9a22f`](https://github.com/MoonshotAI/kimi-code-app/commit/0c9a22fd1bdf3d55198ad7ec7a3b2419fb3d62c0) - 修复部分代码块行号与代码正文重叠的问题。

- [#158](https://github.com/MoonshotAI/kimi-code-app/pull/158) [`54cf068`](https://github.com/MoonshotAI/kimi-code-app/commit/54cf068ebaf7213799c0e40a64c8ccecd3b14c5d) - 修复"最新消息"按钮悬停时背景变半透明的问题。

- [#162](https://github.com/MoonshotAI/kimi-code-app/pull/162) [`12cc99c`](https://github.com/MoonshotAI/kimi-code-app/commit/12cc99ca74822e81225473ca627076aef986daf0) - 优化登录交互

- [#157](https://github.com/MoonshotAI/kimi-code-app/pull/157) [`ac9b35c`](https://github.com/MoonshotAI/kimi-code-app/commit/ac9b35c52c47baaba44e30ef79dacbffc77687a2) - 设置页和移动端设置里显示登录用户的头像、昵称和用户等级。

- [#155](https://github.com/MoonshotAI/kimi-code-app/pull/155) [`dd04056`](https://github.com/MoonshotAI/kimi-code-app/commit/dd04056d5dc73f43a225e1108677873cf2dced71) - 修复流式输出中代码块的语法高亮偶尔丢失、定居后仍显示为纯文本的问题。

- [#152](https://github.com/MoonshotAI/kimi-code-app/pull/152) [`223323b`](https://github.com/MoonshotAI/kimi-code-app/commit/223323b5189f7e13db17c5855ac0e32f3cd9edc8) - 修复输入单独的 @ 时文件菜单误显示"无匹配"的问题。

- [#164](https://github.com/MoonshotAI/kimi-code-app/pull/164) [`5272a23`](https://github.com/MoonshotAI/kimi-code-app/commit/5272a23f59bc23bef87b2448e212c16e18121b5f) - 移除工作区按时间排序逻辑。

- [#163](https://github.com/MoonshotAI/kimi-code-app/pull/163) [`9e17cee`](https://github.com/MoonshotAI/kimi-code-app/commit/9e17cee9dc5ede5f057a277a6e715297d7f65620) - 设置页新增子智能体模型与思考强度设置（实验性，需在服务端开启 secondary-model 实验开关后显示）。

- [#153](https://github.com/MoonshotAI/kimi-code-app/pull/153) [`8abde94`](https://github.com/MoonshotAI/kimi-code-app/commit/8abde94b2bbd690400ccc0dffa99a88f77f3ea8e) - 优化 session 展开收起交互。

- [#157](https://github.com/MoonshotAI/kimi-code-app/pull/157) [`ac9b35c`](https://github.com/MoonshotAI/kimi-code-app/commit/ac9b35c52c47baaba44e30ef79dacbffc77687a2) - 侧栏左下角新增用户区：显示登录头像与昵称，菜单内含套餐用量、主题与语言切换、设置和退出登录，退出登录增加二次确认。

- [#161](https://github.com/MoonshotAI/kimi-code-app/pull/161) [`4212517`](https://github.com/MoonshotAI/kimi-code-app/commit/42125177b9b3d61600078eada84862cb99441347) - 修复打开终端时右侧消息大纲遮挡终端面板的问题。

## 0.0.13

### Patch Changes

- [#150](https://github.com/MoonshotAI/kimi-code-app/pull/150) [`9e0e486`](https://github.com/MoonshotAI/kimi-code-app/commit/9e0e4863573eadf47a59096888e3285dbd2362f9) - 桌面端现在会读取 shell 环境中的 KIMI_CODE_HOME 等环境变量。

- [#148](https://github.com/MoonshotAI/kimi-code-app/pull/148) [`6720944`](https://github.com/MoonshotAI/kimi-code-app/commit/6720944aeddf174ab680c602aa6c6efea63f836e) - 修复打开已被删除或移动的文件时提示「无法读取这个文件」的问题。

- [#145](https://github.com/MoonshotAI/kimi-code-app/pull/145) [`2aa50b5`](https://github.com/MoonshotAI/kimi-code-app/commit/2aa50b5c094a9e65d7fc1cfee75206a14a0e4693) - 修复使用自定义 OpenAI 兼容服务商的模型时，重新打开会话后长回复变成竖排文字的问题。

- [#109](https://github.com/MoonshotAI/kimi-code-app/pull/109) [`5c22dc9`](https://github.com/MoonshotAI/kimi-code-app/commit/5c22dc91d70f1aac29b098c3c212b7bae7dea349) - 重连后自动同步所有会话的工作状态，避免侧栏“工作中”提示停留。

- [#146](https://github.com/MoonshotAI/kimi-code-app/pull/146) [`a1702a5`](https://github.com/MoonshotAI/kimi-code-app/commit/a1702a54ba96aad09012dfd64636e514cf341648) - 修复调用 skill 会把「已工作」记录拆成两段的问题。

- [#148](https://github.com/MoonshotAI/kimi-code-app/pull/148) [`6720944`](https://github.com/MoonshotAI/kimi-code-app/commit/6720944aeddf174ab680c602aa6c6efea63f836e) - 修复再次点击文件改动卡片里的文件时右侧改动面板无法收起的问题。

- [#148](https://github.com/MoonshotAI/kimi-code-app/pull/148) [`6720944`](https://github.com/MoonshotAI/kimi-code-app/commit/6720944aeddf174ab680c602aa6c6efea63f836e) - 去掉文件改动卡片底部「还有 N 个文件」按钮按下时的压缩效果。

- [#148](https://github.com/MoonshotAI/kimi-code-app/pull/148) [`6720944`](https://github.com/MoonshotAI/kimi-code-app/commit/6720944aeddf174ab680c602aa6c6efea63f836e) - 修复一轮对话末尾文件改动卡片里的文件无法点击打开的问题。

- [#148](https://github.com/MoonshotAI/kimi-code-app/pull/148) [`6720944`](https://github.com/MoonshotAI/kimi-code-app/commit/6720944aeddf174ab680c602aa6c6efea63f836e) - 修复文件改动卡片里文件链接 hover 时下划线过深的问题。

## 0.0.12

### Patch Changes

- [#138](https://github.com/MoonshotAI/kimi-code-app/pull/138) [`1825bec`](https://github.com/MoonshotAI/kimi-code-app/commit/1825bec3ed322da312b51361d605c896c3c0331b) - 会话图标选择器新增聊天气泡、警灯、工具箱等 20 个常用 emoji，均可按中英文关键词搜索。

- [#142](https://github.com/MoonshotAI/kimi-code-app/pull/142) [`28c2780`](https://github.com/MoonshotAI/kimi-code-app/commit/28c2780188a3224573756913ddb68665e9ee3b88) - 附件过多时输入框的附件列表限高滚动：新增附件自动滚动到可见位置，并显示附件总数。

- [#142](https://github.com/MoonshotAI/kimi-code-app/pull/142) [`28c2780`](https://github.com/MoonshotAI/kimi-code-app/commit/28c2780188a3224573756913ddb68665e9ee3b88) - 输入框中的附件支持一键清空。

- [#128](https://github.com/MoonshotAI/kimi-code-app/pull/128) [`949f00f`](https://github.com/MoonshotAI/kimi-code-app/commit/949f00fdb470a44908d27bb5f6c0802b278686f0) - 移除了内置服务器的访问令牌校验，启动时不再可能弹出要求输入服务器密码的对话框。

- [#132](https://github.com/MoonshotAI/kimi-code-app/pull/132) [`9a5e75b`](https://github.com/MoonshotAI/kimi-code-app/commit/9a5e75ba3d54687048e58d8b151a1a04e24cd15a) - 新增内置终端。

- [#142](https://github.com/MoonshotAI/kimi-code-app/pull/142) [`28c2780`](https://github.com/MoonshotAI/kimi-code-app/commit/28c2780188a3224573756913ddb68665e9ee3b88) - 修复附件预览右上角关闭按钮点不动的问题，预览支持按 Esc 关闭。

- [#130](https://github.com/MoonshotAI/kimi-code-app/pull/130) [`170784e`](https://github.com/MoonshotAI/kimi-code-app/commit/170784e30b9b3f829cb1b2ba51be138f889df7b9) - 修复查找栏当前匹配项的高亮描边偏移、不能完整包裹高亮区域的问题。

- [#135](https://github.com/MoonshotAI/kimi-code-app/pull/135) [`266a14d`](https://github.com/MoonshotAI/kimi-code-app/commit/266a14d449e1274a6326fc259eac94426fcbadb2) - 修复排队中的长消息显示为空白气泡的问题。

- [#136](https://github.com/MoonshotAI/kimi-code-app/pull/136) [`7feb33b`](https://github.com/MoonshotAI/kimi-code-app/commit/7feb33b6d4779f588019405697e34964508d0475) - 修复 Windows 任务栏错误显示 Electron 图标和名称的问题。

- [#113](https://github.com/MoonshotAI/kimi-code-app/pull/113) [`10f5f88`](https://github.com/MoonshotAI/kimi-code-app/commit/10f5f88fc4592ddd13592c48eefaea4027cddbdf) - 修复行内数学公式（$…$）无法渲染的问题。

- [#126](https://github.com/MoonshotAI/kimi-code-app/pull/126) [`b05e7a3`](https://github.com/MoonshotAI/kimi-code-app/commit/b05e7a3b3fd5a1e5c73c90c9b39bdcc0fde65fff) - 修复置顶会话行上状态徽章的提示和整行提示会同时弹出的问题。

- [#144](https://github.com/MoonshotAI/kimi-code-app/pull/144) [`7a1fd22`](https://github.com/MoonshotAI/kimi-code-app/commit/7a1fd229fd410ace774921276013a3d4a35ee0d8) - 图片附件预览改为从缩略图位置平滑放大打开，支持滚轮缩放查看细节。

- [#137](https://github.com/MoonshotAI/kimi-code-app/pull/137) [`d434457`](https://github.com/MoonshotAI/kimi-code-app/commit/d434457110402b5a24abd0bb905f5414ba4e6d35) - 修复子 Agent 详情中的操作卡顿、错误跳转、通知及运行状态显示问题。

- [#136](https://github.com/MoonshotAI/kimi-code-app/pull/136) [`7feb33b`](https://github.com/MoonshotAI/kimi-code-app/commit/7feb33b6d4779f588019405697e34964508d0475) - 将托盘菜单入口更名为“打开 Kimi Code”。

- [#127](https://github.com/MoonshotAI/kimi-code-app/pull/127) [`2a60c73`](https://github.com/MoonshotAI/kimi-code-app/commit/2a60c735485d900f7211a8d5a3466e71e0a5414c) - 历史会话中的计划现在会显示完整正文、评审状态、所选方案和反馈。

- [#137](https://github.com/MoonshotAI/kimi-code-app/pull/137) [`d434457`](https://github.com/MoonshotAI/kimi-code-app/commit/d434457110402b5a24abd0bb905f5414ba4e6d35) - 子 Agent 和 Swarm 详情支持按需恢复完整消息流，并减少流式更新时的卡顿。

- [#126](https://github.com/MoonshotAI/kimi-code-app/pull/126) [`b05e7a3`](https://github.com/MoonshotAI/kimi-code-app/commit/b05e7a3b3fd5a1e5c73c90c9b39bdcc0fde65fff) - 修复鼠标悬停在带状态徽章的会话行时标题被遮住一截的问题。

- [#137](https://github.com/MoonshotAI/kimi-code-app/pull/137) [`d434457`](https://github.com/MoonshotAI/kimi-code-app/commit/d434457110402b5a24abd0bb905f5414ba4e6d35) - 修复打开子 Agent 详情面板时页面卡顿的问题。

- [#140](https://github.com/MoonshotAI/kimi-code-app/pull/140) [`484ad78`](https://github.com/MoonshotAI/kimi-code-app/commit/484ad78c83e34aa98035d3b85d903ff41e1965a0) - 重构用量显示逻辑

- [#143](https://github.com/MoonshotAI/kimi-code-app/pull/143) [`57037ca`](https://github.com/MoonshotAI/kimi-code-app/commit/57037cac8bc03b6652ef7a8be97fd3763bc7f71b) - 修复鼠标快速划过对话目录时目录闪烁展开的问题。

- [#101](https://github.com/MoonshotAI/kimi-code-app/pull/101) [`7d96d40`](https://github.com/MoonshotAI/kimi-code-app/commit/7d96d40cfb81cd25f88a0fe4050d9193bc8ff86e) - 对话每轮回复结束后展示本轮修改的文件汇总，可展开查看每个文件的增删行数。

- [#142](https://github.com/MoonshotAI/kimi-code-app/pull/142) [`28c2780`](https://github.com/MoonshotAI/kimi-code-app/commit/28c2780188a3224573756913ddb68665e9ee3b88) - 统一输入框与已发送消息中附件的样式：图片和视频显示为缩略图、文件显示为胶囊，待发送附件列表收进输入框内。

- [#141](https://github.com/MoonshotAI/kimi-code-app/pull/141) [`56a37f6`](https://github.com/MoonshotAI/kimi-code-app/commit/56a37f6e51b63b91232577bb22b6504d74ea7a58) - 统一界面中文件与工具调用数量的数字显示。

- [#139](https://github.com/MoonshotAI/kimi-code-app/pull/139) [`7538b76`](https://github.com/MoonshotAI/kimi-code-app/commit/7538b7627bd1744ef92764b4cfc3ecb996f653b5) - 优化下载更新弹窗

- [`a8eef0e`](https://github.com/MoonshotAI/kimi-code-app/commit/a8eef0eda2f260dc2b2f1e05b7b65ec3bdecd578) - 更新弹窗加宽，更新内容较多时改为在内容区内滚动，不再把弹窗撑得很长。

## 0.0.11

### Patch Changes

- [#112](https://github.com/MoonshotAI/kimi-code-app/pull/112) [`9abb793`](https://github.com/MoonshotAI/kimi-code-app/commit/9abb79383e310d9feb153f378c77a3a30e6f244f) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复其他会话在后台运行任务时，当前会话也跟着变卡的问题。

- [#123](https://github.com/MoonshotAI/kimi-code-app/pull/123) [`8140820`](https://github.com/MoonshotAI/kimi-code-app/commit/8140820d5958044b2b80233da45d948db6814a84) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复 Windows 桌面快捷方式图标显示偏小的问题。

- [#123](https://github.com/MoonshotAI/kimi-code-app/pull/123) [`8140820`](https://github.com/MoonshotAI/kimi-code-app/commit/8140820d5958044b2b80233da45d948db6814a84) Thanks [@liruifengv](https://github.com/liruifengv)! - Windows 桌面端采用与应用界面一致的自定义标题栏和菜单栏。

- [#120](https://github.com/MoonshotAI/kimi-code-app/pull/120) [`15d9f7e`](https://github.com/MoonshotAI/kimi-code-app/commit/15d9f7ef526d7062434eac15390fc01930cccb7e) Thanks [@chengluyu](https://github.com/chengluyu)! - 收紧输入框「权限」与「模式」按钮及下拉菜单的文字排版：按钮与选项名称字号调小，菜单描述字重减轻、行高收紧。

- [#125](https://github.com/MoonshotAI/kimi-code-app/pull/125) [`e64c302`](https://github.com/MoonshotAI/kimi-code-app/commit/e64c3027328bf62f25d79caff5c9620847b6bfb8) Thanks [@liruifengv](https://github.com/liruifengv)! - 助手自我介绍改为 Kimi Code 桌面端身份，回复排版指引适配桌面聊天界面。

- [#118](https://github.com/MoonshotAI/kimi-code-app/pull/118) [`fab5444`](https://github.com/MoonshotAI/kimi-code-app/commit/fab54442863fe3de96875ebe730a2fe2b0d02481) Thanks [@liruifengv](https://github.com/liruifengv)! - 「帮助」菜单新增「性能录制」。

- [#111](https://github.com/MoonshotAI/kimi-code-app/pull/111) [`934f3c8`](https://github.com/MoonshotAI/kimi-code-app/commit/934f3c8a6fc5241b1175dc669f1b014754696b4e) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复新建的空文件在改动面板中被误报为“没有行级改动”的问题。

- [#111](https://github.com/MoonshotAI/kimi-code-app/pull/111) [`934f3c8`](https://github.com/MoonshotAI/kimi-code-app/commit/934f3c8a6fc5241b1175dc669f1b014754696b4e) Thanks [@chengluyu](https://github.com/chengluyu)! - 改动面板的代码差异视图支持语法高亮，代码字号调整为比正文小一号。

- [#111](https://github.com/MoonshotAI/kimi-code-app/pull/111) [`934f3c8`](https://github.com/MoonshotAI/kimi-code-app/commit/934f3c8a6fc5241b1175dc669f1b014754696b4e) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复文件预览的代码字号与改动视图不一致的问题。

- [#111](https://github.com/MoonshotAI/kimi-code-app/pull/111) [`934f3c8`](https://github.com/MoonshotAI/kimi-code-app/commit/934f3c8a6fc5241b1175dc669f1b014754696b4e) Thanks [@chengluyu](https://github.com/chengluyu)! - 文件预览的代码内容支持完整语法高亮，与改动视图一致。

- [#102](https://github.com/MoonshotAI/kimi-code-app/pull/102) [`66a6db6`](https://github.com/MoonshotAI/kimi-code-app/commit/66a6db69bdd205fd0af2d7c1422a027b7276c2ad) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复消息中的待办列表（`- [ ]`）同时显示圆点和复选框的问题。

- [#102](https://github.com/MoonshotAI/kimi-code-app/pull/102) [`66a6db6`](https://github.com/MoonshotAI/kimi-code-app/commit/66a6db69bdd205fd0af2d7c1422a027b7276c2ad) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复关闭毛玻璃侧栏后启动时仍会闪一下毛玻璃的问题。

- [#121](https://github.com/MoonshotAI/kimi-code-app/pull/121) [`51017fe`](https://github.com/MoonshotAI/kimi-code-app/commit/51017fec5f0c6fbf3465dc9c75fc3793923a4c18) Thanks [@chengluyu](https://github.com/chengluyu)! - 所有弹出菜单改为毛玻璃质感。

- [#107](https://github.com/MoonshotAI/kimi-code-app/pull/107) [`7b361d4`](https://github.com/MoonshotAI/kimi-code-app/commit/7b361d427a07fc411cfbe994c7e9968a1b5f0334) Thanks [@liruifengv](https://github.com/liruifengv)! - 输入框内容较多时不再显示右侧滚动条。

- [#122](https://github.com/MoonshotAI/kimi-code-app/pull/122) [`44e36e1`](https://github.com/MoonshotAI/kimi-code-app/commit/44e36e11b0b3b351b1c6a9fce9268e3ff068bfd1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 不足 1 秒的耗时不再显示 <1s 字样。

- [#129](https://github.com/MoonshotAI/kimi-code-app/pull/129) [`d6b75e6`](https://github.com/MoonshotAI/kimi-code-app/commit/d6b75e6ce63152b290701c6db8424a414428f2be) Thanks [@liruifengv](https://github.com/liruifengv)! - 补充本地化文案。

- [#116](https://github.com/MoonshotAI/kimi-code-app/pull/116) [`41970aa`](https://github.com/MoonshotAI/kimi-code-app/commit/41970aa2276c25f82b1056d40214ed8ee9637ecd) Thanks [@liruifengv](https://github.com/liruifengv)! - 消息发送后的加载动画从月亮换成小蓝，并随阶段显示「请求中…」「工作中…」文案。

- [#114](https://github.com/MoonshotAI/kimi-code-app/pull/114) [`ac59b69`](https://github.com/MoonshotAI/kimi-code-app/commit/ac59b699a0c680682a684142bc149c49c1f9e9c8) Thanks [@chengluyu](https://github.com/chengluyu)! - 文本输入框（搜索框、输入区、重命名等）支持系统原生右键菜单：macOS 上有查找（Look Up）、撤销、重做、剪切、拷贝、粘贴、全选。

- [#129](https://github.com/MoonshotAI/kimi-code-app/pull/129) [`d6b75e6`](https://github.com/MoonshotAI/kimi-code-app/commit/d6b75e6ce63152b290701c6db8424a414428f2be) Thanks [@liruifengv](https://github.com/liruifengv)! - 「新建对话」统一更名为「新建会话」（英文界面为 New Session）。

- [#120](https://github.com/MoonshotAI/kimi-code-app/pull/120) [`15d9f7e`](https://github.com/MoonshotAI/kimi-code-app/commit/15d9f7ef526d7062434eac15390fc01930cccb7e) Thanks [@chengluyu](https://github.com/chengluyu)! - 修正「逐条确认」权限在下拉菜单中颜色偏淡的问题，与其他菜单项颜色一致。

- [#120](https://github.com/MoonshotAI/kimi-code-app/pull/120) [`15d9f7e`](https://github.com/MoonshotAI/kimi-code-app/commit/15d9f7ef526d7062434eac15390fc01930cccb7e) Thanks [@chengluyu](https://github.com/chengluyu)! - 权限模式增加专属图标，逐条确认、自动通过、完全自主在输入框工具栏和下拉菜单中都有对应图标。

- [#115](https://github.com/MoonshotAI/kimi-code-app/pull/115) [`f1179ac`](https://github.com/MoonshotAI/kimi-code-app/commit/f1179acec210d38c1e9d243c98d1ebcba29dc3e5) Thanks [@liruifengv](https://github.com/liruifengv)! - 移除桌面宠物「小蓝」（View 菜单里的 Kimi Pet 开关与桌面浮窗）。

- [#124](https://github.com/MoonshotAI/kimi-code-app/pull/124) [`6e6b539`](https://github.com/MoonshotAI/kimi-code-app/commit/6e6b5391ffb4c6d3016eb861a99171c5d8ab8908) Thanks [@chengluyu](https://github.com/chengluyu)! - 添加附件、置顶和取消置顶按钮恢复旧版图标样式。

- [#104](https://github.com/MoonshotAI/kimi-code-app/pull/104) [`41cc40a`](https://github.com/MoonshotAI/kimi-code-app/commit/41cc40a3b068e4d77e3b114a249f619c0ab81094) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复使用全选快捷键时会同时选中两侧边栏内容的问题。

- [#112](https://github.com/MoonshotAI/kimi-code-app/pull/112) [`9abb793`](https://github.com/MoonshotAI/kimi-code-app/commit/9abb79383e310d9feb153f378c77a3a30e6f244f) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复切换会话时对话界面先闪现顶部消息再滚动到底部的问题。

- [#117](https://github.com/MoonshotAI/kimi-code-app/pull/117) [`d4e51b2`](https://github.com/MoonshotAI/kimi-code-app/commit/d4e51b29319f084205b840f8904e6d6914cb19f3) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复从访达/Dock 启动时读取不到本机终端环境（如 gh、rclone 等命令行工具）的问题。

- [#110](https://github.com/MoonshotAI/kimi-code-app/pull/110) [`c13cef5`](https://github.com/MoonshotAI/kimi-code-app/commit/c13cef5811c368f2b8018484cd38ba2cdb58065a) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复 Windows 重复启动应用时打开多个实例的问题。

- [#112](https://github.com/MoonshotAI/kimi-code-app/pull/112) [`9abb793`](https://github.com/MoonshotAI/kimi-code-app/commit/9abb79383e310d9feb153f378c77a3a30e6f244f) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复长时间运行的会话输出越多越卡的问题。

- [#107](https://github.com/MoonshotAI/kimi-code-app/pull/107) [`7b361d4`](https://github.com/MoonshotAI/kimi-code-app/commit/7b361d427a07fc411cfbe994c7e9968a1b5f0334) Thanks [@liruifengv](https://github.com/liruifengv)! - 开始新会话前的输入框加高到三行。

- [#114](https://github.com/MoonshotAI/kimi-code-app/pull/114) [`ac59b69`](https://github.com/MoonshotAI/kimi-code-app/commit/ac59b699a0c680682a684142bc149c49c1f9e9c8) Thanks [@chengluyu](https://github.com/chengluyu)! - 新增对话内容搜索：按 Cmd+F（macOS）或 Ctrl+F 在对话右上角调出搜索框，显示匹配数量并支持上/下一条跳转定位。

- [#123](https://github.com/MoonshotAI/kimi-code-app/pull/123) [`8140820`](https://github.com/MoonshotAI/kimi-code-app/commit/8140820d5958044b2b80233da45d948db6814a84) Thanks [@liruifengv](https://github.com/liruifengv)! - Windows 标题栏图标随主题切换，并为托盘使用白底品牌图标。

- [#110](https://github.com/MoonshotAI/kimi-code-app/pull/110) [`c13cef5`](https://github.com/MoonshotAI/kimi-code-app/commit/c13cef5811c368f2b8018484cd38ba2cdb58065a) Thanks [@liruifengv](https://github.com/liruifengv)! - Windows 任务栏右键菜单支持新建会话和打开最近工作区。

- [#110](https://github.com/MoonshotAI/kimi-code-app/pull/110) [`c13cef5`](https://github.com/MoonshotAI/kimi-code-app/commit/c13cef5811c368f2b8018484cd38ba2cdb58065a) Thanks [@liruifengv](https://github.com/liruifengv)! - 「用其他应用打开」支持 Windows。

- [#110](https://github.com/MoonshotAI/kimi-code-app/pull/110) [`c13cef5`](https://github.com/MoonshotAI/kimi-code-app/commit/c13cef5811c368f2b8018484cd38ba2cdb58065a) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复 Windows 下的通知功能。

- [#110](https://github.com/MoonshotAI/kimi-code-app/pull/110) [`c13cef5`](https://github.com/MoonshotAI/kimi-code-app/commit/c13cef5811c368f2b8018484cd38ba2cdb58065a) Thanks [@liruifengv](https://github.com/liruifengv)! - 优化 Windows 托盘功能。

## 0.0.10

### Patch Changes

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 新建文件夹按钮的图标换成 Kimi 动画版：悬停时加号旋转跳动一次。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 新建聊天图标换上悬停动画版本：鼠标移入时加号会旋转跳动一次（侧栏与折叠态快捷按钮均生效）。

- [#92](https://github.com/MoonshotAI/kimi-code-app/pull/92) [`4de4c9c`](https://github.com/MoonshotAI/kimi-code-app/commit/4de4c9c0ffe3f46f4dd9859216e66c0851026428) Thanks [@chengluyu](https://github.com/chengluyu)! - 设置里新增应用图标选项，程序坞图标可固定为浅色、深色或跟随系统自动切换。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 归档图标换新为 Kimi 设计系统图标。

- [#105](https://github.com/MoonshotAI/kimi-code-app/pull/105) [`a9d175f`](https://github.com/MoonshotAI/kimi-code-app/commit/a9d175fd117eba180bd71217b3a9abe71e4efc5b) Thanks [@chengluyu](https://github.com/chengluyu)! - 会话菜单里的「归档」不再使用红色警示样式，避免误以为归档会删除会话。

- [#87](https://github.com/MoonshotAI/kimi-code-app/pull/87) [`3e9e1c3`](https://github.com/MoonshotAI/kimi-code-app/commit/3e9e1c30ea441be3c0fc4a39009bb5185b0b7030) Thanks [@liruifengv](https://github.com/liruifengv)! - 支持在后台自动下载新版本，下载完成后从侧边栏的更新入口重启即可更新；可在设置 → 高级中开启。

- [#86](https://github.com/MoonshotAI/kimi-code-app/pull/86) [`991b34b`](https://github.com/MoonshotAI/kimi-code-app/commit/991b34bdc5d8532c04f34bac98e7d4e8a27a04ac) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 过长的用户消息默认折叠为渐隐预览，点击可展开或收起。

- [#98](https://github.com/MoonshotAI/kimi-code-app/pull/98) [`9d462ec`](https://github.com/MoonshotAI/kimi-code-app/commit/9d462ecb8bcbbb6f81803c7e7e301f454e686e4c) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 排队中的长消息也会折叠为渐隐预览，点击可展开或收起。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - Swarm 与 Goal 的确认弹窗补上规范标题，说明文字移至正文，与其他确认弹窗一致。

- [#105](https://github.com/MoonshotAI/kimi-code-app/pull/105) [`a9d175f`](https://github.com/MoonshotAI/kimi-code-app/commit/a9d175fd117eba180bd71217b3a9abe71e4efc5b) Thanks [@chengluyu](https://github.com/chengluyu)! - 统一「Copy session ID」在标题栏菜单与会话菜单中的大小写，两处文案一致。

- [#93](https://github.com/MoonshotAI/kimi-code-app/pull/93) [`c0fede2`](https://github.com/MoonshotAI/kimi-code-app/commit/c0fede246d68abf1f6e01eff943d4d06e4710aac) Thanks [@liruifengv](https://github.com/liruifengv)! - 设置页新增供应商管理，支持手动添加、从模型目录或私有注册表导入第三方 API 供应商。

- [#92](https://github.com/MoonshotAI/kimi-code-app/pull/92) [`4de4c9c`](https://github.com/MoonshotAI/kimi-code-app/commit/4de4c9c0ffe3f46f4dd9859216e66c0851026428) Thanks [@chengluyu](https://github.com/chengluyu)! - macOS 深色模式下程序坞图标自动切换为深色样式，可在设置中直接预览并选择图标外观。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 深色模式图标换成带环形山的满月版本。

- [#106](https://github.com/MoonshotAI/kimi-code-app/pull/106) [`aec4ef0`](https://github.com/MoonshotAI/kimi-code-app/commit/aec4ef0e9f9a5f4daf9154bb44b410ec49f66db8) Thanks [@chengluyu](https://github.com/chengluyu)! - 放大输入框发送与停止按钮的图标，更加醒目。

- [#89](https://github.com/MoonshotAI/kimi-code-app/pull/89) [`bc5cf88`](https://github.com/MoonshotAI/kimi-code-app/commit/bc5cf8825956b5828609159205b752b0c86ad7dc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Esc 和输入框停止按钮只终止当前回复，不再一并停止后台任务（后台任务可从任务面板单独终止）。

- [#89](https://github.com/MoonshotAI/kimi-code-app/pull/89) [`bc5cf88`](https://github.com/MoonshotAI/kimi-code-app/commit/bc5cf8825956b5828609159205b752b0c86ad7dc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 终止回复后再按一次 Esc 可撤销刚发出的消息并放回输入框，被终止的回复下方新增「已手动终止」分割线标记。

- [#88](https://github.com/MoonshotAI/kimi-code-app/pull/88) [`35ed68f`](https://github.com/MoonshotAI/kimi-code-app/commit/35ed68f1aa89a484c7be27a45659a08008fbc638) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 修复技能、MCP 等工具调用把「工作中」折叠打断的问题，待办、目标、子代理、提问等卡片在结束后也会一并折入。

- [#100](https://github.com/MoonshotAI/kimi-code-app/pull/100) [`02b134d`](https://github.com/MoonshotAI/kimi-code-app/commit/02b134de92d6c0df4dcb4deb6020ec32f7cb9bf8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 修复发送消息后同一条用户消息偶尔显示两遍的问题。

- [#82](https://github.com/MoonshotAI/kimi-code-app/pull/82) [`7a3772b`](https://github.com/MoonshotAI/kimi-code-app/commit/7a3772b89e5dc2a5c013a8a2f6cb4b2b1fa848f9) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复窗口全屏时点击关闭按钮变成全黑屏幕的问题。

- [#106](https://github.com/MoonshotAI/kimi-code-app/pull/106) [`aec4ef0`](https://github.com/MoonshotAI/kimi-code-app/commit/aec4ef0e9f9a5f4daf9154bb44b410ec49f66db8) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复发送按钮底部被遮挡一点的问题。

- [#91](https://github.com/MoonshotAI/kimi-code-app/pull/91) [`17ef185`](https://github.com/MoonshotAI/kimi-code-app/commit/17ef185e03c5809e0ab600f15c462fcde3de20c3) Thanks [@OwenXu27](https://github.com/OwenXu27)! - 字体大小设置改为「小 / 中 / 大 / 特大」四档，界面与消息文字随所选档位整体缩放。

- [#96](https://github.com/MoonshotAI/kimi-code-app/pull/96) [`11a593b`](https://github.com/MoonshotAI/kimi-code-app/commit/11a593b4b83efbf77e308d15f000a2c0077d92d0) Thanks [@wbxl2000](https://github.com/wbxl2000)! - goal 模式下自动续跑的轮次会在对话中标注「目标续跑」，方便分清每轮是谁发起的。

- [#105](https://github.com/MoonshotAI/kimi-code-app/pull/105) [`a9d175f`](https://github.com/MoonshotAI/kimi-code-app/commit/a9d175fd117eba180bd71217b3a9abe71e4efc5b) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复斜杠菜单中 /goal 命令的描述只显示「resume」的问题，现在会展示完整的用法说明。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - Goal 目标图标换新为 Kimi 设计系统的准星图标。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 拖拽把手图标换新为 Kimi 设计系统图标。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 更多组件的悬停反馈统一为模式自适应洗色：下拉选择器选项、设置导航与字号步进、归档列表、按钮与 Pill、移动端列表项等，暗色下悬停不再压暗。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 界面图标大面积换新为 Kimi 设计系统图标：动作、箭头、文件、状态、置顶、侧栏开关等 40 余处视觉风格统一。

- [#91](https://github.com/MoonshotAI/kimi-code-app/pull/91) [`17ef185`](https://github.com/MoonshotAI/kimi-code-app/commit/17ef185e03c5809e0ab600f15c462fcde3de20c3) Thanks [@OwenXu27](https://github.com/OwenXu27)! - 界面配色切换为 kimi.com 线上配色，状态颜色保持原有配色以保证文字对比度。

- [#91](https://github.com/MoonshotAI/kimi-code-app/pull/91) [`17ef185`](https://github.com/MoonshotAI/kimi-code-app/commit/17ef185e03c5809e0ab600f15c462fcde3de20c3) Thanks [@OwenXu27](https://github.com/OwenXu27)! - macOS 版侧栏换用原生毛玻璃材质，视力敏感的用户可在设置中关闭。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 修正弹出菜单的悬停反馈：暗色下背景改为提亮而非压暗，菜单图标默认降一档显示、悬停时与标签同步提亮。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 单行动作菜单的标签字号由 12px 提升为 13px，更易读。

- [#92](https://github.com/MoonshotAI/kimi-code-app/pull/92) [`4de4c9c`](https://github.com/MoonshotAI/kimi-code-app/commit/4de4c9c0ffe3f46f4dd9859216e66c0851026428) Thanks [@chengluyu](https://github.com/chengluyu)! - 更新应用图标为新版品牌标识，包括系统托盘与界面内的品牌标志。

- [#85](https://github.com/MoonshotAI/kimi-code-app/pull/85) [`d976662`](https://github.com/MoonshotAI/kimi-code-app/commit/d976662a0cfc607e735cc43cd40316c07c79f755) Thanks [@liruifengv](https://github.com/liruifengv)! - 登录界面暂时下线「输入设备码」的备用登录方式（该路径存在问题），保留浏览器一键授权，并新增完整授权链接的复制入口，修复后会恢复。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 权限模式指示换上表意图标：手动审批为手掌、YOLO 为警告标志、全自动为机器人。

- [#105](https://github.com/MoonshotAI/kimi-code-app/pull/105) [`a9d175f`](https://github.com/MoonshotAI/kimi-code-app/commit/a9d175fd117eba180bd71217b3a9abe71e4efc5b) Thanks [@chengluyu](https://github.com/chengluyu)! - 统一各界面权限模式的顺序为「逐条确认 → 自动通过 → 完全自主」，颜色警示也随之统一：完全自主始终是最高的红色警示级别。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 播放 / 暂停图标换新为 Kimi 设计系统图标（修复暂停图标发灰的问题）。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复发送按钮悬停没有过渡动画的问题。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 发送按钮的悬停渐变更清晰可感（时长与幅度上调）。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 发送按钮在输入为空时显示禁用态；启用态改用深灰（反转）填充而非主题色。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 发送按钮的颜色与禁用态变化加入过渡动画，不再瞬变。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 发送按钮的禁用/启用切换过渡更平滑（时长上调至 260ms）。

- [#85](https://github.com/MoonshotAI/kimi-code-app/pull/85) [`d976662`](https://github.com/MoonshotAI/kimi-code-app/commit/d976662a0cfc607e735cc43cd40316c07c79f755) Thanks [@liruifengv](https://github.com/liruifengv)! - 未登录时点击发送会弹出登录引导，输入框下方的模型位置改为登录入口，点击直接弹出登录窗口。没有工作空间时点击发送会先提示选择工作空间，不再直接弹出目录选择器，取消操作会保留已输入的内容。

- [#105](https://github.com/MoonshotAI/kimi-code-app/pull/105) [`a9d175f`](https://github.com/MoonshotAI/kimi-code-app/commit/a9d175fd117eba180bd71217b3a9abe71e4efc5b) Thanks [@chengluyu](https://github.com/chengluyu)! - 统一英文界面按钮与菜单文案的大小写规范：New Chat 改为 New chat，外观选项 Moon Bright / Moon Dark 改为 Moon bright / Moon dark。

- [#97](https://github.com/MoonshotAI/kimi-code-app/pull/97) [`a818544`](https://github.com/MoonshotAI/kimi-code-app/commit/a818544df0453a8a935c1fa033eaa35ea07000bc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 支持为会话设置 Emoji 图标（选择器可搜索、显示最近使用），在会话选项菜单选择「设置 Emoji…」或点击标题前的 Emoji 即可使用。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 设置导航的 Advanced 图标换为 Kimi 显微镜图标。

- [#84](https://github.com/MoonshotAI/kimi-code-app/pull/84) [`add8d70`](https://github.com/MoonshotAI/kimi-code-app/commit/add8d70410354d29826d666e5eee52cb77031f60) Thanks [@chengluyu](https://github.com/chengluyu)! - 设置导航中的「Keyboard Shortcuts」更名为「Hotkeys」（中文为「快捷键」），标签不再折行。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 设置导航图标更新：General 换为列表带圆点的滑杆图标，Agent 换为机器人图标。

- [#103](https://github.com/MoonshotAI/kimi-code-app/pull/103) [`2529693`](https://github.com/MoonshotAI/kimi-code-app/commit/25296933069fce9d3f508bbeffd027bdbdcd2ec4) Thanks [@chengluyu](https://github.com/chengluyu)! - 侧边栏「新建会话」和「搜索」的快捷键提示改为鼠标悬停时才显示。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 侧栏开关换上 Kimi 左侧栏图标：悬停时箭头飞入并停留在图标中，不再按开合状态切换图形。

- [#106](https://github.com/MoonshotAI/kimi-code-app/pull/106) [`aec4ef0`](https://github.com/MoonshotAI/kimi-code-app/commit/aec4ef0e9f9a5f4daf9154bb44b410ec49f66db8) Thanks [@chengluyu](https://github.com/chengluyu)! - 停止输出按钮改用中性灰底色并去掉红色边框。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - Swarm 模式及子任务工具调用的图标换为 Kimi 任务网络图标。

- [#94](https://github.com/MoonshotAI/kimi-code-app/pull/94) [`e445851`](https://github.com/MoonshotAI/kimi-code-app/commit/e4458519a63f5fb0ddb35948b3be9a555830a87b) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 后台任务完成、失败或超时时，对话里会显示对应的通知卡片，可展开查看详情和输出文件路径。

- [#90](https://github.com/MoonshotAI/kimi-code-app/pull/90) [`43624a3`](https://github.com/MoonshotAI/kimi-code-app/commit/43624a3ea1dea64ce2b732fe5ae0dba22112799a) Thanks [@chengluyu](https://github.com/chengluyu)! - 设置中的浅色 / 深色主题切换选项加上对应图标。

- [#105](https://github.com/MoonshotAI/kimi-code-app/pull/105) [`a9d175f`](https://github.com/MoonshotAI/kimi-code-app/commit/a9d175fd117eba180bd71217b3a9abe71e4efc5b) Thanks [@chengluyu](https://github.com/chengluyu)! - 模型选择下拉中的 thinking 分组标签改为首字母大写的 Thinking，与界面其他位置保持一致。

- [#91](https://github.com/MoonshotAI/kimi-code-app/pull/91) [`17ef185`](https://github.com/MoonshotAI/kimi-code-app/commit/17ef185e03c5809e0ab600f15c462fcde3de20c3) Thanks [@OwenXu27](https://github.com/OwenXu27)! - 界面边框统一为更细的发丝线，列表选中态与消息气泡改为中性配色。

- [#95](https://github.com/MoonshotAI/kimi-code-app/pull/95) [`aeaae1c`](https://github.com/MoonshotAI/kimi-code-app/commit/aeaae1cdd9bf94eeadcc32b58f8d0925afe26f3f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 耗时显示不再出现小数秒和原始毫秒，整分钟、整小时省略多余的零（如 6m0s 显示为 6m）。

- [#87](https://github.com/MoonshotAI/kimi-code-app/pull/87) [`3e9e1c3`](https://github.com/MoonshotAI/kimi-code-app/commit/3e9e1c30ea441be3c0fc4a39009bb5185b0b7030) Thanks [@liruifengv](https://github.com/liruifengv)! - 更新弹窗增加「以后自动下载并安装更新」勾选项，下载过程中可切换为后台下载。

- [#87](https://github.com/MoonshotAI/kimi-code-app/pull/87) [`3e9e1c3`](https://github.com/MoonshotAI/kimi-code-app/commit/3e9e1c30ea441be3c0fc4a39009bb5185b0b7030) Thanks [@liruifengv](https://github.com/liruifengv)! - 更新弹窗现在会显示新版本的中英双语更新说明。

- [#87](https://github.com/MoonshotAI/kimi-code-app/pull/87) [`3e9e1c3`](https://github.com/MoonshotAI/kimi-code-app/commit/3e9e1c30ea441be3c0fc4a39009bb5185b0b7030) Thanks [@liruifengv](https://github.com/liruifengv)! - 更新弹窗的更新说明现在按新功能、优化、修复等小节分组展示。

## 0.0.9

### Patch Changes

- [#74](https://github.com/MoonshotAI/kimi-code-app/pull/74) [`3adc4c5`](https://github.com/MoonshotAI/kimi-code-app/commit/3adc4c544f6294541cd9c9f09a28c1b29181ad7a) Thanks [@chengluyu](https://github.com/chengluyu)! - 设置弹窗的导航栏与内容区之间补上细分隔线，浅色模式下两侧不再难以区分。

- [#74](https://github.com/MoonshotAI/kimi-code-app/pull/74) [`3adc4c5`](https://github.com/MoonshotAI/kimi-code-app/commit/3adc4c544f6294541cd9c9f09a28c1b29181ad7a) Thanks [@chengluyu](https://github.com/chengluyu)! - 深色模式下设置页的下拉框、字号步进器等字段控件现在比卡片背景再浅一级，控件更清晰可辨。

- [#76](https://github.com/MoonshotAI/kimi-code-app/pull/76) [`14c197a`](https://github.com/MoonshotAI/kimi-code-app/commit/14c197ae20b32331e216b9a2876b0a699e5837d1) Thanks [@liruifengv](https://github.com/liruifengv)! - App 菜单移除「打开服务日志」项，并为「重试连接」项补充英文文案。

- [#77](https://github.com/MoonshotAI/kimi-code-app/pull/77) [`a24ac7b`](https://github.com/MoonshotAI/kimi-code-app/commit/a24ac7b644498b0becca002b881c525feda4e134) Thanks [@liruifengv](https://github.com/liruifengv)! - 回答提问后，转录中会以回执卡展示你选中的选项；跳过的问题显示为一行简洁的未作答记录。

- [#80](https://github.com/MoonshotAI/kimi-code-app/pull/80) [`44d5398`](https://github.com/MoonshotAI/kimi-code-app/commit/44d539830d304a0c61573d7fce000bcbede4ca7b) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复流式输出中展开或收起思考、工具调用等内容时对话视图抖动的问题：展开或收起时当前行保持原位，内容离开底部后会显示「新消息」提示，收起后按位置自动恢复；展开正在输出中的思考或工具时会跟随输出继续滚动。修复写入、编辑工具展开的代码高亮在流式过程中持续闪烁的问题，以及已完成的思考块在其他内容流式时错误播放呼吸动画的问题。点击目录或「新消息」按钮的定位也更准确。等待回复的月亮动画保持恒定速度。

- [#78](https://github.com/MoonshotAI/kimi-code-app/pull/78) [`a3fab4d`](https://github.com/MoonshotAI/kimi-code-app/commit/a3fab4d9ed88f308993a9928819754bed2c481a8) Thanks [@chengluyu](https://github.com/chengluyu)! - 输入区域与上方任务胶囊采用更协调的圆角、尺寸与轻量焦点反馈，操作区域更整洁。

- [#55](https://github.com/MoonshotAI/kimi-code-app/pull/55) [`189e780`](https://github.com/MoonshotAI/kimi-code-app/commit/189e780091151cb65c2d2ce90b3c57031c8d6473) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 新会话页的工作区选择器改为附着在输入框卡片下方的浅灰卡片，输入框边框保持完整；选择面板按「最近的文件夹」分组展示，下方空间不足时自动向上展开。

- [#81](https://github.com/MoonshotAI/kimi-code-app/pull/81) [`fcbb4e8`](https://github.com/MoonshotAI/kimi-code-app/commit/fcbb4e83eba32e96ce7bc30c8062887f8be6ef02) Thanks [@liruifengv](https://github.com/liruifengv)! - 界面提示中的“daemon”统一改为“服务器”，空列表等场景改为直接提示暂无内容。

- [#77](https://github.com/MoonshotAI/kimi-code-app/pull/77) [`a24ac7b`](https://github.com/MoonshotAI/kimi-code-app/commit/a24ac7b644498b0becca002b881c525feda4e134) Thanks [@liruifengv](https://github.com/liruifengv)! - 计划、审批与提问卡片的视觉更收敛：圆角与阴影减小，提问选项的勾选标记改为与首行文字对齐，卡片操作按钮统一靠左，多步提问的「返回」更名为「上一题」，问题前的分类标签不再显示。计划内容滚动时，顶部会出现柔和的阴影分隔。

- [#76](https://github.com/MoonshotAI/kimi-code-app/pull/76) [`14c197a`](https://github.com/MoonshotAI/kimi-code-app/commit/14c197ae20b32331e216b9a2876b0a699e5837d1) Thanks [@liruifengv](https://github.com/liruifengv)! - 桌面端窗口标题保持静态 Kimi Code，避免运行中的 spinner 符号进入 Dock 菜单。

- [#79](https://github.com/MoonshotAI/kimi-code-app/pull/79) [`e8024fb`](https://github.com/MoonshotAI/kimi-code-app/commit/e8024fb5f14b36f5dc9a1ff9e359c53df9bf6239) Thanks [@chengluyu](https://github.com/chengluyu)! - 拖拽面板宽度到极限时，光标会变为仅剩可拖方向的样式，提示更明确。

- [#76](https://github.com/MoonshotAI/kimi-code-app/pull/76) [`14c197a`](https://github.com/MoonshotAI/kimi-code-app/commit/14c197ae20b32331e216b9a2876b0a699e5837d1) Thanks [@liruifengv](https://github.com/liruifengv)! - 桌面端 Dock 图标根据未读/待处理消息总数显示数字 badge。

- [#74](https://github.com/MoonshotAI/kimi-code-app/pull/74) [`3adc4c5`](https://github.com/MoonshotAI/kimi-code-app/commit/3adc4c544f6294541cd9c9f09a28c1b29181ad7a) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复深色模式下差异视图的中性标记与空状态图标、文件预览的下载按钮悬停几乎不可见的问题。

- [#74](https://github.com/MoonshotAI/kimi-code-app/pull/74) [`3adc4c5`](https://github.com/MoonshotAI/kimi-code-app/commit/3adc4c544f6294541cd9c9f09a28c1b29181ad7a) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复深色模式下界面层次颠倒的问题：代码块、工具输出、输入框等重要内容现在比侧边栏等界面元素更亮，主次更分明。

- [#72](https://github.com/MoonshotAI/kimi-code-app/pull/72) [`bae2c0a`](https://github.com/MoonshotAI/kimi-code-app/commit/bae2c0ae9011d5b9bfb4f4df609cda7a7818914b) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复在设置中退出登录后界面仍显示已登录的问题，现在退出后账号状态会立即刷新。

- [#74](https://github.com/MoonshotAI/kimi-code-app/pull/74) [`3adc4c5`](https://github.com/MoonshotAI/kimi-code-app/commit/3adc4c544f6294541cd9c9f09a28c1b29181ad7a) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复设置页外观选项（Moon Bright / Moon Dark）在空间不足时文字折行、分段控件被撑高的问题。

- [#74](https://github.com/MoonshotAI/kimi-code-app/pull/74) [`3adc4c5`](https://github.com/MoonshotAI/kimi-code-app/commit/3adc4c544f6294541cd9c9f09a28c1b29181ad7a) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复深色模式下设置弹窗的层次问题：设置分组现在比窗口背景浅一级，内容更突出。

- [#81](https://github.com/MoonshotAI/kimi-code-app/pull/81) [`fcbb4e8`](https://github.com/MoonshotAI/kimi-code-app/commit/fcbb4e83eba32e96ce7bc30c8062887f8be6ef02) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复部分模型上下文容量显示不准确的问题。

- [#72](https://github.com/MoonshotAI/kimi-code-app/pull/72) [`bae2c0a`](https://github.com/MoonshotAI/kimi-code-app/commit/bae2c0ae9011d5b9bfb4f4df609cda7a7818914b) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复首次启动引导在开发环境反复弹出的问题：引导完成状态改为主进程持久化存储，开发版与正式版共享，不再受 dev 端口变化影响。

- [#76](https://github.com/MoonshotAI/kimi-code-app/pull/76) [`14c197a`](https://github.com/MoonshotAI/kimi-code-app/commit/14c197ae20b32331e216b9a2876b0a699e5837d1) Thanks [@liruifengv](https://github.com/liruifengv)! - 统一 onboarding 欢迎页品牌文案大小写为 Kimi Code。

- [#72](https://github.com/MoonshotAI/kimi-code-app/pull/72) [`bae2c0a`](https://github.com/MoonshotAI/kimi-code-app/commit/bae2c0ae9011d5b9bfb4f4df609cda7a7818914b) Thanks [@liruifengv](https://github.com/liruifengv)! - 重做首次启动引导：语言与外观偏好、Kimi 账号登录合并为两步向导，未登录不再拦截主界面，之后可在设置中随时登录。

- [#72](https://github.com/MoonshotAI/kimi-code-app/pull/72) [`bae2c0a`](https://github.com/MoonshotAI/kimi-code-app/commit/bae2c0ae9011d5b9bfb4f4df609cda7a7818914b) Thanks [@liruifengv](https://github.com/liruifengv)! - 设置页的账户区新增「套餐用量」，登录 Kimi 账号后可查看额度使用情况和加油包余额。

- [#81](https://github.com/MoonshotAI/kimi-code-app/pull/81) [`fcbb4e8`](https://github.com/MoonshotAI/kimi-code-app/commit/fcbb4e83eba32e96ce7bc30c8062887f8be6ef02) Thanks [@liruifengv](https://github.com/liruifengv)! - 发送消息时附带的视频现在会直接以视频形式传给模型，内容理解更准确。

- [#76](https://github.com/MoonshotAI/kimi-code-app/pull/76) [`14c197a`](https://github.com/MoonshotAI/kimi-code-app/commit/14c197ae20b32331e216b9a2876b0a699e5837d1) Thanks [@liruifengv](https://github.com/liruifengv)! - 在侧边栏设置入口旁添加「内部测试」标识。

- [#79](https://github.com/MoonshotAI/kimi-code-app/pull/79) [`e8024fb`](https://github.com/MoonshotAI/kimi-code-app/commit/e8024fb5f14b36f5dc9a1ff9e359c53df9bf6239) Thanks [@chengluyu](https://github.com/chengluyu)! - 拖拽调整左右侧面板宽度时更流畅，不再出现明显卡顿。

- [#74](https://github.com/MoonshotAI/kimi-code-app/pull/74) [`3adc4c5`](https://github.com/MoonshotAI/kimi-code-app/commit/3adc4c544f6294541cd9c9f09a28c1b29181ad7a) Thanks [@chengluyu](https://github.com/chengluyu)! - 统一了界面分隔线的颜色与粗细，代码块、图片缩略图等内容卡片的边框更纤细。

- [#72](https://github.com/MoonshotAI/kimi-code-app/pull/72) [`bae2c0a`](https://github.com/MoonshotAI/kimi-code-app/commit/bae2c0ae9011d5b9bfb4f4df609cda7a7818914b) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复窗口在最大化或全屏状态下关闭后、下次启动仍以全屏大小打开的问题，现在会恢复上次的正常窗口尺寸。

## 0.0.8

### Patch Changes

- [#68](https://github.com/MoonshotAI/kimi-code-app/pull/68) [`cddc1e3`](https://github.com/MoonshotAI/kimi-code-app/commit/cddc1e355202f6ff4081038ad557cb247382d725) Thanks [@liruifengv](https://github.com/liruifengv)! - 设置的账户页改版：登录状态以卡片展示，未登录时可直接点击登录。

- [#65](https://github.com/MoonshotAI/kimi-code-app/pull/65) [`ae7a176`](https://github.com/MoonshotAI/kimi-code-app/commit/ae7a176157448e258e327f1229c4c7463af69cb5) Thanks [@liruifengv](https://github.com/liruifengv)! - 新增自定义键盘快捷键：为打开设置（⌘,）、收起侧边栏（⌘B）、归档当前会话、侧边聊天、打开文件夹、在默认应用中打开等操作加了默认快捷键，发送和换行也可在设置 → 键盘快捷键中自由重绑。

- [#69](https://github.com/MoonshotAI/kimi-code-app/pull/69) [`9c0169d`](https://github.com/MoonshotAI/kimi-code-app/commit/9c0169d784fab2e2ce13e12c6cc4ecef1232cf89) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 修复发送图片后缩略图先闪一下裂图再加载出来的问题。

- [#59](https://github.com/MoonshotAI/kimi-code-app/pull/59) [`8b718fd`](https://github.com/MoonshotAI/kimi-code-app/commit/8b718fd57ededde0e029d8321ef187ae29c9add8) Thanks [@chengluyu](https://github.com/chengluyu)! - 目标状态从全宽横条改为与待办、子 Agent 一致的小 pill，点击在停靠面板中查看目标详情并进行暂停、继续、取消操作。

- [#66](https://github.com/MoonshotAI/kimi-code-app/pull/66) [`261cd20`](https://github.com/MoonshotAI/kimi-code-app/commit/261cd203b608f72091a507f38811cd88356d3ab0) Thanks [@liruifengv](https://github.com/liruifengv)! - 设置里的三个通知开关合并为一个「系统通知」总开关（默认开启），「提示音」开关改为控制通知是否随附系统提示音。

- [#71](https://github.com/MoonshotAI/kimi-code-app/pull/71) [`eb28f92`](https://github.com/MoonshotAI/kimi-code-app/commit/eb28f92b714dacbeecae9e31fff173f999cb0f53) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复桌面宠物更新后默认开启的问题，现在默认保持隐藏，可从菜单 View → Kimi Pet 手动开启。

- [#64](https://github.com/MoonshotAI/kimi-code-app/pull/64) [`c2d2470`](https://github.com/MoonshotAI/kimi-code-app/commit/c2d2470e97116013ba44015aad34451464f53118) Thanks [@chengluyu](https://github.com/chengluyu)! - 支持置顶会话：悬停会话行点图钉按钮、从会话菜单置顶，或直接把会话拖进侧栏顶部「置顶」区，拖回原工作区即可取消置顶。置顶区内可拖拽调整顺序，悬停可查看会话所属的工作区和路径。

- [#68](https://github.com/MoonshotAI/kimi-code-app/pull/68) [`cddc1e3`](https://github.com/MoonshotAI/kimi-code-app/commit/cddc1e355202f6ff4081038ad557cb247382d725) Thanks [@liruifengv](https://github.com/liruifengv)! - 设置中移除了「显示对话目录」和「合并所有可用 Skills」开关以及账户页的引导入口，对话目录改为始终显示。

- [#68](https://github.com/MoonshotAI/kimi-code-app/pull/68) [`cddc1e3`](https://github.com/MoonshotAI/kimi-code-app/commit/cddc1e355202f6ff4081038ad557cb247382d725) Thanks [@liruifengv](https://github.com/liruifengv)! - 设置弹窗的标题移到左侧栏顶部，各区块标题字号与卡片对齐更统一。

- [#71](https://github.com/MoonshotAI/kimi-code-app/pull/71) [`eb28f92`](https://github.com/MoonshotAI/kimi-code-app/commit/eb28f92b714dacbeecae9e31fff173f999cb0f53) Thanks [@liruifengv](https://github.com/liruifengv)! - 支持系统级全局快捷键唤起应用窗口，默认 Cmd+Shift+Space（macOS）/ Ctrl+Shift+Space（其他系统），可在设置的键盘快捷键中自定义。

- [#70](https://github.com/MoonshotAI/kimi-code-app/pull/70) [`3d6b2d6`](https://github.com/MoonshotAI/kimi-code-app/commit/3d6b2d6f60e737ce0af29edc495195d2a20e2ffa) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 修复透明背景的图片在聊天和文件预览中看不见的问题，白色、黑色内容在亮色和暗色主题下都清晰可见。

## 0.0.7

### Patch Changes

- [#62](https://github.com/MoonshotAI/kimi-code-app/pull/62) [`946c196`](https://github.com/MoonshotAI/kimi-code-app/commit/946c1968c9d9c8d4a1eb33ea0d3ee233025819dd) Thanks [@liruifengv](https://github.com/liruifengv)! - 应用菜单新增「设置…」（快捷键 Cmd/Ctrl+,）和「检查更新…」:检查到有新版本时可直接下载,结果通过原生弹窗反馈。

- [#44](https://github.com/MoonshotAI/kimi-code-app/pull/44) [`e6c96c7`](https://github.com/MoonshotAI/kimi-code-app/commit/e6c96c74d727eb9c7206fbf8533cbb9e582fe8d0) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复 macOS 上会话菜单打开后，点击窗口顶部拖拽区域（聊天标题栏、侧栏标题栏等）无法关闭菜单的问题。

- [#51](https://github.com/MoonshotAI/kimi-code-app/pull/51) [`2cb8bc2`](https://github.com/MoonshotAI/kimi-code-app/commit/2cb8bc2486d6c80f0d5b4ca316510d277693ac53) Thanks [@liruifengv](https://github.com/liruifengv)! - macOS 上支持 Cmd+W 关闭窗口：关窗后应用隐藏在后台驻留，从 Dock 或托盘重新打开即时响应。

- [#57](https://github.com/MoonshotAI/kimi-code-app/pull/57) [`6fdf4bc`](https://github.com/MoonshotAI/kimi-code-app/commit/6fdf4bc68490ee963d4284596c3fb24440fa523f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 定时提醒消息重新排版：标题、原始 cron 表达式、触发状态收进气泡右上方的一行浅灰标签（任务 ID 移到悬停提示），气泡下方只保留触发时间。

- [#54](https://github.com/MoonshotAI/kimi-code-app/pull/54) [`10dc455`](https://github.com/MoonshotAI/kimi-code-app/commit/10dc455ea1588bbddf9d48399bba552b72768c7f) Thanks [@liruifengv](https://github.com/liruifengv)! - 新增桌面宠物「小蓝」（仅 macOS）：官方动态形象常驻桌面，平时会眨眼、左顾右盼，点一下会随机做动作，可以拖到任意位置，View 菜单可开关。

- [#63](https://github.com/MoonshotAI/kimi-code-app/pull/63) [`aeebb44`](https://github.com/MoonshotAI/kimi-code-app/commit/aeebb44c913f8684238a6696ca9f8aff3e329dc3) Thanks [@liruifengv](https://github.com/liruifengv)! - 支持把文件夹直接拖到侧边栏创建工作区，可一次拖入多个。

- [#62](https://github.com/MoonshotAI/kimi-code-app/pull/62) [`946c196`](https://github.com/MoonshotAI/kimi-code-app/commit/946c1968c9d9c8d4a1eb33ea0d3ee233025819dd) Thanks [@liruifengv](https://github.com/liruifengv)! - 系统菜单新增「文件」菜单:新建会话(⌘N)可直接使用,新建窗口(⇧⌘N)、打开文件夹…(⌘O)先行展示(功能后续接入),「关闭窗口」(⌘W)移至该菜单。

- [#62](https://github.com/MoonshotAI/kimi-code-app/pull/62) [`946c196`](https://github.com/MoonshotAI/kimi-code-app/commit/946c1968c9d9c8d4a1eb33ea0d3ee233025819dd) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复系统菜单中「关于」「退出」等菜单项显示为内部包名 kimi-code-app 的问题,现在正确显示 Kimi Code。

- [#58](https://github.com/MoonshotAI/kimi-code-app/pull/58) [`a3c0f09`](https://github.com/MoonshotAI/kimi-code-app/commit/a3c0f097dbeca0ad8c075e84357d412949e24621) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复多个输入框在中文输入法下按回车确认候选词会直接提交的问题，涉及会话与工作空间重命名、会话搜索、提问与审批回复、模型选择和添加工作空间。

- [#62](https://github.com/MoonshotAI/kimi-code-app/pull/62) [`946c196`](https://github.com/MoonshotAI/kimi-code-app/commit/946c1968c9d9c8d4a1eb33ea0d3ee233025819dd) Thanks [@liruifengv](https://github.com/liruifengv)! - 系统菜单新增「帮助」菜单,可直接打开 Kimi Code 文档和控制台(网页)。

- [#63](https://github.com/MoonshotAI/kimi-code-app/pull/63) [`aeebb44`](https://github.com/MoonshotAI/kimi-code-app/commit/aeebb44c913f8684238a6696ca9f8aff3e329dc3) Thanks [@liruifengv](https://github.com/liruifengv)! - 新建工作区后，侧边栏会以选中底色标出该工作区行；切换会话或发出第一条消息后恢复。

- [#45](https://github.com/MoonshotAI/kimi-code-app/pull/45) [`48f01c4`](https://github.com/MoonshotAI/kimi-code-app/commit/48f01c46be88a9967937aecf49433a996969efe2) Thanks [@chengluyu](https://github.com/chengluyu)! - 会话标题右侧菜单、工作区菜单和对话菜单打开时，加入与模型切换器一致的弹出动画。

- [#49](https://github.com/MoonshotAI/kimi-code-app/pull/49) [`96d9890`](https://github.com/MoonshotAI/kimi-code-app/commit/96d9890d22999d1a1c64c899cc46dc171d1349ac) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复新增工作区在侧栏被排到最后的问题，新增后会显示在最上面。

- [#61](https://github.com/MoonshotAI/kimi-code-app/pull/61) [`4e114e9`](https://github.com/MoonshotAI/kimi-code-app/commit/4e114e993cc95aa69ba71b665b4f63dd959814e7) Thanks [@liruifengv](https://github.com/liruifengv)! - 移除设置中的黑色主题色选项，界面主题色统一为蓝色。

- [#45](https://github.com/MoonshotAI/kimi-code-app/pull/45) [`48f01c4`](https://github.com/MoonshotAI/kimi-code-app/commit/48f01c46be88a9967937aecf49433a996969efe2) Thanks [@chengluyu](https://github.com/chengluyu)! - 右键点击侧栏中的对话项时，可打开与 ⋯ 按钮相同的会话菜单。

- [#56](https://github.com/MoonshotAI/kimi-code-app/pull/56) [`4086a24`](https://github.com/MoonshotAI/kimi-code-app/commit/4086a24a0ab64a0ef6f2f75d5829a381ab78289f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 修复会话运行中界面卡顿、操作响应缓慢的问题，会话和历史较多时改善尤其明显。

- [#50](https://github.com/MoonshotAI/kimi-code-app/pull/50) [`a142fae`](https://github.com/MoonshotAI/kimi-code-app/commit/a142faeec1bc283dbf9ce9f560f66c62836d655e) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复等待审批或回答问题期间思考计时仍在走、且最终时长计入等待时间的问题。

- [#52](https://github.com/MoonshotAI/kimi-code-app/pull/52) [`4496406`](https://github.com/MoonshotAI/kimi-code-app/commit/4496406cfe43172b8d91e8b58a3e65334ce1f47a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 每轮回复结束后，思考过程、工具调用等中间内容自动折叠成一行「已工作 Ns」，消息流只保留最终正文，点击该行可展开查看完整过程。

- [#43](https://github.com/MoonshotAI/kimi-code-app/pull/43) [`f9f6a4c`](https://github.com/MoonshotAI/kimi-code-app/commit/f9f6a4c9268be2ce3f9fbc0641e402043bc4de53) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复工具调用行里小写字母降部（如 j、p、g、y）被截断显示不全的问题。

- [#51](https://github.com/MoonshotAI/kimi-code-app/pull/51) [`2cb8bc2`](https://github.com/MoonshotAI/kimi-code-app/commit/2cb8bc2486d6c80f0d5b4ca316510d277693ac53) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复点击托盘菜单或系统通知中的会话无法跳转打开的问题。

- [#53](https://github.com/MoonshotAI/kimi-code-app/pull/53) [`57b0b4c`](https://github.com/MoonshotAI/kimi-code-app/commit/57b0b4c0bdf5afa952be65024fdbcf3d22631130) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 发送的图片和视频在消息气泡里显示为圆角缩略图，不再显示文件名；点击弹出浮窗预览，视频可直接播放。

- [#49](https://github.com/MoonshotAI/kimi-code-app/pull/49) [`96d9890`](https://github.com/MoonshotAI/kimi-code-app/commit/96d9890d22999d1a1c64c899cc46dc171d1349ac) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复点击正在运行的会话后，其所在工作区在侧栏突然跳到最上面的问题。

## 0.0.6

### Patch Changes

- [#46](https://github.com/MoonshotAI/kimi-code-app/pull/46) [`7ac176f`](https://github.com/MoonshotAI/kimi-code-app/commit/7ac176f9a9ff71821b637d23e53e932874db63bc) Thanks [@liruifengv](https://github.com/liruifengv)! - 设置的高级页新增应用版本与构建时间展示和手动检查更新按钮，并将页面选项整理为版本与更新、数据与隐私、诊断三组。

- [#42](https://github.com/MoonshotAI/kimi-code-app/pull/42) [`177c68c`](https://github.com/MoonshotAI/kimi-code-app/commit/177c68c90effc14aa13d8c4462c6c4fdc2058f55) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复发送首条消息进入消息流、以及切换到其它会话后，输入框不会自动聚焦的问题。

- [#41](https://github.com/MoonshotAI/kimi-code-app/pull/41) [`7d7365d`](https://github.com/MoonshotAI/kimi-code-app/commit/7d7365dd439577b6dbf380e7df40673c08e4dd05) Thanks [@liruifengv](https://github.com/liruifengv)! - 窗口标题与应用内各处的品牌名统一为「Kimi Code」。

- [#46](https://github.com/MoonshotAI/kimi-code-app/pull/46) [`7ac176f`](https://github.com/MoonshotAI/kimi-code-app/commit/7ac176f9a9ff71821b637d23e53e932874db63bc) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复设置里服务端版本错误显示为应用版本的问题，现在正确显示内嵌核心引擎的版本。

- [#37](https://github.com/MoonshotAI/kimi-code-app/pull/37) [`7c90df8`](https://github.com/MoonshotAI/kimi-code-app/commit/7c90df89815e0c56fc0cfbc2eec830cb1ffb347f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 修复对话中读取视频文件后播放器黑屏、无法预览内容的问题。

- [#40](https://github.com/MoonshotAI/kimi-code-app/pull/40) [`a2c4ed8`](https://github.com/MoonshotAI/kimi-code-app/commit/a2c4ed86225bd3bdcf5706f21e7a6dc337bd73ba) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 修复系统提醒注入把回合切断、导致连续活动被折成多行的问题，现在一整段活动正常折成一行。

- [#40](https://github.com/MoonshotAI/kimi-code-app/pull/40) [`a2c4ed8`](https://github.com/MoonshotAI/kimi-code-app/commit/a2c4ed86225bd3bdcf5706f21e7a6dc337bd73ba) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 修复进行中的摘要会把还在运行的工具提前计入「已完成」统计的问题。

- [#47](https://github.com/MoonshotAI/kimi-code-app/pull/47) [`e48bbf5`](https://github.com/MoonshotAI/kimi-code-app/commit/e48bbf5e01f2e1fb6e3d35bd11c7c5267a9ef3b3) Thanks [@liruifengv](https://github.com/liruifengv)! - 使用 API Key 接入 Kimi 编程模型时，会自动获取最新的模型列表。

- [#47](https://github.com/MoonshotAI/kimi-code-app/pull/47) [`e48bbf5`](https://github.com/MoonshotAI/kimi-code-app/commit/e48bbf5e01f2e1fb6e3d35bd11c7c5267a9ef3b3) Thanks [@liruifengv](https://github.com/liruifengv)! - 模型选择菜单新增提示：切换模型或思考强度会使已有的提示词缓存失效，建议新建对话以避免额外 token 消耗。

- [#47](https://github.com/MoonshotAI/kimi-code-app/pull/47) [`e48bbf5`](https://github.com/MoonshotAI/kimi-code-app/commit/e48bbf5e01f2e1fb6e3d35bd11c7c5267a9ef3b3) Thanks [@liruifengv](https://github.com/liruifengv)! - 修正自动与 YOLO 权限模式的说明文案，与其实际行为一致。

- [#47](https://github.com/MoonshotAI/kimi-code-app/pull/47) [`e48bbf5`](https://github.com/MoonshotAI/kimi-code-app/commit/e48bbf5e01f2e1fb6e3d35bd11c7c5267a9ef3b3) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复排队待发的消息被自动补发时可能携带过期附件的问题。

- [#47](https://github.com/MoonshotAI/kimi-code-app/pull/47) [`e48bbf5`](https://github.com/MoonshotAI/kimi-code-app/commit/e48bbf5e01f2e1fb6e3d35bd11c7c5267a9ef3b3) Thanks [@liruifengv](https://github.com/liruifengv)! - 思考强度改为按会话生效：每个会话保持自己的设置，切换会话或模型时互不影响。

- [#36](https://github.com/MoonshotAI/kimi-code-app/pull/36) [`58636df`](https://github.com/MoonshotAI/kimi-code-app/commit/58636dffa767ae386b7757fa6ba769c30fc5ae88) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 侧边栏多个会话同时运行时，加载动画现在保持同步转动。

- [#47](https://github.com/MoonshotAI/kimi-code-app/pull/47) [`e48bbf5`](https://github.com/MoonshotAI/kimi-code-app/commit/e48bbf5e01f2e1fb6e3d35bd11c7c5267a9ef3b3) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复在符号链接目录下的问题：AGENTS.md 无法生效、文件状态读取失败。

- [#39](https://github.com/MoonshotAI/kimi-code-app/pull/39) [`7b7ff5f`](https://github.com/MoonshotAI/kimi-code-app/commit/7b7ff5f1433b8f9bec60e69f8d34f74b8dd95050) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Mac 菜单栏图标旁现在会显示未读、待审批和待回答的总数，点开托盘菜单可按会话逐条查看并直接跳转到对应会话，菜单语言跟随应用语言设置。

- [#40](https://github.com/MoonshotAI/kimi-code-app/pull/40) [`a2c4ed8`](https://github.com/MoonshotAI/kimi-code-app/commit/a2c4ed86225bd3bdcf5706f21e7a6dc337bd73ba) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 连续的思考与工具调用自动折叠成一行摘要（如「读取了 2 个文件 · 运行了 5 条命令 · 26.8s」），进行中实时展开直播、结束后自动收起，消息流更安静。

- [#35](https://github.com/MoonshotAI/kimi-code-app/pull/35) [`aeb9384`](https://github.com/MoonshotAI/kimi-code-app/commit/aeb93843770d2d0f563015d99e342cb3c0bd3c89) Thanks [@wbxl2000](https://github.com/wbxl2000)! - 聊天中的宽表格默认保持在正文列宽内展示，被截断时右缘有渐隐提示，鼠标悬停后点右上角的按钮即可加宽，再点一次恢复。

## 0.0.5

### Patch Changes

- [#16](https://github.com/MoonshotAI/kimi-code-app/pull/16) [`004f2c1`](https://github.com/MoonshotAI/kimi-code-app/commit/004f2c18dd9710ac8818561fd6c3872265eb1c65) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复滚动时聊天消息从输入框下方透出来的问题。

- [#9](https://github.com/MoonshotAI/kimi-code-app/pull/9) [`05de3b8`](https://github.com/MoonshotAI/kimi-code-app/commit/05de3b843cc905506d948b8fafda5fc37ccca555) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复代码差异文件列表中，以点开头的隐藏文件路径标点位置错乱的问题。

- [#32](https://github.com/MoonshotAI/kimi-code-app/pull/32) [`7ca7c46`](https://github.com/MoonshotAI/kimi-code-app/commit/7ca7c463d783c66680c8bd776ec71339b005c1ab) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复深色主题搭配黑色主题色时，主要按钮白底白字看不清的问题。

- [#33](https://github.com/MoonshotAI/kimi-code-app/pull/33) [`920c389`](https://github.com/MoonshotAI/kimi-code-app/commit/920c389ecca712550eeeff593cc97836455d2100) Thanks [@chengluyu](https://github.com/chengluyu)! - 「打开方式」菜单新增 kitty 终端，可直接用它打开当前工作目录。

- [#33](https://github.com/MoonshotAI/kimi-code-app/pull/33) [`920c389`](https://github.com/MoonshotAI/kimi-code-app/commit/920c389ecca712550eeeff593cc97836455d2100) Thanks [@chengluyu](https://github.com/chengluyu)! - 「打开方式」菜单新增 VS Code Insiders，可直接用它打开当前工作目录。

- [#34](https://github.com/MoonshotAI/kimi-code-app/pull/34) [`f653b6b`](https://github.com/MoonshotAI/kimi-code-app/commit/f653b6bd248b1c93261212a3e0bcfb7789d17f4f) Thanks [@liruifengv](https://github.com/liruifengv)! - 重新设计会话中的工具调用展示：每种工具都有贴合内容的专属样式，同种工具的连续调用合并为一句自然语言摘要（如“读取了 3 个文件”）并在完成后自动收起，子代理以独立卡片呈现、点击直达详情面板。

- [#32](https://github.com/MoonshotAI/kimi-code-app/pull/32) [`7ca7c46`](https://github.com/MoonshotAI/kimi-code-app/commit/7ca7c463d783c66680c8bd776ec71339b005c1ab) Thanks [@liruifengv](https://github.com/liruifengv)! - 重新设计审批与提问卡片：白色浮起圆角卡片，标题改为更大的深色纯文字；操作按钮按 1-4 从左到右排列，数字直接标在按钮上，主要操作是主题蓝实心按钮；写文件审批显示语法高亮的内容预览，编辑文件审批显示语法高亮的行级 diff，内容较多时默认 24 行内滚动、可一键放大撑满阅读；plan 的方案选项固定在计划正文下方（描述固定第二行完整显示），不会被长文淹没，还可以一键放大阅读全文；plan 文件路径渲染成链接，点击在右侧栏预览计划内容；卡片收起后点击整条即可展开；提问卡的标题就是问题本身，新增关闭按钮，选项支持 ↑↓ 方向键选择、空格勾选（多选）、Enter 确认；运行危险命令（如 rm -rf、sudo、强推）时审批卡片会显示危险提示。

- [#30](https://github.com/MoonshotAI/kimi-code-app/pull/30) [`8d0a46e`](https://github.com/MoonshotAI/kimi-code-app/commit/8d0a46e6e13bbb4e4ffba9826634749d93dc3b91) Thanks [@liruifengv](https://github.com/liruifengv)! - 读取、编辑和写入文件工具的卡片展开后显示代码内容，并按文件类型语法高亮；读取结果带真实行号。

## 0.0.4

### Patch Changes

- [#27](https://github.com/MoonshotAI/kimi-code-app/pull/27) [`c1caec3`](https://github.com/MoonshotAI/kimi-code-app/commit/c1caec399d6feef4d4f4a6d69b12605d76757e80) Thanks [@liruifengv](https://github.com/liruifengv)! - 思考过程改为在对话中内联折叠展示，流式时显示"思考中"状态和计秒，点击即可展开查看全文，思考完成后自动收起并显示用时，不再打开右侧面板。

## 0.0.3

### Patch Changes

- [#26](https://github.com/MoonshotAI/kimi-code-app/pull/26) [`034c432`](https://github.com/MoonshotAI/kimi-code-app/commit/034c432d3f849323730271b330870d568c6d6472) Thanks [@liruifengv](https://github.com/liruifengv)! - 支持自动更新：发现新版本后侧栏会出现更新提示，点击下载、下载完成后重启即可完成升级。

- [#22](https://github.com/MoonshotAI/kimi-code-app/pull/22) [`38f6ac6`](https://github.com/MoonshotAI/kimi-code-app/commit/38f6ac6a2298bb4383ee740dc6c502433b6a65fc) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复按 Esc 的连坐打断：关闭弹窗、问答卡或输入框下拉菜单时，不再同时打断正在输出的会话。

- [#24](https://github.com/MoonshotAI/kimi-code-app/pull/24) [`015c299`](https://github.com/MoonshotAI/kimi-code-app/commit/015c299235c22e1a7150ac9c074abc22ef04c19c) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复使用过程中可能突然弹出主进程错误弹窗的问题；桌面端运行日志现在会保存到本地文件，便于排查问题。

- [#25](https://github.com/MoonshotAI/kimi-code-app/pull/25) [`50be936`](https://github.com/MoonshotAI/kimi-code-app/commit/50be93649c1f5727131e92e72a5947aa3fdf0cb9) Thanks [@liruifengv](https://github.com/liruifengv)! - 重新设计输入框里的模型选择器及下拉面板：展开有弹出动画、箭头翻转，思考等级切换与设置页统一为滑动分段控件，支持下拉内方向键选择，键盘操作有清晰的焦点提示。

- [#23](https://github.com/MoonshotAI/kimi-code-app/pull/23) [`a7d3961`](https://github.com/MoonshotAI/kimi-code-app/commit/a7d396196d35d339e378ab2d4bc2d51a0d070346) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an "open in" control to the chat header: open the current workspace in a detected editor or terminal (VS Code, Cursor, Zed, Finder, Terminal, iTerm2, Ghostty, Warp, Xcode on macOS), with a matching default-app select in Settings.

- [#19](https://github.com/MoonshotAI/kimi-code-app/pull/19) [`d857232`](https://github.com/MoonshotAI/kimi-code-app/commit/d85723243253b50e803a07c15975af9cbc62f527) Thanks [@liruifengv](https://github.com/liruifengv)! - 重新设计会话搜索弹窗：关键词高亮更柔和，空结果或无会话时展示占位提示。

- [#21](https://github.com/MoonshotAI/kimi-code-app/pull/21) [`d8b150f`](https://github.com/MoonshotAI/kimi-code-app/commit/d8b150f28584f6fb385cb118285f95bf2d5bcfd2) Thanks [@liruifengv](https://github.com/liruifengv)! - 重新设计模型选择弹窗，并统一所有弹窗的版式：标题栏、搜索框（支持一键清除）、列表与底部快捷键栏采用同一套样式，当前选择以中性底色和对勾标记，键盘上下选择时列表自动跟随滚动。

## 0.0.2

### Patch Changes

- [#17](https://github.com/MoonshotAI/kimi-code-app/pull/17) [`993afae`](https://github.com/MoonshotAI/kimi-code-app/commit/993afaeab2a96bfb70bfd5aeaf87cad7002d1351) Thanks [@liruifengv](https://github.com/liruifengv)! - 应用图标更换为新的蓝色机器人标识。

- [#17](https://github.com/MoonshotAI/kimi-code-app/pull/17) [`993afae`](https://github.com/MoonshotAI/kimi-code-app/commit/993afaeab2a96bfb70bfd5aeaf87cad7002d1351) Thanks [@liruifengv](https://github.com/liruifengv)! - 侧边栏顶部的品牌标识更换为新的机器人形象，眨眼和左右看的动效保留。

- [#17](https://github.com/MoonshotAI/kimi-code-app/pull/17) [`993afae`](https://github.com/MoonshotAI/kimi-code-app/commit/993afaeab2a96bfb70bfd5aeaf87cad7002d1351) Thanks [@liruifengv](https://github.com/liruifengv)! - 系统状态栏图标改为单色剪影，自动适配浅色和深色菜单栏。

- [#17](https://github.com/MoonshotAI/kimi-code-app/pull/17) [`993afae`](https://github.com/MoonshotAI/kimi-code-app/commit/993afaeab2a96bfb70bfd5aeaf87cad7002d1351) Thanks [@liruifengv](https://github.com/liruifengv)! - 新增系统托盘常驻图标，点击托盘图标弹出菜单，可显示主窗口或退出应用。

## 0.0.1

### Patch Changes

- [#13](https://github.com/MoonshotAI/kimi-code-app/pull/13) [`810eeeb`](https://github.com/MoonshotAI/kimi-code-app/commit/810eeebc1ec8ad5d9b934309d789f905570d43b6) Thanks [@chengluyu](https://github.com/chengluyu)! - 聊天输入框关闭浏览器自动填充和拼写检查，输入时不再出现自动填充建议和拼写红线。

- [#2](https://github.com/MoonshotAI/kimi-code-app/pull/2) [`29cf4a6`](https://github.com/MoonshotAI/kimi-code-app/commit/29cf4a6af5bd16d102db2343c71a052e5e00e3e4) Thanks [@chengluyu](https://github.com/chengluyu)! - 修复暗色主题下行内代码看不清的问题，正文文字提亮，侧边栏配色更沉稳。

- [#12](https://github.com/MoonshotAI/kimi-code-app/pull/12) [`e683222`](https://github.com/MoonshotAI/kimi-code-app/commit/e68322298ef432825c899a4e1d8b6fffd4855f2b) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复同一文件夹因路径写法不同（大小写、斜杠差异）而重复显示为多个工作空间的问题。

- [#8](https://github.com/MoonshotAI/kimi-code-app/pull/8) [`7eb005f`](https://github.com/MoonshotAI/kimi-code-app/commit/7eb005fed49a18bf26262defb78160c5c60e66b2) Thanks [@liruifengv](https://github.com/liruifengv)! - 新建对话的空页面现在会展示 Kimi 复古电脑动画，并随明暗主题自动变色。

- [#14](https://github.com/MoonshotAI/kimi-code-app/pull/14) [`62609d2`](https://github.com/MoonshotAI/kimi-code-app/commit/62609d214afc05472ae51d8e7863db846e73e196) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复新建会话等待页顶部无法拖拽窗口的问题。

- [#14](https://github.com/MoonshotAI/kimi-code-app/pull/14) [`62609d2`](https://github.com/MoonshotAI/kimi-code-app/commit/62609d214afc05472ae51d8e7863db846e73e196) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复窗口左上角红绿灯与侧栏开关按钮的对齐问题：红绿灯垂直位置偏低，按钮与红绿灯间距过近。

- [#12](https://github.com/MoonshotAI/kimi-code-app/pull/12) [`e683222`](https://github.com/MoonshotAI/kimi-code-app/commit/e68322298ef432825c899a4e1d8b6fffd4855f2b) Thanks [@liruifengv](https://github.com/liruifengv)! - 工作空间列表和添加工作空间的目录选择中不再显示 git 分支信息。

- [#7](https://github.com/MoonshotAI/kimi-code-app/pull/7) [`be9ccd9`](https://github.com/MoonshotAI/kimi-code-app/commit/be9ccd9ec8522ae5bb9994c87ea438ceb9529695) Thanks [@liruifengv](https://github.com/liruifengv)! - 修复会话列表在回答过程中随每一步频繁跳动重排的问题。
