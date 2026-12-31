# @moonshot-ai/kimi-code

## 2.12.0

### Minor Changes

- [#7291](https://github.com/MoonshotAI/kimi-code/pull/7291) [`eded104`](https://github.com/MoonshotAI/kimi-code/commit/eded104912e07180b289a898ebfb39d7af3d35b7) Thanks [@RealKai42](https://github.com/RealKai42)! - Add `/undo` to `kimi acp`, so a session in an editor can go on after the provider rejects a message. A skill named `undo` or `compact` now runs only as `/skill:undo` or `/skill:compact` there.

- [#7248](https://github.com/MoonshotAI/kimi-code/pull/7248) [`7f16498`](https://github.com/MoonshotAI/kimi-code/commit/7f16498ba6ffc30bdd3547493dd15b7d13a21e84) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a Chinese interface to the terminal UI. Pick 简体中文 under `Language` in `/settings` to switch.

- [#7241](https://github.com/MoonshotAI/kimi-code/pull/7241) [`29c3bd6`](https://github.com/MoonshotAI/kimi-code/commit/29c3bd63126c2e9bbbff6d306b3c6fd1ad555c9e) Thanks [@RealKai42](https://github.com/RealKai42)! - Show an input box in the fullscreen terminal UI while the program is still loading, and keep what is typed into it.

- [#7504](https://github.com/MoonshotAI/kimi-code/pull/7504) [`0eee75d`](https://github.com/MoonshotAI/kimi-code/commit/0eee75d918499e8ef1e0f88776192aa950e05970) Thanks [@sailist](https://github.com/sailist)! - Enable prompt prediction by default in the TUI and honor `[prompt_prediction] enabled` in `config.toml` to turn it off; remove the `prompt_prediction` experimental toggle and `KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION`.

- [#6769](https://github.com/MoonshotAI/kimi-code/pull/6769) [`8026418`](https://github.com/MoonshotAI/kimi-code/commit/80264186bbbca56273251ee3ca2b82c02426c3e8) Thanks [@7Sageer](https://github.com/7Sageer)! - Read images and videos directly with `Read` in new sessions instead of the separate `ReadMediaFile` tool. Update permission rules and hook matchers that target `ReadMediaFile` to target `Read`.

- [#6908](https://github.com/MoonshotAI/kimi-code/pull/6908) [`de9c1c0`](https://github.com/MoonshotAI/kimi-code/commit/de9c1c0a9ba3b12ac467cea7b4d662dbe41204ce) Thanks [@sailist](https://github.com/sailist)! - Replace forced session lock takeover with cooperative handoff requests, a confirmation step before ending another instance's background tasks, specific notices when takeover is declined or times out, and a read-only banner after this window loses the session.

- [#7056](https://github.com/MoonshotAI/kimi-code/pull/7056) [`544c702`](https://github.com/MoonshotAI/kimi-code/commit/544c70251efc5038662c1ab50be5bfba72596198) Thanks [@Aries-441](https://github.com/Aries-441)! - Change `AgentSwarm` launches to start one subagent first and resume the 700 ms cadence after its first streamed model output or a 10 second timeout (or immediately on leader failure), replacing the previous immediate five-subagent launch burst to reuse prefix cache across first requests.

### Patch Changes

- [#7020](https://github.com/MoonshotAI/kimi-code/pull/7020) [`22f1646`](https://github.com/MoonshotAI/kimi-code/commit/22f1646d2ca412858f4ecb8ac7ba0a3b5e9a1592) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the arguments of an MCP call and the content of a file write in ACP approval requests.

- [#7282](https://github.com/MoonshotAI/kimi-code/pull/7282) [`4f3b3b6`](https://github.com/MoonshotAI/kimi-code/commit/4f3b3b6beed20911fa5470c1a4f625af8ca2337a) Thanks [@RealKai42](https://github.com/RealKai42)! - Ask every question in `kimi acp` editors that do not support forms, instead of only the first one.

- [#7020](https://github.com/MoonshotAI/kimi-code/pull/7020) [`22f1646`](https://github.com/MoonshotAI/kimi-code/commit/22f1646d2ca412858f4ecb8ac7ba0a3b5e9a1592) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` ending a prompt early when a background command finishes while the agent still works, and let cancel stop turns the agent started on its own.

- [#7140](https://github.com/MoonshotAI/kimi-code/pull/7140) [`73653c4`](https://github.com/MoonshotAI/kimi-code/commit/73653c4901d6cd16f1129eaf15860858d9cd38df) Thanks [@RealKai42](https://github.com/RealKai42)! - Say why a request fails in `kimi acp`, instead of "Internal error", when a session is being deleted or is forked during a compaction.

- [#7154](https://github.com/MoonshotAI/kimi-code/pull/7154) [`7d012d4`](https://github.com/MoonshotAI/kimi-code/commit/7d012d4828253b8df2094ccbc1c9233d003eff40) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a new command replacing the card of an older one in `kimi acp` when the conversation is compacted in the middle of an answer.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` leaving a running tool card or question open, or keeping the session open, when an editor closes a session that is working or still loading.

- [#7176](https://github.com/MoonshotAI/kimi-code/pull/7176) [`252908c`](https://github.com/MoonshotAI/kimi-code/commit/252908cd3814269bd461ef2d15c89a72315a8a7c) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` answering a message with an internal error, or failing to delete the session, when the session is closed or deleted while an attached image is still being prepared.

- [#7305](https://github.com/MoonshotAI/kimi-code/pull/7305) [`dfe0e2c`](https://github.com/MoonshotAI/kimi-code/commit/dfe0e2cb85a7731c5d88048c27fb658399ca0a18) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the files mentioned in `/compact` in editors connected through `kimi acp`, and show the same card titles after a session is reopened there.

- [#6992](https://github.com/MoonshotAI/kimi-code/pull/6992) [`b301689`](https://github.com/MoonshotAI/kimi-code/commit/b301689e8edefbf63987905d85a26953dff8848a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `/compact` in editors that use `kimi acp` ending before the compaction is done and ignoring cancel.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` refusing messages and ignoring cancel while the conversation is compacted after an answer.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep compaction messages apart from the answer, and update the context usage after a compaction or a model switch, in editors that use `kimi acp`.

- [#7004](https://github.com/MoonshotAI/kimi-code/pull/7004) [`02a531f`](https://github.com/MoonshotAI/kimi-code/commit/02a531fd7d82c3802ff6cb0b79317e7b6d31dbca) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the thinking level that `kimi acp` shows after a model switch, which could be one the new model does not support. An unknown model, or a working directory that does not exist, is now reported as an invalid value instead of an internal error.

- [#7198](https://github.com/MoonshotAI/kimi-code/pull/7198) [`6a90d00`](https://github.com/MoonshotAI/kimi-code/commit/6a90d008067c5090cb57b7b562f4c94931d9edb7) Thanks [@RealKai42](https://github.com/RealKai42)! - Show configuration warnings in your editor when you use `kimi acp`, for example that a mistake in `[permission]` made Kimi Code ignore your permission rules, and say why when a `config.toml` that cannot be read leads to a sign-in request.

- [#7243](https://github.com/MoonshotAI/kimi-code/pull/7243) [`9b71280`](https://github.com/MoonshotAI/kimi-code/commit/9b71280195198400630aa4c4a7b6a48c4bb4ac42) Thanks [@RealKai42](https://github.com/RealKai42)! - Mark a tool card as failed in `kimi acp` when the model request is cut off while the call is still being written, instead of leaving it running forever, and show the cards of unfinished calls correctly after an editor reopens the session.

- [#7020](https://github.com/MoonshotAI/kimi-code/pull/7020) [`22f1646`](https://github.com/MoonshotAI/kimi-code/commit/22f1646d2ca412858f4ecb8ac7ba0a3b5e9a1592) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a session refusing every later message after a message is cancelled just as it starts.

- [#7305](https://github.com/MoonshotAI/kimi-code/pull/7305) [`dfe0e2c`](https://github.com/MoonshotAI/kimi-code/commit/dfe0e2cb85a7731c5d88048c27fb658399ca0a18) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` losing the part of an answer already shown when a signal ends it in the middle of that answer. `SessionEnd` hooks now also run when `kimi acp` exits.

- [#7190](https://github.com/MoonshotAI/kimi-code/pull/7190) [`f66c57b`](https://github.com/MoonshotAI/kimi-code/commit/f66c57b5ce6c503afed50324309db277a8893a9f) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop `kimi acp` from reporting a failed compaction as cancelled before saying why it failed.

- [#7004](https://github.com/MoonshotAI/kimi-code/pull/7004) [`02a531f`](https://github.com/MoonshotAI/kimi-code/commit/02a531fd7d82c3802ff6cb0b79317e7b6d31dbca) Thanks [@RealKai42](https://github.com/RealKai42)! - Reduce the updates `kimi acp` sends while the model writes long tool arguments and when several sessions are open.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the context usage of a forked session in editors that use `kimi acp`.

- [#7170](https://github.com/MoonshotAI/kimi-code/pull/7170) [`4ad4e4e`](https://github.com/MoonshotAI/kimi-code/commit/4ad4e4e150e1217b9ab4de2d925d331af467df09) Thanks [@RealKai42](https://github.com/RealKai42)! - Show a warning when an editor reopens a session through `kimi acp` and reading back its earlier messages fails, instead of leaving them out silently.

- [#7074](https://github.com/MoonshotAI/kimi-code/pull/7074) [`20ed63e`](https://github.com/MoonshotAI/kimi-code/commit/20ed63ef19a830659d3eba64d7cf7d6f1cf26097) Thanks [@RealKai42](https://github.com/RealKai42)! - Show why a hook blocked a prompt, and warn when a hook cannot run, in editors that use `kimi acp`.

- [#6921](https://github.com/MoonshotAI/kimi-code/pull/6921) [`74a989a`](https://github.com/MoonshotAI/kimi-code/commit/74a989ae55143f1dbb81c5ed157daeffc6b8eed0) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` ignoring `--agent`, `--agent-file` and `--skills-dir`.

- [#7074](https://github.com/MoonshotAI/kimi-code/pull/7074) [`20ed63e`](https://github.com/MoonshotAI/kimi-code/commit/20ed63ef19a830659d3eba64d7cf7d6f1cf26097) Thanks [@RealKai42](https://github.com/RealKai42)! - List the sessions of a folder in editors that use `kimi acp` when the folder is opened through a symbolic link.

- [#7269](https://github.com/MoonshotAI/kimi-code/pull/7269) [`2aca894`](https://github.com/MoonshotAI/kimi-code/commit/2aca894ea1d3c18d46806a23a5ce0d0eb6ce679c) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop showing a broken character at the start of long live command output in `kimi acp` editors.

- [#7074](https://github.com/MoonshotAI/kimi-code/pull/7074) [`20ed63e`](https://github.com/MoonshotAI/kimi-code/commit/20ed63ef19a830659d3eba64d7cf7d6f1cf26097) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the messages from before a compaction when an editor that uses `kimi acp` reopens a session.

- [#6925](https://github.com/MoonshotAI/kimi-code/pull/6925) [`5ded4a7`](https://github.com/MoonshotAI/kimi-code/commit/5ded4a790672448abf05c21218339c6c22b8d4fd) Thanks [@RealKai42](https://github.com/RealKai42)! - Make `kimi acp` refuse to load or resume a session from a directory other than its own, instead of silently working in the original directory. To open it, pass the `cwd` that `session/list` returns. After moving or renaming a project folder, create a link at the old path that points to the new location to open its earlier sessions.

- [#7020](https://github.com/MoonshotAI/kimi-code/pull/7020) [`22f1646`](https://github.com/MoonshotAI/kimi-code/commit/22f1646d2ca412858f4ecb8ac7ba0a3b5e9a1592) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` no longer showing the rest of a turn the agent started on its own when the editor loads the session again meanwhile.

- [#7004](https://github.com/MoonshotAI/kimi-code/pull/7004) [`02a531f`](https://github.com/MoonshotAI/kimi-code/commit/02a531fd7d82c3802ff6cb0b79317e7b6d31dbca) Thanks [@RealKai42](https://github.com/RealKai42)! - Tell editors that use `kimi acp` when the model's output limit cut a reply short, instead of reporting it as finished.

- [#7316](https://github.com/MoonshotAI/kimi-code/pull/7316) [`3d51354`](https://github.com/MoonshotAI/kimi-code/commit/3d513543f12df04a51909cc87e0a88ed0729414b) Thanks [@RealKai42](https://github.com/RealKai42)! - Show a warning in editors connected through `kimi acp` when an MCP server does not start or stays disconnected.

- [#7316](https://github.com/MoonshotAI/kimi-code/pull/7316) [`3d51354`](https://github.com/MoonshotAI/kimi-code/commit/3d513543f12df04a51909cc87e0a88ed0729414b) Thanks [@RealKai42](https://github.com/RealKai42)! - Show in editors why Kimi asks you to sign in when the environment variable for your API key is not set or no usable model is configured.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` ending in the wrong mode after quick mode changes, and missing a cancellation that arrives together with its prompt.

- [#7262](https://github.com/MoonshotAI/kimi-code/pull/7262) [`f607045`](https://github.com/MoonshotAI/kimi-code/commit/f6070459d7d762e34a39932037e153626bf07ffc) Thanks [@RealKai42](https://github.com/RealKai42)! - Start a model picked in a `kimi acp` session at the thinking level a new session on that model would use, instead of keeping the level of the previous model.

- [#7020](https://github.com/MoonshotAI/kimi-code/pull/7020) [`22f1646`](https://github.com/MoonshotAI/kimi-code/commit/22f1646d2ca412858f4ecb8ac7ba0a3b5e9a1592) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` answering with an internal error when another client holds the session or when Plan mode is already on.

- [#7285](https://github.com/MoonshotAI/kimi-code/pull/7285) [`8af3347`](https://github.com/MoonshotAI/kimi-code/commit/8af3347f7459a2e59b17556de53e55441783de38) Thanks [@RealKai42](https://github.com/RealKai42)! - Correct the description of Plan mode in `kimi acp` editors: commands and MCP tools can still run while planning.

- [#7285](https://github.com/MoonshotAI/kimi-code/pull/7285) [`8af3347`](https://github.com/MoonshotAI/kimi-code/commit/8af3347f7459a2e59b17556de53e55441783de38) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix an error when choosing Plan in `kimi acp` editors under an organization policy that does not allow manual approvals.

- [#7262](https://github.com/MoonshotAI/kimi-code/pull/7262) [`f607045`](https://github.com/MoonshotAI/kimi-code/commit/f6070459d7d762e34a39932037e153626bf07ffc) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop offering models and modes that the organization's policy blocks in `kimi acp` editors.

- [#7020](https://github.com/MoonshotAI/kimi-code/pull/7020) [`22f1646`](https://github.com/MoonshotAI/kimi-code/commit/22f1646d2ca412858f4ecb8ac7ba0a3b5e9a1592) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix plan mode and files outside the project failing in editors that only serve project files over ACP, such as Zed.

- [#7551](https://github.com/MoonshotAI/kimi-code/pull/7551) [`ed44488`](https://github.com/MoonshotAI/kimi-code/commit/ed44488c8316509b412f614dc81a5a32abb7ddaa) Thanks [@sailist](https://github.com/sailist)! - Disable prompt prediction by default when running `kimi acp`; set `[prompt_prediction] enabled = true` in `config.toml` to enable it.

- [#7282](https://github.com/MoonshotAI/kimi-code/pull/7282) [`4f3b3b6`](https://github.com/MoonshotAI/kimi-code/commit/4f3b3b6beed20911fa5470c1a4f625af8ca2337a) Thanks [@RealKai42](https://github.com/RealKai42)! - Answer messages sent in `kimi acp` editors while the agent works on a goal or reports a background task, instead of rejecting them.

- [#7299](https://github.com/MoonshotAI/kimi-code/pull/7299) [`abc67ea`](https://github.com/MoonshotAI/kimi-code/commit/abc67ea68fd5e1bcdd132601e151edbf9ae83a5f) Thanks [@RealKai42](https://github.com/RealKai42)! - Let editors connected through `kimi acp` open a file at the line the agent started reading from.

- [#6989](https://github.com/MoonshotAI/kimi-code/pull/6989) [`3afb312`](https://github.com/MoonshotAI/kimi-code/commit/3afb31273cf00cf728dba661acbd0699ab446ad8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` never picking up models added or removed by your providers.

- [#7215](https://github.com/MoonshotAI/kimi-code/pull/7215) [`d3084bb`](https://github.com/MoonshotAI/kimi-code/commit/d3084bb298ec18bc9e8a265ab27a5398e5cc272c) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix tool calls that stayed "in progress" for good when an editor reopens a session of `kimi acp` that is still at work: calls that had finished while another one was still running, and background commands that end after the session was resumed.

- [#7282](https://github.com/MoonshotAI/kimi-code/pull/7282) [`4f3b3b6`](https://github.com/MoonshotAI/kimi-code/commit/4f3b3b6beed20911fa5470c1a4f625af8ca2337a) Thanks [@RealKai42](https://github.com/RealKai42)! - Follow the MCP servers an ACP editor adds or removes when it reloads a session that is still open.

- [#7140](https://github.com/MoonshotAI/kimi-code/pull/7140) [`73653c4`](https://github.com/MoonshotAI/kimi-code/commit/73653c4901d6cd16f1129eaf15860858d9cd38df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` leaving a tool card spinning after an editor reopens a session whose command was still running or was cut off.

- [#7140](https://github.com/MoonshotAI/kimi-code/pull/7140) [`73653c4`](https://github.com/MoonshotAI/kimi-code/commit/73653c4901d6cd16f1129eaf15860858d9cd38df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` asking again for the approval of an abandoned prompt when an editor reopens a session that is still answering.

- [#7027](https://github.com/MoonshotAI/kimi-code/pull/7027) [`5ec0d5a`](https://github.com/MoonshotAI/kimi-code/commit/5ec0d5aaae7d2c4fd484e953b6672480f86d1f6b) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` asking you to sign in after a provider removes your default model, and tell you to choose another model when the one you were using is no longer available.

- [#7154](https://github.com/MoonshotAI/kimi-code/pull/7154) [`7d012d4`](https://github.com/MoonshotAI/kimi-code/commit/7d012d4828253b8df2094ccbc1c9233d003eff40) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` showing outdated messages and refusing every new one after an editor reopens a session that another client used meanwhile.

- [#7004](https://github.com/MoonshotAI/kimi-code/pull/7004) [`02a531f`](https://github.com/MoonshotAI/kimi-code/commit/02a531fd7d82c3802ff6cb0b79317e7b6d31dbca) Thanks [@RealKai42](https://github.com/RealKai42)! - Show images, edit diffs and the current to-do list again when an editor reopens a session through `kimi acp`. Clearing the to-do list now also clears it in the editor.

- [#7020](https://github.com/MoonshotAI/kimi-code/pull/7020) [`22f1646`](https://github.com/MoonshotAI/kimi-code/commit/22f1646d2ca412858f4ecb8ac7ba0a3b5e9a1592) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix tool cards losing their titles, and the context usage missing, after a session is opened again over ACP.

- [#7073](https://github.com/MoonshotAI/kimi-code/pull/7073) [`6a8017f`](https://github.com/MoonshotAI/kimi-code/commit/6a8017f0b4ed9b68760dbc1fa2c87a508238d930) Thanks [@RealKai42](https://github.com/RealKai42)! - Tell you in `kimi acp` when your provider or your organization's policy replaces the model a session was using, and which model it uses now.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the files and other context a message mentioned as mentions again when an editor that uses `kimi acp` reopens a session.

- [#7140](https://github.com/MoonshotAI/kimi-code/pull/7140) [`73653c4`](https://github.com/MoonshotAI/kimi-code/commit/73653c4901d6cd16f1129eaf15860858d9cd38df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a new command replacing the card of an older one in `kimi acp` after a session is reopened and then compacted.

- [#7269](https://github.com/MoonshotAI/kimi-code/pull/7269) [`2aca894`](https://github.com/MoonshotAI/kimi-code/commit/2aca894ea1d3c18d46806a23a5ce0d0eb6ce679c) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep separate pieces of text in a message on their own lines when a session is reopened in `kimi acp` editors.

- [#7212](https://github.com/MoonshotAI/kimi-code/pull/7212) [`5615635`](https://github.com/MoonshotAI/kimi-code/commit/56156359993f44aac48ec21c7992d7506bbc28bf) Thanks [@RealKai42](https://github.com/RealKai42)! - Handle what an editor sends to `kimi acp` in the order it was sent. A new message right after a cancel is no longer rejected, a cancel right after a message is no longer ignored, and a session that is closed and reopened at once stays open.

- [#7262](https://github.com/MoonshotAI/kimi-code/pull/7262) [`f607045`](https://github.com/MoonshotAI/kimi-code/commit/f6070459d7d762e34a39932037e153626bf07ffc) Thanks [@RealKai42](https://github.com/RealKai42)! - Show pictures and multi-part tool results in `kimi acp` editors instead of raw JSON.

- [#7243](https://github.com/MoonshotAI/kimi-code/pull/7243) [`9b71280`](https://github.com/MoonshotAI/kimi-code/commit/9b71280195198400630aa4c4a7b6a48c4bb4ac42) Thanks [@RealKai42](https://github.com/RealKai42)! - Show file searches with the search icon in editors that use `kimi acp`.

- [#7299](https://github.com/MoonshotAI/kimi-code/pull/7299) [`abc67ea`](https://github.com/MoonshotAI/kimi-code/commit/abc67ea68fd5e1bcdd132601e151edbf9ae83a5f) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix editors connected through `kimi acp` sending a skill that takes arguments before you can type them.

- [#6922](https://github.com/MoonshotAI/kimi-code/pull/6922) [`6a4a104`](https://github.com/MoonshotAI/kimi-code/commit/6a4a1046fa32644e7a79526025b3ef50776b6e5b) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix images, files and text sent with a skill command being dropped in editors that use `kimi acp`.

- [#7004](https://github.com/MoonshotAI/kimi-code/pull/7004) [`02a531f`](https://github.com/MoonshotAI/kimi-code/commit/02a531fd7d82c3802ff6cb0b79317e7b6d31dbca) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` rejecting a slash command that is followed by a line break.

- [#6972](https://github.com/MoonshotAI/kimi-code/pull/6972) [`93ea7fb`](https://github.com/MoonshotAI/kimi-code/commit/93ea7fb75e26673ebb411b04f16461a10baefe07) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` waiting for the `UserPromptSubmit` hook to finish when a prompt is cancelled while the session is still starting. Cancelling a skill command at that point now ends as cancelled instead of an internal error.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the approval card of a subagent never finishing in editors that use `kimi acp`.

- [#7074](https://github.com/MoonshotAI/kimi-code/pull/7074) [`20ed63e`](https://github.com/MoonshotAI/kimi-code/commit/20ed63ef19a830659d3eba64d7cf7d6f1cf26097) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix command cards that stay unfinished in Zed when it runs `kimi acp`.

- [#7004](https://github.com/MoonshotAI/kimi-code/pull/7004) [`02a531f`](https://github.com/MoonshotAI/kimi-code/commit/02a531fd7d82c3802ff6cb0b79317e7b6d31dbca) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix tool cards that never finish or lose their content in editors that use `kimi acp`. Edits keep their diff after they complete, a background command's card completes when the command ends, and stopping a turn closes the calls that had not started.

- [#7243](https://github.com/MoonshotAI/kimi-code/pull/7243) [`9b71280`](https://github.com/MoonshotAI/kimi-code/commit/9b71280195198400630aa4c4a7b6a48c4bb4ac42) Thanks [@RealKai42](https://github.com/RealKai42)! - Let users type their own answer to a question in editors that show forms in `kimi acp`.

- [#7243](https://github.com/MoonshotAI/kimi-code/pull/7243) [`9b71280`](https://github.com/MoonshotAI/kimi-code/commit/9b71280195198400630aa4c4a7b6a48c4bb4ac42) Thanks [@RealKai42](https://github.com/RealKai42)! - Report an unknown session to editors in `kimi acp` with the `-32002` (resource not found) error code instead of `-32602`, and let deleting a session that no longer exists succeed.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Tell editors that use `kimi acp` which attachments were left out of a message because the model cannot read them.

- [#7004](https://github.com/MoonshotAI/kimi-code/pull/7004) [`02a531f`](https://github.com/MoonshotAI/kimi-code/commit/02a531fd7d82c3802ff6cb0b79317e7b6d31dbca) Thanks [@RealKai42](https://github.com/RealKai42)! - Ask editors that use `kimi acp` to close a question that no longer needs an answer, for example after the turn is stopped.

- [#7214](https://github.com/MoonshotAI/kimi-code/pull/7214) [`6b87d26`](https://github.com/MoonshotAI/kimi-code/commit/6b87d26fae28c3e929d82b5b9521440da9f4228b) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix new sessions failing until you restart `kimi` after your data directory could not be reached for a moment, for example on a network drive.

- [#7177](https://github.com/MoonshotAI/kimi-code/pull/7177) [`a25e137`](https://github.com/MoonshotAI/kimi-code/commit/a25e1374eac4388326d5593a155b1a3e6d82b4f9) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix Tool approval review denying actions that were already authorized through an answer to a background question.

- [#7449](https://github.com/MoonshotAI/kimi-code/pull/7449) [`c8442cc`](https://github.com/MoonshotAI/kimi-code/commit/c8442ccc0ade5e95de1d02d4a7d3bead14be8622) Thanks [@sailist](https://github.com/sailist)! - Trigger prompt predictions in the backend once a turn has truly ended and share the result across every open client, fixing suggestions that stopped appearing after `/clear`, `/undo`, compaction, or forking and that only showed up on whichever client asked first.

- [#6788](https://github.com/MoonshotAI/kimi-code/pull/6788) [`0d0afdc`](https://github.com/MoonshotAI/kimi-code/commit/0d0afdc3855c13008947433a995ccea04bce7ca7) Thanks [@RealKai42](https://github.com/RealKai42)! - On macOS and Linux, stop processes that commands started with `&` or `nohup` when you close the session or exit. Reloading the session keeps them running. Set `keep_alive_on_exit = true` under `[task]` to keep them running.

- [#6405](https://github.com/MoonshotAI/kimi-code/pull/6405) [`1b6ddef`](https://github.com/MoonshotAI/kimi-code/commit/1b6ddef94d6444e233cae5bfb8aa6cbb93878df6) Thanks [@sailist](https://github.com/sailist)! - Add an opt-in sensitive-file confirmation guard (`[permission] sensitive_file_guard`, default `false`, also configurable via `KIMI_CODE_SENSITIVE_FILE_GUARD`) that, when enabled in Ask When Needed mode, asks before Bash commands that directly read or write sensitive files such as .env or SSH private keys via literal paths.

- [#6927](https://github.com/MoonshotAI/kimi-code/pull/6927) [`6451b52`](https://github.com/MoonshotAI/kimi-code/commit/6451b52c0d93389745af4a1993c4e9a16f3b1ce5) Thanks [@sailist](https://github.com/sailist)! - Reconnect previously failed plugin MCP servers automatically when their backing capability (such as KimiCU) finishes installing, drop the remaining /reload and /new hints after capability installs, and document when config.toml changes take effect.

- [#7345](https://github.com/MoonshotAI/kimi-code/pull/7345) [`895359e`](https://github.com/MoonshotAI/kimi-code/commit/895359ec255dd7f99de3369315d2e0e9236d99b8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi -p` taking about an extra second to exit on Windows when telemetry cannot be sent.

- [#7374](https://github.com/MoonshotAI/kimi-code/pull/7374) [`b506685`](https://github.com/MoonshotAI/kimi-code/commit/b506685ad271c87f06a9d42edb4d901675ee0e8b) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix /find and Ctrl+F failing to open transcript search during startup or right after a screen redraw.

- [#6951](https://github.com/MoonshotAI/kimi-code/pull/6951) [`60e0daf`](https://github.com/MoonshotAI/kimi-code/commit/60e0daf1a29a7a47c5af131db907b5dcda6a5f87) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the terminal showing a working indicator when a background command stops while no turn is running.

- [#7129](https://github.com/MoonshotAI/kimi-code/pull/7129) [`c21c9e1`](https://github.com/MoonshotAI/kimi-code/commit/c21c9e1878e420082d4b34bcc33671c038d81271) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep session history saving when only journal file metadata changes, and exit non-zero with an error in print mode when session records cannot be saved.

- [#6900](https://github.com/MoonshotAI/kimi-code/pull/6900) [`3585a6f`](https://github.com/MoonshotAI/kimi-code/commit/3585a6f600983879a6bb582aca41d5b06eefdd28) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Grant declared UI sandbox permissions automatically when installing a plugin from a local folder with `/plugins install` instead of leaving them pending approval, while still requiring confirmation in the desktop or web client before running local background processes.

- [#7043](https://github.com/MoonshotAI/kimi-code/pull/7043) [`e5aff12`](https://github.com/MoonshotAI/kimi-code/commit/e5aff12c33d7c6216f1236fc85aa70d7edbf8b89) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix commands being force-stopped after about 2 seconds, instead of the configured grace period, when you quit.

- [#7043](https://github.com/MoonshotAI/kimi-code/pull/7043) [`e5aff12`](https://github.com/MoonshotAI/kimi-code/commit/e5aff12c33d7c6216f1236fc85aa70d7edbf8b89) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the model seeing an internal error instead of why a background subagent stopped when you quit and reopen a session.

- [#7234](https://github.com/MoonshotAI/kimi-code/pull/7234) [`165e523`](https://github.com/MoonshotAI/kimi-code/commit/165e523a958f5cbb0d371a8fa83a84ba08624622) Thanks [@RealKai42](https://github.com/RealKai42)! - Start the terminal UI without waiting for the minimum-version check. A newly published minimum version takes effect on the next launch. It still waits when the device has no policy from the same service within the last 7 days.

- [#7005](https://github.com/MoonshotAI/kimi-code/pull/7005) [`fb1c989`](https://github.com/MoonshotAI/kimi-code/commit/fb1c989c11b1ab63532e93aa0b096217b3ca2106) Thanks [@7Sageer](https://github.com/7Sageer)! - Fetch the model and effort switch rules together at startup, after login and when opening the model picker. Cache hints and recommended effort keep their independent disk caches.

- [#7149](https://github.com/MoonshotAI/kimi-code/pull/7149) [`a90a99e`](https://github.com/MoonshotAI/kimi-code/commit/a90a99e83410b8909ef42674fbd456d075c7e01d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix MCP servers started through `npx` or another script being left running on Windows after the terminal window is closed.

- [#7175](https://github.com/MoonshotAI/kimi-code/pull/7175) [`9d5d1e7`](https://github.com/MoonshotAI/kimi-code/commit/9d5d1e7185de917b1a29b07e00f2129a12ddcbfb) Thanks [@RealKai42](https://github.com/RealKai42)! - Free the memory that closed sessions kept after running tools.

- [#7455](https://github.com/MoonshotAI/kimi-code/pull/7455) [`e3e4ec4`](https://github.com/MoonshotAI/kimi-code/commit/e3e4ec47d08c45ba455aa2184877f738c6a8e062) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix a queued `/compact` being skipped immediately after automatic compaction finishes.

- [#6843](https://github.com/MoonshotAI/kimi-code/pull/6843) [`2cd39bb`](https://github.com/MoonshotAI/kimi-code/commit/2cd39bb912f35ffaad6d05f5df523ccb2ab956e5) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep the latest step, its tool results, and your pending message together when space allows after context compression.

- [#7091](https://github.com/MoonshotAI/kimi-code/pull/7091) [`d1d10fc`](https://github.com/MoonshotAI/kimi-code/commit/d1d10fc56611772cce70387bb33f936c46dc89c8) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep earlier completed requests, prior summaries, and standing user preferences in context compaction summaries instead of pruning details outside the immediate next step.

- [#7067](https://github.com/MoonshotAI/kimi-code/pull/7067) [`14af8d0`](https://github.com/MoonshotAI/kimi-code/commit/14af8d0c8bf2fc1d8f088a0724d576e41892ff1f) Thanks [@7Sageer](https://github.com/7Sageer)! - Reject tool calls during context compaction and retry once instead of persisting a truncated transitional reply as the summary.

- [#7388](https://github.com/MoonshotAI/kimi-code/pull/7388) [`eabdbfa`](https://github.com/MoonshotAI/kimi-code/commit/eabdbfa5e3e1937e69457435b77e1590d63f05eb) Thanks [@7Sageer](https://github.com/7Sageer)! - Accept completed context compaction summaries that start with `<summary>` and stop cleanly without a closing `</summary>` tag.

- [#6918](https://github.com/MoonshotAI/kimi-code/pull/6918) [`59712cb`](https://github.com/MoonshotAI/kimi-code/commit/59712cbfdcff2ee0d0a19c9b62814768e81d7fb3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix successful edits being lost when several agents change the same file at the same time.

- [#7011](https://github.com/MoonshotAI/kimi-code/pull/7011) [`b13492f`](https://github.com/MoonshotAI/kimi-code/commit/b13492fa6b2657d071689b391a25fa94dc8a1f00) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `tui.toml`, project `local.toml`, and plugin manifests being rejected when saved as UTF-8 with a byte order mark.

- [#6868](https://github.com/MoonshotAI/kimi-code/pull/6868) [`d98a637`](https://github.com/MoonshotAI/kimi-code/commit/d98a6374bf6fb72a2ecc8a2c591247d045a19122) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the reason, line, and column when `config.toml` has a syntax error.

- [#7335](https://github.com/MoonshotAI/kimi-code/pull/7335) [`73952c2`](https://github.com/MoonshotAI/kimi-code/commit/73952c2a711a30a407e73f98312b36cea5e5b163) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop automatically sending device IDs and hostnames to third-party Kimi-compatible model providers.

- [#7008](https://github.com/MoonshotAI/kimi-code/pull/7008) [`a74a7bd`](https://github.com/MoonshotAI/kimi-code/commit/a74a7bd58fcf7d0584f257f06a0f09f9990b8678) Thanks [@RealKai42](https://github.com/RealKai42)! - `deny` and `ask` permission rules now cover hidden files and symbolic links, so `Write(**)` also covers folders such as `.github`. Files that a `Read` rule denies no longer appear in search results. `Bash` commands can still read them.

- [#7225](https://github.com/MoonshotAI/kimi-code/pull/7225) [`1e2fb72`](https://github.com/MoonshotAI/kimi-code/commit/1e2fb72e2c66e3ad792fe49a0f138e2222010927) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), a selection in a group of reads or a group of agents stays put while it updates, a selection in the output of a running `!` command stays put while the output grows and clears once its last lines scroll instead of moving to other lines, and the title of a narrow group of reads keeps its failures in view.

- [#6793](https://github.com/MoonshotAI/kimi-code/pull/6793) [`93c9c80`](https://github.com/MoonshotAI/kimi-code/commit/93c9c80260026aa98c83e851b6162497c848cbf5) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), a click that opens or closes a tool row no longer leaves its text selected.

- [#7124](https://github.com/MoonshotAI/kimi-code/pull/7124) [`ec1d1b3`](https://github.com/MoonshotAI/kimi-code/commit/ec1d1b31f257fc73e40e91305d2249318934d7e0) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), clicking the working directory in the status bar copies its full path, clicking the git branch copies the branch name, and clicking the error under `Retrying` copies the whole error. Like the pull request link, they light up under the pointer and darken while pressed.

- [#7107](https://github.com/MoonshotAI/kimi-code/pull/7107) [`bb922e4`](https://github.com/MoonshotAI/kimi-code/commit/bb922e4983e5b6e75db60a64578e9edb88cd3b6d) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the path, command or search pattern of a grouped tool row can be selected and copied, without the tool name, the tree line or a status such as `failed`. A fetch row copies its address as shown, without `https://`.

- [#7225](https://github.com/MoonshotAI/kimi-code/pull/7225) [`1e2fb72`](https://github.com/MoonshotAI/kimi-code/commit/1e2fb72e2c66e3ad792fe49a0f138e2222010927) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), copying a tool row or the title of a one-tool group copies its whole multi-line command, not only the first line it shows.

- [#6999](https://github.com/MoonshotAI/kimi-code/pull/6999) [`76cf8e7`](https://github.com/MoonshotAI/kimi-code/commit/76cf8e7f25c25901a309e66f90e9a1a069e0cf2f) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the notice that text was copied, or could not be, shows in the theme's primary color.

- [#7108](https://github.com/MoonshotAI/kimi-code/pull/7108) [`3e05f21`](https://github.com/MoonshotAI/kimi-code/commit/3e05f21f9a2b6efbd6caf8fdd00e29c9a3e2a066) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), key hints such as `Esc cancel` or `(ctrl+o)`, and the counts that tell how much is hidden or loaded, such as `… 4 more lines hidden`, `▼ 9 more` or `showing 1-4 of 11`, can no longer be selected in panels and messages. Neither can the choices of an approval, the `Trust and continue` and `Exit` buttons of the trust prompt, the `Submit` and `Cancel` buttons of a question, the title on the border of a report such as `/mcp`, the bars and the border label of a `/usage` card, the `Goal blocked` label or the title line of a compaction. A drag that starts on one of them selects nothing, and a drag across them copies only the content: the command or file to approve, the usage numbers, the reason a goal is blocked and the compaction summary.

- [#7182](https://github.com/MoonshotAI/kimi-code/pull/7182) [`4155257`](https://github.com/MoonshotAI/kimi-code/commit/4155257203bd10cfc114c1630ad0c7119011dc59) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the `Trust this project?` title of the trust prompt, the `Review your answer before submit` title and the `Not answered` placeholder on the review page of a question, and the plugin count of `/plugins`, such as `3 / 12 installed`, can no longer be selected. A drag that starts on one of them selects nothing, and a drag across them copies only the content: the project and its sources, the questions and your answers, and the plugins.

- [#6793](https://github.com/MoonshotAI/kimi-code/pull/6793) [`93c9c80`](https://github.com/MoonshotAI/kimi-code/commit/93c9c80260026aa98c83e851b6162497c848cbf5) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), a tool row that is too long cuts the path or command and keeps its status, such as `failed` or `+3 -2`. The `/model` list cuts long model names before provider names, and `/sessions` cuts long titles before the time and the current mark, without stray `[0m` codes.

- [#7249](https://github.com/MoonshotAI/kimi-code/pull/7249) [`4fd2d19`](https://github.com/MoonshotAI/kimi-code/commit/4fd2d19d8ac1b62090c7f0336181866145ad855f) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), `Show less` and the rows of a tool group no longer show the highlight they had when the group folded, once it expands again.

- [#7225](https://github.com/MoonshotAI/kimi-code/pull/7225) [`1e2fb72`](https://github.com/MoonshotAI/kimi-code/commit/1e2fb72e2c66e3ad792fe49a0f138e2222010927) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), Jump to bottom jumps when a click on it ends instead of when it starts, and a click dragged off it does nothing. It no longer shows at the end of the transcript after a search there, and its label keeps the background of the row under it.

- [#6793](https://github.com/MoonshotAI/kimi-code/pull/6793) [`93c9c80`](https://github.com/MoonshotAI/kimi-code/commit/93c9c80260026aa98c83e851b6162497c848cbf5) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), an opened tool row keeps its path or command beside the tool name and wraps it there, as the stable fullscreen renderer does.

- [#7088](https://github.com/MoonshotAI/kimi-code/pull/7088) [`3c10840`](https://github.com/MoonshotAI/kimi-code/commit/3c1084063c3471dac85e73cc00b1006fee629c63) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the mouse pointer turns into a hand over links, `Jump to bottom` and the search box's previous and next buttons, and into an I-beam over text you can select or type in, in terminals that can change its shape. Inside tmux, screen and zellij it stays as the terminal draws it.

- [#7247](https://github.com/MoonshotAI/kimi-code/pull/7247) [`6e96b41`](https://github.com/MoonshotAI/kimi-code/commit/6e96b413cd468a90c6581dddb529d7eb1ee585a7) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), a drag that starts on a label or a button no longer selects the text around it, as on a web page. This covers, for example, the `← current` mark in `/sessions`, the field names of the `New worktree` form, of a custom registry import and of `/feedback`, and the `[ Apply changes and reload ]` button of `/lab`. A drag that starts on a marker in front of text, such as the `●` of a reply, the `❯` of your message or of a choice, or a line number, still selects the text after it without the marker, and one that starts on the `▌` in front of the objective that `/goal` shows, or on the number of a subagent, the `✓` in front of its result or the `─` in front of the description in the Agent Swarm panel, now does too.

- [#7233](https://github.com/MoonshotAI/kimi-code/pull/7233) [`5350d6e`](https://github.com/MoonshotAI/kimi-code/commit/5350d6e2cae2eafee16341afb8d6543b5d7b683f) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), a click on the error under `Retrying` copies the new error when the next retry starts during the click, unless the click started on colored or bold text in the error.

- [#7106](https://github.com/MoonshotAI/kimi-code/pull/7106) [`57ad2b1`](https://github.com/MoonshotAI/kimi-code/commit/57ad2b143933bb7895dba2d5ab615a40fa341211) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), a text selection keeps the rest of its text when a row holding one of its ends is replaced or removed, extends to the text you scroll under the pointer while you drag, no longer jumps to text that moved under the pointer when you release the mouse button, and, when Copy on select is on, is copied once you move the pointer if the terminal never reported the release (except under tmux, Zellij or GNU Screen).

- [#7225](https://github.com/MoonshotAI/kimi-code/pull/7225) [`1e2fb72`](https://github.com/MoonshotAI/kimi-code/commit/1e2fb72e2c66e3ad792fe49a0f138e2222010927) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), copying a tool row of its own copies only its path, command or search term, as grouped tool rows do, not its tool name and status.

- [#7249](https://github.com/MoonshotAI/kimi-code/pull/7249) [`4fd2d19`](https://github.com/MoonshotAI/kimi-code/commit/4fd2d19d8ac1b62090c7f0336181866145ad855f) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the transcript and the status bar no longer show the highlight they had when a full-screen view such as the approval preview or the background task list opened, once it closes.

- [#7249](https://github.com/MoonshotAI/kimi-code/pull/7249) [`4fd2d19`](https://github.com/MoonshotAI/kimi-code/commit/4fd2d19d8ac1b62090c7f0336181866145ad855f) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the status bar no longer shows the highlight it had when an approval or a question took its place, once it is answered.

- [#6793](https://github.com/MoonshotAI/kimi-code/pull/6793) [`93c9c80`](https://github.com/MoonshotAI/kimi-code/commit/93c9c80260026aa98c83e851b6162497c848cbf5) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), `/model` and `/effort` move thinking efforts, key hints and buttons that do not fit a narrow terminal to further rows instead of cutting them.

- [#7322](https://github.com/MoonshotAI/kimi-code/pull/7322) [`53035e7`](https://github.com/MoonshotAI/kimi-code/commit/53035e7db170a5b4a70e01dbe8540cf8579d3744) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix exiting taking about 3 seconds when the telemetry service cannot be reached.

- [#7234](https://github.com/MoonshotAI/kimi-code/pull/7234) [`165e523`](https://github.com/MoonshotAI/kimi-code/commit/165e523a958f5cbb0d371a8fa83a84ba08624622) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the terminal UI input box sooner at startup.

- [#7270](https://github.com/MoonshotAI/kimi-code/pull/7270) [`0e6f1af`](https://github.com/MoonshotAI/kimi-code/commit/0e6f1af3d385f2a667003cf49420837ef7c490c5) Thanks [@RealKai42](https://github.com/RealKai42)! - Speed up terminal previews of long edits with few changed lines.

- [#7405](https://github.com/MoonshotAI/kimi-code/pull/7405) [`7953001`](https://github.com/MoonshotAI/kimi-code/commit/79530015a622fb5467e047e71074ac4d599c4129) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep first messages and follow-up drafts in kimi web when a new conversation starts slowly or fails.

- [#6529](https://github.com/MoonshotAI/kimi-code/pull/6529) [`d9daeec`](https://github.com/MoonshotAI/kimi-code/commit/d9daeec6290771226d5f53ff43bd8fd2778608bb) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Prevent command injection when opening links on Windows and only open web, email, or Kimi Code app links.

- [#7416](https://github.com/MoonshotAI/kimi-code/pull/7416) [`507981a`](https://github.com/MoonshotAI/kimi-code/commit/507981a18d89a346a4f2f24942d9041738528f90) Thanks [@liruifengv](https://github.com/liruifengv)! - Group models marked with `fold` under a More models entry in the model selector and the `/model` picker, and keep them searchable.

- [#7221](https://github.com/MoonshotAI/kimi-code/pull/7221) [`4813859`](https://github.com/MoonshotAI/kimi-code/commit/481385923e98ade94d67bef23325d97f6c458069) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix forking a session failing while a `UserPromptSubmit` hook runs for the message just sent.

- [#7221](https://github.com/MoonshotAI/kimi-code/pull/7221) [`4813859`](https://github.com/MoonshotAI/kimi-code/commit/481385923e98ade94d67bef23325d97f6c458069) Thanks [@RealKai42](https://github.com/RealKai42)! - Report an error when the history file of a session is missing or empty while it is forked, instead of opening a fork without history.

- [#7140](https://github.com/MoonshotAI/kimi-code/pull/7140) [`73653c4`](https://github.com/MoonshotAI/kimi-code/commit/73653c4901d6cd16f1129eaf15860858d9cd38df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix forking a session sometimes failing with "path does not exist" while the session is working.

- [#6939](https://github.com/MoonshotAI/kimi-code/pull/6939) [`c2a35a9`](https://github.com/MoonshotAI/kimi-code/commit/c2a35a9b14525d144267e65125f9715fedcf188d) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the original Gemini error when a reply fails partway, and stop retrying errors that cannot succeed.

- [#7266](https://github.com/MoonshotAI/kimi-code/pull/7266) [`fae88bb`](https://github.com/MoonshotAI/kimi-code/commit/fae88bbaccb7c02c6e429e44a247adf1d556bfea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Gemini requests failing with HTTP 400 after a tool returns an image on models with a minor version, such as `gemini-3.6-flash`.

- [#6859](https://github.com/MoonshotAI/kimi-code/pull/6859) [`6d90be5`](https://github.com/MoonshotAI/kimi-code/commit/6d90be500e62ca2bb61a79bc3b4f2cdf5739f0f7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix file searches returning no matches when the pattern starts with `./` or the full path of the search folder.

- [#6937](https://github.com/MoonshotAI/kimi-code/pull/6937) [`03b9675`](https://github.com/MoonshotAI/kimi-code/commit/03b9675a9d984c7320a6cb092b89586981d777aa) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix goals on Gemini and OpenAI Responses models stopping at the budget without a final progress report.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `/goal pause`, `/goal resume`, and `/goal cancel` showing an error instead of a plain message when there is no goal.

- [#6804](https://github.com/MoonshotAI/kimi-code/pull/6804) [`398f3f0`](https://github.com/MoonshotAI/kimi-code/commit/398f3f0a37494fd66fe151d9c8a420ba7cd84356) Thanks [@RealKai42](https://github.com/RealKai42)! - Let a goal with a turn limit use its whole last turn instead of stopping after one step.

- [#6853](https://github.com/MoonshotAI/kimi-code/pull/6853) [`2cea30e`](https://github.com/MoonshotAI/kimi-code/commit/2cea30eab1823e3af84c486c295a21218d04de06) Thanks [@Aries-441](https://github.com/Aries-441)! - Fix Gemini requests failing with HTTP 400 when reminders, steering messages, or user prompts follow tool results.

- [#6787](https://github.com/MoonshotAI/kimi-code/pull/6787) [`b78aaed`](https://github.com/MoonshotAI/kimi-code/commit/b78aaed8096c48e30a06a44e2d733eaebbe9b91a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Grep` repeating some results and skipping others when Kimi pages through a long result list.

- [#6788](https://github.com/MoonshotAI/kimi-code/pull/6788) [`0d0afdc`](https://github.com/MoonshotAI/kimi-code/commit/0d0afdc3855c13008947433a995ccea04bce7ca7) Thanks [@RealKai42](https://github.com/RealKai42)! - Make `keep_alive_on_exit = true` under `[task]` keep background `Bash` commands running after the session closes or Kimi Code exits, as documented.

- [#7271](https://github.com/MoonshotAI/kimi-code/pull/7271) [`d9a0d08`](https://github.com/MoonshotAI/kimi-code/commit/d9a0d08bad9d4bf02394ee3f97e800bd20b39081) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep the backup saved by the native installer when you start or update Kimi Code CLI.

- [#7323](https://github.com/MoonshotAI/kimi-code/pull/7323) [`17f006f`](https://github.com/MoonshotAI/kimi-code/commit/17f006f1502e229fbceb622011089452d7619759) Thanks [@RealKai42](https://github.com/RealKai42)! - Changing a terminal setting no longer undoes settings changed in another open terminal or by editing `tui.toml`.

- [#6858](https://github.com/MoonshotAI/kimi-code/pull/6858) [`7d09fb2`](https://github.com/MoonshotAI/kimi-code/commit/7d09fb2ce1b30daea2bfe4f9ad3576103afae4e4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix every request failing with a 400 error on Kimi models when a connected MCP server has a tool parameter that accepts any value.

- [#7269](https://github.com/MoonshotAI/kimi-code/pull/7269) [`2aca894`](https://github.com/MoonshotAI/kimi-code/commit/2aca894ea1d3c18d46806a23a5ce0d0eb6ce679c) Thanks [@RealKai42](https://github.com/RealKai42)! - Compact a conversation that is too long for the selected Kimi model instead of asking to log in again.

- [#7095](https://github.com/MoonshotAI/kimi-code/pull/7095) [`2705501`](https://github.com/MoonshotAI/kimi-code/commit/27055011fdaa334fbbb9a745e81acfa8cc545c79) Thanks [@RealKai42](https://github.com/RealKai42)! - Install the Intel build of Kimi Computer Use on Intel Macs, and replace an Apple silicon build that was installed there by mistake.

- [#6838](https://github.com/MoonshotAI/kimi-code/pull/6838) [`c488aac`](https://github.com/MoonshotAI/kimi-code/commit/c488aac573d78d70980a7d0f4005ca8aeecc4e22) Thanks [@RealKai42](https://github.com/RealKai42)! - Report a used-up Kimi usage limit as a usage limit instead of a login problem.

- [#7161](https://github.com/MoonshotAI/kimi-code/pull/7161) [`2c06461`](https://github.com/MoonshotAI/kimi-code/commit/2c06461c88adad3d4d533c93c3feae5241c656c5) Thanks [@RealKai42](https://github.com/RealKai42)! - Exit cleanly when Ctrl+C is pressed twice in a terminal that reports key releases, such as Kitty or Ghostty.

- [#6920](https://github.com/MoonshotAI/kimi-code/pull/6920) [`5db6edf`](https://github.com/MoonshotAI/kimi-code/commit/5db6edf4a794f6ac01744745e5f9743c9421abc5) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix large file uploads and downloads failing after 30 seconds on slow connections in `kimi web` and Remote Control.

- [#7132](https://github.com/MoonshotAI/kimi-code/pull/7132) [`3e61b87`](https://github.com/MoonshotAI/kimi-code/commit/3e61b87de440eb0a5eee86f2f152f48adc2b2af6) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix sessions with many images failing to resume with `Invalid string length`.

- [#7417](https://github.com/MoonshotAI/kimi-code/pull/7417) [`c2b1be2`](https://github.com/MoonshotAI/kimi-code/commit/c2b1be22914fd048968825fda0b0be2ba06328e2) Thanks [@liruifengv](https://github.com/liruifengv)! - Show warnings about unavailable additional directories in your selected language.

- [#6771](https://github.com/MoonshotAI/kimi-code/pull/6771) [`53b4a5e`](https://github.com/MoonshotAI/kimi-code/commit/53b4a5e63e8e38d74614fccdc7110f811424f32e) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce memory usage after tasks finish in long sessions and keep the last lines visible when following a command log.

- [#6919](https://github.com/MoonshotAI/kimi-code/pull/6919) [`bf22ee2`](https://github.com/MoonshotAI/kimi-code/commit/bf22ee2720b2ef0b080c73f9ddc01a1d07f5d59e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix MCP servers asking for sign-in again when several Kimi Code windows or processes are open.

- [#7477](https://github.com/MoonshotAI/kimi-code/pull/7477) [`de3c952`](https://github.com/MoonshotAI/kimi-code/commit/de3c952b5e243bfb2ee13a0316abc97f57da7fd7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix sessions pausing while they connect to MCP servers that have many tools, and MCP servers failing to connect when one of their tools declares an invalid output schema.

- [#7491](https://github.com/MoonshotAI/kimi-code/pull/7491) [`77f74dd`](https://github.com/MoonshotAI/kimi-code/commit/77f74ddaf31bc8ef6901037511e0aa830dffff95) Thanks [@7Sageer](https://github.com/7Sageer)! - With `auto_review` enabled, set `"trustReadOnlyHint": true` on a trusted user or organization-managed MCP server to skip review for tools it marks read-only.

- [#7041](https://github.com/MoonshotAI/kimi-code/pull/7041) [`db139f7`](https://github.com/MoonshotAI/kimi-code/commit/db139f79ccc0a357fde489831c77fbe60a0640df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix MCP tool calls failing with an unknown outcome when they run while the MCP server reconnects.

- [#7074](https://github.com/MoonshotAI/kimi-code/pull/7074) [`20ed63e`](https://github.com/MoonshotAI/kimi-code/commit/20ed63ef19a830659d3eba64d7cf7d6f1cf26097) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the first message waiting longer than the MCP startup wait when an MCP server starts slowly.

- [#7175](https://github.com/MoonshotAI/kimi-code/pull/7175) [`9d5d1e7`](https://github.com/MoonshotAI/kimi-code/commit/9d5d1e7185de917b1a29b07e00f2129a12ddcbfb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix some MCP tools failing with "schema with key or id already exists" in every session after the first.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix session titles and previews showing the contents of files mentioned in editors that use `kimi acp`.

- [#6856](https://github.com/MoonshotAI/kimi-code/pull/6856) [`a7e985b`](https://github.com/MoonshotAI/kimi-code/commit/a7e985bd963d34c8277c0e389ced0315b103f0d8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the kimi-cli migration being offered again on every launch when the old sessions folder contains stray files such as `.DS_Store`.

- [#7314](https://github.com/MoonshotAI/kimi-code/pull/7314) [`7ca766c`](https://github.com/MoonshotAI/kimi-code/commit/7ca766cde4e77297469318ece0df533866fb0e10) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep messages added after a kimi-cli import when you run `kimi migrate` again and the session state is missing or unreadable.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi migrate` skipping the local sessions of a folder that was also opened over SSH.

- [#6994](https://github.com/MoonshotAI/kimi-code/pull/6994) [`a879ab6`](https://github.com/MoonshotAI/kimi-code/commit/a879ab680c1fda8c1361fbc1e29ce777d27373cb) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix mobile kimi web composer mode badges (Swarm, Tower, plugin dev) showing outside or overlapping below the input box, and reduce the oversized bottom gap on iPhone Duo's inner display in landscape.

- [#7085](https://github.com/MoonshotAI/kimi-code/pull/7085) [`e7de0dd`](https://github.com/MoonshotAI/kimi-code/commit/e7de0dd807ddf5612068bac9bce872aa89c33d4e) Thanks [@liruifengv](https://github.com/liruifengv)! - Left-align mobile composer input text and placeholder across the full card width when attachments, Swarm, Tower, plugin dev, plan, or goal mode are shown.

- [#6959](https://github.com/MoonshotAI/kimi-code/pull/6959) [`9e224df`](https://github.com/MoonshotAI/kimi-code/commit/9e224dfc7faeecc81c8f55881db8d14f5cff06a0) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix mobile kimi web device switching to open remote devices on the official remote control page and generate correct device share links.

- [#6927](https://github.com/MoonshotAI/kimi-code/pull/6927) [`6451b52`](https://github.com/MoonshotAI/kimi-code/commit/6451b52c0d93389745af4a1993c4e9a16f3b1ce5) Thanks [@sailist](https://github.com/sailist)! - Narrow `/reload` to reloading the session, `config.toml`, and workspace catalogs (`dirs`, `AGENTS.md` instructions, skills, and agent profiles): it no longer reloads `tui.toml` (run `/reload-tui` instead) and no longer reloads plugins or refreshes plugin session-start state (run `/plugins reload` to reload plugins).

- [#7234](https://github.com/MoonshotAI/kimi-code/pull/7234) [`165e523`](https://github.com/MoonshotAI/kimi-code/commit/165e523a958f5cbb0d371a8fa83a84ba08624622) Thanks [@RealKai42](https://github.com/RealKai42)! - Start the standalone binary faster.

- [#7336](https://github.com/MoonshotAI/kimi-code/pull/7336) [`3e42dd8`](https://github.com/MoonshotAI/kimi-code/commit/3e42dd8a870bae0e373063a54de6d373e8ac1761) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a delay when starting a chat while another chat is saving messages.

- [#7322](https://github.com/MoonshotAI/kimi-code/pull/7322) [`53035e7`](https://github.com/MoonshotAI/kimi-code/commit/53035e7db170a5b4a70e01dbe8540cf8579d3744) Thanks [@RealKai42](https://github.com/RealKai42)! - Start faster when installed from npm.

- [#7502](https://github.com/MoonshotAI/kimi-code/pull/7502) [`eadbe4f`](https://github.com/MoonshotAI/kimi-code/commit/eadbe4f991b67eecacc124984fed9209da9a98fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Fail a model request at once with an authentication error when the stored Kimi login was rejected or is missing, instead of retrying it with backoff, and log the reason for every retried request. Browse the default plugin marketplace anonymously when the stored login was rejected, as when signed out.

- [#7268](https://github.com/MoonshotAI/kimi-code/pull/7268) [`63754f1`](https://github.com/MoonshotAI/kimi-code/commit/63754f1d4e64ebc9cde2a5cf75f45311122d9271) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the error text from OpenAI-compatible services that return it as a plain string, instead of an error without the reason.

- [#6216](https://github.com/MoonshotAI/kimi-code/pull/6216) [`424c7f7`](https://github.com/MoonshotAI/kimi-code/commit/424c7f78a62013223852d304081a4524f7953430) Thanks [@KevinWang15](https://github.com/KevinWang15)! - Prevent duplicated thinking text from OpenAI-compatible providers that return multiple reasoning fields.

- [#6938](https://github.com/MoonshotAI/kimi-code/pull/6938) [`dd84d41`](https://github.com/MoonshotAI/kimi-code/commit/dd84d419e9cb3ccb99d355c7c2e5ad9db3dcb53d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix negative input token counts from OpenAI-compatible gateways that report cached tokens separately from prompt tokens.

- [#7099](https://github.com/MoonshotAI/kimi-code/pull/7099) [`180801d`](https://github.com/MoonshotAI/kimi-code/commit/180801d74190d56d5b1edcd9ecf32e4a7d977137) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the conversation being compacted over and over when the model keeps rejecting its length.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi -p "/goal <objective>"` exiting with code 1 instead of 6 when an error pauses the goal.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a plan showing as approved after you ask for changes without a comment or close the review.

- [#6864](https://github.com/MoonshotAI/kimi-code/pull/6864) [`34cddeb`](https://github.com/MoonshotAI/kimi-code/commit/34cddebbaf9acd01ab76ef69a24edeb7171476a0) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support separate `id` and human-readable `name` fields in plugin manifests while keeping existing `name`-only manifests compatible.

- [#7217](https://github.com/MoonshotAI/kimi-code/pull/7217) [`9cc0760`](https://github.com/MoonshotAI/kimi-code/commit/9cc07605d087d62199dc83d9b673b3e16600e60c) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support private plugin `backend` modules in the built-in CLI Node runner and `/plugins` status inspection, and enable `ctx.ui.saveFile` browser downloads in `kimi web`.

- [#6927](https://github.com/MoonshotAI/kimi-code/pull/6927) [`6451b52`](https://github.com/MoonshotAI/kimi-code/commit/6451b52c0d93389745af4a1993c4e9a16f3b1ce5) Thanks [@sailist](https://github.com/sailist)! - Remove misleading /reload and /new hints after plugin changes.

- [#7188](https://github.com/MoonshotAI/kimi-code/pull/7188) [`5b4e3af`](https://github.com/MoonshotAI/kimi-code/commit/5b4e3afd6bdb96badeb9beeac5e5425e632c9e9f) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi -p` crashing and losing the reply when a command such as `head` stops reading its output early.

- [#6941](https://github.com/MoonshotAI/kimi-code/pull/6941) [`c4f3a9b`](https://github.com/MoonshotAI/kimi-code/commit/c4f3a9ba402f8d5653728b2f175b268c6da56bb3) Thanks [@RealKai42](https://github.com/RealKai42)! - Exit with code 6 instead of 0 when `kimi -p "/goal …"` ends before the goal is finished.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the default model being cleared when you enter a new key for a provider in `/provider` and leave the model choice with Esc.

- [#7164](https://github.com/MoonshotAI/kimi-code/pull/7164) [`b4269d7`](https://github.com/MoonshotAI/kimi-code/commit/b4269d79326176beb676a054e3d62c69b4c6751b) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove the native modules and web UI files that older versions of the native CLI left in the cache folder after an upgrade.

- [#7300](https://github.com/MoonshotAI/kimi-code/pull/7300) [`da2cf0c`](https://github.com/MoonshotAI/kimi-code/commit/da2cf0c6a66ef12dfd7c7221829e0dccbfd63285) Thanks [@RealKai42](https://github.com/RealKai42)! - Reopen long conversations faster.

- [#7315](https://github.com/MoonshotAI/kimi-code/pull/7315) [`7a3354c`](https://github.com/MoonshotAI/kimi-code/commit/7a3354c3f3482ac42dbd5b12d37406ad196daade) Thanks [@RealKai42](https://github.com/RealKai42)! - After an npm install on macOS, the first `kimi -p` starts faster and the first interactive session after it may start more slowly.

- [#6876](https://github.com/MoonshotAI/kimi-code/pull/6876) [`65018d2`](https://github.com/MoonshotAI/kimi-code/commit/65018d20f0bf3ce248628c51a5ed385d559dcf0a) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep local sign-in credentials from being cleared by temporary HTTP 403 token refresh errors.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a pasted video having to be pasted again after the current model refuses it.

- [#6909](https://github.com/MoonshotAI/kimi-code/pull/6909) [`ee50c0f`](https://github.com/MoonshotAI/kimi-code/commit/ee50c0ff920dc1a23916f9290bac5241eb5baac0) Thanks [@sailist](https://github.com/sailist)! - Show available subagent types in a system reminder instead of the `Agent` tool description, without listing each subagent's tools.

- [#7052](https://github.com/MoonshotAI/kimi-code/pull/7052) [`1bbe521`](https://github.com/MoonshotAI/kimi-code/commit/1bbe52132ab0cedca6b5606e9d602e882995eebf) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix blank UI extension pages, panels, and session cards when opening `kimi web` through Remote Control.

- [#6774](https://github.com/MoonshotAI/kimi-code/pull/6774) [`673a0f7`](https://github.com/MoonshotAI/kimi-code/commit/673a0f7bf3b733e1f711d20399cafb81507dd991) Thanks [@sailist](https://github.com/sailist)! - Remove the `bash_auto_background_on_timeout` configuration option. Foreground `Bash` commands that hit their timeout are now always moved to the background instead of being killed.

- [#6774](https://github.com/MoonshotAI/kimi-code/pull/6774) [`673a0f7`](https://github.com/MoonshotAI/kimi-code/commit/673a0f7bf3b733e1f711d20399cafb81507dd991) Thanks [@sailist](https://github.com/sailist)! - Remove the `disable_timeout` parameter from the `Bash` tool. Background commands already run without a timeout by default; pass `timeout` (up to 24 hours) to set an explicit limit, or configure `bash_task_timeout_s` for a default background timeout.

- [#6872](https://github.com/MoonshotAI/kimi-code/pull/6872) [`a475013`](https://github.com/MoonshotAI/kimi-code/commit/a4750134c5cbe951be8e55903ad2eb47bd44c2ec) Thanks [@sailist](https://github.com/sailist)! - Show reasoning from DeepSeek and other OpenAI Responses-compatible providers.

- [#7417](https://github.com/MoonshotAI/kimi-code/pull/7417) [`c2b1be2`](https://github.com/MoonshotAI/kimi-code/commit/c2b1be22914fd048968825fda0b0be2ba06328e2) Thanks [@liruifengv](https://github.com/liruifengv)! - You can now reopen sessions after deleting an additional directory listed in the project configuration.

- [#7087](https://github.com/MoonshotAI/kimi-code/pull/7087) [`369a6d4`](https://github.com/MoonshotAI/kimi-code/commit/369a6d4609fbbbe6a24082c9caea83dd9cd85a21) Thanks [@RealKai42](https://github.com/RealKai42)! - Move sessions to the replacement model as soon as a custom registry retires the default model, instead of after every registry is refreshed.

- [#6940](https://github.com/MoonshotAI/kimi-code/pull/6940) [`249f2cf`](https://github.com/MoonshotAI/kimi-code/commit/249f2cf1d4d30c3216c7c02ccdd8979095adc4e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop telling models that tools added during a session are available when the session cannot use them.

- [#6887](https://github.com/MoonshotAI/kimi-code/pull/6887) [`09e2914`](https://github.com/MoonshotAI/kimi-code/commit/09e2914c5182aa6a8e24c09cd05a6bf7685c94d7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Grep` finding nothing when Kimi limits a search to files in a folder, such as `src/**/*.ts`.

- [#6887](https://github.com/MoonshotAI/kimi-code/pull/6887) [`09e2914`](https://github.com/MoonshotAI/kimi-code/commit/09e2914c5182aa6a8e24c09cd05a6bf7685c94d7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Glob` and `Grep` returning ignored files such as `node_modules` in broad searches, find the files of an ignored folder that the search names, and make broad file searches much faster in large projects.

- [#6887](https://github.com/MoonshotAI/kimi-code/pull/6887) [`09e2914`](https://github.com/MoonshotAI/kimi-code/commit/09e2914c5182aa6a8e24c09cd05a6bf7685c94d7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Grep` failing because of one unreadable folder, and missing matches at the end of lines in files with Windows line endings.

- [#6995](https://github.com/MoonshotAI/kimi-code/pull/6995) [`338f503`](https://github.com/MoonshotAI/kimi-code/commit/338f503b2ac7b41114f2e1f663775d4c0460c668) Thanks [@RealKai42](https://github.com/RealKai42)! - Open exactly the additional directories an ACP client sends when it creates, loads, resumes, or forks a session, and return the saved ones in the session list.

- [#6995](https://github.com/MoonshotAI/kimi-code/pull/6995) [`338f503`](https://github.com/MoonshotAI/kimi-code/commit/338f503b2ac7b41114f2e1f663775d4c0460c668) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep directories added with `--add-dir`, or with `/add-dir` for this session, to that session instead of every open session of the project, and load them again when the session is resumed. When the session's working directory is in a Git repository, files in the restored directories can be edited without asking, as in the working directory.

- [#7197](https://github.com/MoonshotAI/kimi-code/pull/7197) [`d9ccd53`](https://github.com/MoonshotAI/kimi-code/commit/d9ccd530a4711e71ad2434527c845f6b3a903f87) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep `kimi` and your other open sessions running when a new session cannot be saved, for example on a full disk.

- [#6844](https://github.com/MoonshotAI/kimi-code/pull/6844) [`147e744`](https://github.com/MoonshotAI/kimi-code/commit/147e744c0c5d471303087dfcbbc47cb427f68cf3) Thanks [@sailist](https://github.com/sailist)! - `/init` now submits the AGENTS.md generation prompt directly to the main agent as a regular user turn instead of spawning a session-init subagent. The full prompt is echoed as a normal user message (live, on replay, and across session views) and can be undone like a typed prompt. `session.init()` resolves once the prompt is admitted; generation progress and completion are reported on the main agent's turn event stream, and cancelling the session cancels the `/init` turn through the normal turn cancellation path.

- [#7213](https://github.com/MoonshotAI/kimi-code/pull/7213) [`3f682dd`](https://github.com/MoonshotAI/kimi-code/commit/3f682dd36853f4862e37f69cdf1e11814c5df919) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep `kimi` running, and keep your session usable, when its lock file cannot be read for a moment, for example because too many files are open. Before, `kimi acp` could exit or report the session as in use by another Kimi Code instance until you restarted it.

- [#7358](https://github.com/MoonshotAI/kimi-code/pull/7358) [`9655692`](https://github.com/MoonshotAI/kimi-code/commit/9655692f0073cd05787ec84d25904f39f3c64f6d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a false timeout when another client hands over a session just before the deadline.

- [#7305](https://github.com/MoonshotAI/kimi-code/pull/7305) [`dfe0e2c`](https://github.com/MoonshotAI/kimi-code/commit/dfe0e2cb85a7731c5d88048c27fb658399ca0a18) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep long file paths in session titles instead of showing `[redacted]`.

- [#7150](https://github.com/MoonshotAI/kimi-code/pull/7150) [`019bbf4`](https://github.com/MoonshotAI/kimi-code/commit/019bbf47720edd0620b8f2ab3b10fa3060ecc755) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop showing a warning when older media items are omitted to fit the 20 MB per-request limit, or when video duration limits apply during context compaction.

- [#7162](https://github.com/MoonshotAI/kimi-code/pull/7162) [`3808da4`](https://github.com/MoonshotAI/kimi-code/commit/3808da494d3ea91ac41a1250ba05e7dac0c0f38d) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep amounts and other `$` text in skill and plugin command arguments exactly as typed.

- [#7227](https://github.com/MoonshotAI/kimi-code/pull/7227) [`a51b448`](https://github.com/MoonshotAI/kimi-code/commit/a51b448e462e4adabac202d1ff7ab3554f73e474) Thanks [@RealKai42](https://github.com/RealKai42)! - Web UI: queue or steer a typed `/skill:` command while a turn is running, and say why when a command cannot be queued instead of ignoring the key.

- [#7205](https://github.com/MoonshotAI/kimi-code/pull/7205) [`3b8ad03`](https://github.com/MoonshotAI/kimi-code/commit/3b8ad03d64ee4cc3d8aa354b281ed2217b252c1f) Thanks [@RealKai42](https://github.com/RealKai42)! - Web UI: stop passing the skill itself as its first argument when you pick a skill in the slash menu and type arguments after it.

- [#7227](https://github.com/MoonshotAI/kimi-code/pull/7227) [`a51b448`](https://github.com/MoonshotAI/kimi-code/commit/a51b448e462e4adabac202d1ff7ab3554f73e474) Thanks [@RealKai42](https://github.com/RealKai42)! - Web UI: run a skill you pick in the slash menu while a turn is still running, with the arguments typed after it, instead of sending it as plain text.

- [#7183](https://github.com/MoonshotAI/kimi-code/pull/7183) [`b18bad8`](https://github.com/MoonshotAI/kimi-code/commit/b18bad8620b7708acfb51f906983d14731ddd6eb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the first message of a new session not being sent, and an empty session being left behind, when the server takes longer than 30 seconds to create the session.

- [#6993](https://github.com/MoonshotAI/kimi-code/pull/6993) [`0086456`](https://github.com/MoonshotAI/kimi-code/commit/00864562b774a83b567d7a5d5bfe255ac0046283) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Make SSH host connections ready sooner when a new server has to start on the host.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix startup, login, and update problems missing from the diagnostic log file.

- [#7321](https://github.com/MoonshotAI/kimi-code/pull/7321) [`84515ee`](https://github.com/MoonshotAI/kimi-code/commit/84515ee6f59e6b4ff7069285d05e99e0a7b2ed7a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix images and videos added while a turn or a goal is running never reaching the model in the terminal UI.

- [#7014](https://github.com/MoonshotAI/kimi-code/pull/7014) [`d1a4c75`](https://github.com/MoonshotAI/kimi-code/commit/d1a4c751bcfd842d3d766ad3a566840bc5a479bb) Thanks [@RealKai42](https://github.com/RealKai42)! - Run `UserPromptSubmit` hooks for messages sent into a running reply. A blocked message is not sent, and the reply continues.

- [#6876](https://github.com/MoonshotAI/kimi-code/pull/6876) [`65018d2`](https://github.com/MoonshotAI/kimi-code/commit/65018d20f0bf3ce248628c51a5ed385d559dcf0a) Thanks [@Aries-441](https://github.com/Aries-441)! - Retry rate-limit responses automatically when they arrive with HTTP 401 or 403 and an explicit rate-limit error code, instead of reporting them as sign-in failures.

- [#6781](https://github.com/MoonshotAI/kimi-code/pull/6781) [`1b448b5`](https://github.com/MoonshotAI/kimi-code/commit/1b448b5748f387cb806632f1c86a7c1e04303fa1) Thanks [@RealKai42](https://github.com/RealKai42)! - Show which sub agent is asking for approval in the terminal UI and in `kimi acp`.

- [#7357](https://github.com/MoonshotAI/kimi-code/pull/7357) [`2d85444`](https://github.com/MoonshotAI/kimi-code/commit/2d85444334677e82ecf5dd7ae6a216e0bf38fa53) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Give subagents environment and directory change reminders so they know the working directory, operating system, and directory listing again.

- [#7201](https://github.com/MoonshotAI/kimi-code/pull/7201) [`dfb1a5b`](https://github.com/MoonshotAI/kimi-code/commit/dfb1a5b73648a7426f0917e80b98ed58c6002815) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix session takeover failing after confirming to stop background tasks when a stopped command is slow to exit.

- [#7014](https://github.com/MoonshotAI/kimi-code/pull/7014) [`d1a4c75`](https://github.com/MoonshotAI/kimi-code/commit/d1a4c751bcfd842d3d766ad3a566840bc5a479bb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `Notification` hooks not running when a background task ends.

- [#7308](https://github.com/MoonshotAI/kimi-code/pull/7308) [`74a719c`](https://github.com/MoonshotAI/kimi-code/commit/74a719c663ca4e392da34c9b91784dd2b0c160c4) Thanks [@RealKai42](https://github.com/RealKai42)! - Label earlier lines in the first task preview as `[earlier_context]`, reserve `[old_output]` for previously read lines, and keep warnings on incomplete subagent results.

- [#7234](https://github.com/MoonshotAI/kimi-code/pull/7234) [`165e523`](https://github.com/MoonshotAI/kimi-code/commit/165e523a958f5cbb0d371a8fa83a84ba08624622) Thanks [@RealKai42](https://github.com/RealKai42)! - Start faster when the telemetry service cannot be reached: usage events saved from earlier runs are now sent again after the interface has loaded.

- [#6895](https://github.com/MoonshotAI/kimi-code/pull/6895) [`7782ced`](https://github.com/MoonshotAI/kimi-code/commit/7782ced9a34e67de6e842028925d69a35e54d2ea) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `--agent` and `--agent-file` being ignored when starting the interactive terminal.

- [#6854](https://github.com/MoonshotAI/kimi-code/pull/6854) [`c26c8b3`](https://github.com/MoonshotAI/kimi-code/commit/c26c8b35bd0c09f7177cdad6a2742aba8814f823) Thanks [@sailist](https://github.com/sailist)! - Stop reminding the agent to update a todo list that has not changed for ten steps.

- [#6852](https://github.com/MoonshotAI/kimi-code/pull/6852) [`75390c7`](https://github.com/MoonshotAI/kimi-code/commit/75390c7dad5f0c741e514e26e47e9f59f76e3644) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower worker/reviewer tool policy inheritance (`tools` allowlist with Tower protocol-tool exception, `disallowedTools` denylist, resume persistence) and Tower todo state cleanup on entry, restore, and undo (todo panels/feeds, compaction summaries).

- [#7015](https://github.com/MoonshotAI/kimi-code/pull/7015) [`58e99b3`](https://github.com/MoonshotAI/kimi-code/commit/58e99b39da86da3380d4e53dd679afb6fd8c9c81) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower inbox wake deduplication (unread message-id tracking, reconcile gap scan scheduling), completed build mission review-gap detection (unassigned reviewer nudges), and real inbox message delivery during no-progress cooldown.

- [#6932](https://github.com/MoonshotAI/kimi-code/pull/6932) [`712fc1e`](https://github.com/MoonshotAI/kimi-code/commit/712fc1e60b1d0c8578099fe90360dbcd9540f10c) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show read-only tool call progress in the `/btw` side-question panel.

- [#6728](https://github.com/MoonshotAI/kimi-code/pull/6728) [`f0b4761`](https://github.com/MoonshotAI/kimi-code/commit/f0b4761e9990b41e03dee4d9e29382da85e1ddc7) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), select and replace text, redo edits, and scroll long drafts with the mouse wheel in the input box. Image, video, and folded paste placeholders there move, select, and delete as single units.

- [#6727](https://github.com/MoonshotAI/kimi-code/pull/6727) [`e91fbef`](https://github.com/MoonshotAI/kimi-code/commit/e91fbefe6fd982926615ce2249add8da51a8065f) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), you can select text with the mouse, undo and redo in the search boxes of `Ctrl+F` and `/model`. `Ctrl+F` no longer opens the search while a dialog such as `/model` or `/status` is open.

- [#7001](https://github.com/MoonshotAI/kimi-code/pull/7001) [`40038d7`](https://github.com/MoonshotAI/kimi-code/commit/40038d7f0112d3f7af00dba4e92963de26e1c27f) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), dragging across goal messages, `/goal` and `/plugins` cards, compaction notices, the welcome box, banners and the sign-in box copies only their text: no bullets, bars, borders, logo or key hints, and a row cut at the edge of a card copies in full. A wrapped compaction instruction stays indented under its first row.

- [#7000](https://github.com/MoonshotAI/kimi-code/pull/7000) [`9fa0528`](https://github.com/MoonshotAI/kimi-code/commit/9fa052870220341f2aed66a61a8500b863a31a97) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), clicking a link opens it in every terminal, also in ones not detected as supporting hyperlinks.

- [#7109](https://github.com/MoonshotAI/kimi-code/pull/7109) [`d4f154f`](https://github.com/MoonshotAI/kimi-code/commit/d4f154fadd01cae37b49d07189bb7c8dbdce1dde) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), thinking blocks and your messages keep their dim, italic and bold text when colors are turned off (for example with `FORCE_COLOR=0`), and shell command echoes take the new colors when you switch themes.

- [#6728](https://github.com/MoonshotAI/kimi-code/pull/6728) [`f0b4761`](https://github.com/MoonshotAI/kimi-code/commit/f0b4761e9990b41e03dee4d9e29382da85e1ddc7) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the key hints of dialogs and panels wrap in a narrow terminal instead of being cut, and lists give up rows so that the panel still fits.

- [#7000](https://github.com/MoonshotAI/kimi-code/pull/7000) [`9fa0528`](https://github.com/MoonshotAI/kimi-code/commit/9fa052870220341f2aed66a61a8500b863a31a97) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), dragging across status, notice and progress messages copies only their text, without bullets, marks or indentation, and a wrapped line copies as one line.

- [#7000](https://github.com/MoonshotAI/kimi-code/pull/7000) [`9fa0528`](https://github.com/MoonshotAI/kimi-code/commit/9fa052870220341f2aed66a61a8500b863a31a97) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), a wrapped status line, notice or skill argument line stays indented under its first row.

- [#7000](https://github.com/MoonshotAI/kimi-code/pull/7000) [`9fa0528`](https://github.com/MoonshotAI/kimi-code/commit/9fa052870220341f2aed66a61a8500b863a31a97) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the file path that `/export-md` shows and the membership upgrade link use the terminal's own hyperlinks only in terminals detected as supporting them, like other links, and a click still opens them in every terminal.

- [#7231](https://github.com/MoonshotAI/kimi-code/pull/7231) [`1c05b1a`](https://github.com/MoonshotAI/kimi-code/commit/1c05b1abba26eb033b4d9b2d008bd0c2f07b9563) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), dragging over the Agent Swarm panel copies only the task description and what each subagent works on or reports, without ids, progress bars or status words, and a panel title that does not fit ends with one `…`.

- [#7261](https://github.com/MoonshotAI/kimi-code/pull/7261) [`da8bd8b`](https://github.com/MoonshotAI/kimi-code/commit/da8bd8b0d83954fb4b0c067657ab2ef32d0b49a1) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the context usage of the answer that just finished in the terminal footer. It used to show the previous answer's usage, and an estimate after the first answer of a new session.

- [#7342](https://github.com/MoonshotAI/kimi-code/pull/7342) [`f9509b9`](https://github.com/MoonshotAI/kimi-code/commit/f9509b933ce0ff13a0e6aed6221156393be4699d) Thanks [@RealKai42](https://github.com/RealKai42)! - Show file previews, approval dialogs, streamed file writes, and /btw code blocks faster in the terminal UI.

- [#7365](https://github.com/MoonshotAI/kimi-code/pull/7365) [`cee86da`](https://github.com/MoonshotAI/kimi-code/commit/cee86da23461dce2bcc337df6fa065c84c665aca) Thanks [@RealKai42](https://github.com/RealKai42)! - Refresh approval previews automatically on theme or locale changes, prevent duplicate transcript invalidations, and clear local git HEAD watcher throttle timers on exit.

- [#7522](https://github.com/MoonshotAI/kimi-code/pull/7522) [`4d810c5`](https://github.com/MoonshotAI/kimi-code/commit/4d810c5f260f264714fcba00c1b172fbd5080518) Thanks [@liruifengv](https://github.com/liruifengv)! - The terminal UI now asks you to run /login when your Kimi sign-in is no longer accepted, at startup and when a message fails, instead of printing the raw error.

- [#7034](https://github.com/MoonshotAI/kimi-code/pull/7034) [`e069809`](https://github.com/MoonshotAI/kimi-code/commit/e0698093ce865c59b23daecbeacccf08a31dcd92) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the terminal UI quitting when a session cannot be saved to disk.

- [#6897](https://github.com/MoonshotAI/kimi-code/pull/6897) [`f71686e`](https://github.com/MoonshotAI/kimi-code/commit/f71686ef160e0daa83d8d05edde2dc761e78c118) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Shrink the `/tasks` Detail pane to fit the selected task's fields and wrap long field values within its height cap.

- [#7435](https://github.com/MoonshotAI/kimi-code/pull/7435) [`619718d`](https://github.com/MoonshotAI/kimi-code/commit/619718de5b8f4e12c061d5916c409423c0879b49) Thanks [@sailist](https://github.com/sailist)! - Stop showing a false max-tokens notice or dropping pending user notifications in the TUI when a truncated model step already executed tool calls.

- [#7313](https://github.com/MoonshotAI/kimi-code/pull/7313) [`e3ec471`](https://github.com/MoonshotAI/kimi-code/commit/e3ec471f0d34cf978741325a70d0e9ec3d55f57d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `/undo` in the terminal removing more of the conversation than the prompt you picked after you ran a `!` command, steered several queued messages at once, or reopened a compacted session with a goal.

- [#7024](https://github.com/MoonshotAI/kimi-code/pull/7024) [`f5dbd77`](https://github.com/MoonshotAI/kimi-code/commit/f5dbd770c18a65ea4022d54873ed9d2475b85343) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `!` commands repeated by the user being treated as the model repeating itself.

- [#7501](https://github.com/MoonshotAI/kimi-code/pull/7501) [`d8d6fe6`](https://github.com/MoonshotAI/kimi-code/commit/d8d6fe64f762269b874ceed5198be65d26971381) Thanks [@Aries-441](https://github.com/Aries-441)! - Return useful HTTP error details in FetchURL and WebSearch without adding large HTML error pages to model context. FetchURL preserves long error responses in task output files with head and tail previews and a readable output path.

- [#7392](https://github.com/MoonshotAI/kimi-code/pull/7392) [`d9f8605`](https://github.com/MoonshotAI/kimi-code/commit/d9f86059205a48ac87f27e951f62fb1bf6a3270f) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep links, tables, code formatting, and alert notices when reading web pages, and read JSON responses directly instead of failing extraction.

- [#6791](https://github.com/MoonshotAI/kimi-code/pull/6791) [`92217ae`](https://github.com/MoonshotAI/kimi-code/commit/92217aecd1abaf0af0f78d6faf361f6717addf42) Thanks [@liruifengv](https://github.com/liruifengv)! - Include periodic memory diagnostics in the local engine log for desktop and web sessions.

- [#6953](https://github.com/MoonshotAI/kimi-code/pull/6953) [`bd1615a`](https://github.com/MoonshotAI/kimi-code/commit/bd1615ae616756a54fc99e01e9c4ca1d7a495acb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Enter in an input method saving an unfinished name on the mobile pages of `kimi web`.

- [#7021](https://github.com/MoonshotAI/kimi-code/pull/7021) [`a436f5c`](https://github.com/MoonshotAI/kimi-code/commit/a436f5c89c96c37ca4191671e1392c1b6cf79947) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix `kimi web` in Safari jumping far up the conversation while scrolling back through a long session.

- [#7034](https://github.com/MoonshotAI/kimi-code/pull/7034) [`e069809`](https://github.com/MoonshotAI/kimi-code/commit/e0698093ce865c59b23daecbeacccf08a31dcd92) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi web` cutting off background commands and losing how they ended when you stop it with Ctrl+C.

- [#7331](https://github.com/MoonshotAI/kimi-code/pull/7331) [`8f653f2`](https://github.com/MoonshotAI/kimi-code/commit/8f653f2600c30fc90d9e3967176afef0db7f6f2d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix error messages from shell commands appearing over the terminal interface on Windows.

- [#6943](https://github.com/MoonshotAI/kimi-code/pull/6943) [`627534f`](https://github.com/MoonshotAI/kimi-code/commit/627534f3129aca54451b3a836ab962e66acbb397) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the startup error shown on Windows after choosing not to trust a folder.

- [#7011](https://github.com/MoonshotAI/kimi-code/pull/7011) [`b13492f`](https://github.com/MoonshotAI/kimi-code/commit/b13492fa6b2657d071689b391a25fa94dc8a1f00) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix paths written as `~\folder` not being recognized as the home folder on Windows.

- [#6885](https://github.com/MoonshotAI/kimi-code/pull/6885) [`ca9b43b`](https://github.com/MoonshotAI/kimi-code/commit/ca9b43b3143d3c4de1e7a4da46e3b9589e3c8aec) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix being asked to log in again on Windows after two running instances refresh the login at the same time.

- [#6931](https://github.com/MoonshotAI/kimi-code/pull/6931) [`6c53160`](https://github.com/MoonshotAI/kimi-code/commit/6c531603cf092ef301c46e59f053dd6a1162490c) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi upgrade` and automatic updates for global npm installations on Windows.

- [#6867](https://github.com/MoonshotAI/kimi-code/pull/6867) [`b0cdb70`](https://github.com/MoonshotAI/kimi-code/commit/b0cdb700d20b2d6ab375eb97c45531452f6a0f08) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix plugin updates failing with EBUSY on Windows while a session is using the plugin.

- [#6931](https://github.com/MoonshotAI/kimi-code/pull/6931) [`6c53160`](https://github.com/MoonshotAI/kimi-code/commit/6c531603cf092ef301c46e59f053dd6a1162490c) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the printed command for resuming a session in another folder on Windows so that it works in Windows PowerShell and across drives.

- [#7011](https://github.com/MoonshotAI/kimi-code/pull/7011) [`b13492f`](https://github.com/MoonshotAI/kimi-code/commit/b13492fa6b2657d071689b391a25fa94dc8a1f00) Thanks [@RealKai42](https://github.com/RealKai42)! - Run the installed program instead of a file with the same name in the project folder or in the `cwd` of an MCP server on Windows.

- [#7364](https://github.com/MoonshotAI/kimi-code/pull/7364) [`7a09e1c`](https://github.com/MoonshotAI/kimi-code/commit/7a09e1cae92dc94a2a936b01c836506edb0a0d19) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix shell commands on Windows missing files when their paths contain backslashes.

- [#6943](https://github.com/MoonshotAI/kimi-code/pull/6943) [`627534f`](https://github.com/MoonshotAI/kimi-code/commit/627534f3129aca54451b3a836ab962e66acbb397) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix SSH password sign-in for remote environments when Kimi Code is installed with npm on Windows.

- [#6808](https://github.com/MoonshotAI/kimi-code/pull/6808) [`bbeb3fe`](https://github.com/MoonshotAI/kimi-code/commit/bbeb3fe68c524557531b5eedcbcb4dd0aefb3a10) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix stopping a shell command on Windows leaving scripts it started running, or running the next part of the command.

- [#6766](https://github.com/MoonshotAI/kimi-code/pull/6766) [`29aa5a3`](https://github.com/MoonshotAI/kimi-code/commit/29aa5a365cdee09a6516398da615a9dd1d59b193) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix stopping a shell command on Windows sometimes leaving stuck bash.exe processes behind.

- [#6980](https://github.com/MoonshotAI/kimi-code/pull/6980) [`d19e07a`](https://github.com/MoonshotAI/kimi-code/commit/d19e07abe977aa6f94df2c2d5fdfcd2ae01f5768) Thanks [@RealKai42](https://github.com/RealKai42)! - Finish updates on Windows when security software briefly locks the downloaded program, and keep the installed program in place until the new one can be moved.

- [#7096](https://github.com/MoonshotAI/kimi-code/pull/7096) [`a112faf`](https://github.com/MoonshotAI/kimi-code/commit/a112faf27f8f570650fe4c4f8bbfc8e8837c1b00) Thanks [@RealKai42](https://github.com/RealKai42)! - Paste screenshots from the Windows clipboard when running in WSL.

- [#7236](https://github.com/MoonshotAI/kimi-code/pull/7236) [`51adfc4`](https://github.com/MoonshotAI/kimi-code/commit/51adfc4ea758cb61f3842324738ccc394cea597e) Thanks [@RealKai42](https://github.com/RealKai42)! - Start `kimi` faster.

## 2.11.1

### Patch Changes

- [#7334](https://github.com/MoonshotAI/kimi-code/pull/7334) [`9775320`](https://github.com/MoonshotAI/kimi-code/commit/9775320b6ccd91065b237fbe9933484a46f7fb3b) Thanks [@RealKai42](https://github.com/RealKai42)! - Optimize prompts

## 2.11.0

### Minor Changes

- [#6483](https://github.com/MoonshotAI/kimi-code/pull/6483) [`c28a115`](https://github.com/MoonshotAI/kimi-code/commit/c28a1155741855180528a9409fb7f099da1f2a8b) Thanks [@7Sageer](https://github.com/7Sageer)! - Support mid-turn steering in `kimi acp`. ACP editors that detect steering support can send follow-up messages directly into a running turn.

- [#6060](https://github.com/MoonshotAI/kimi-code/pull/6060) [`dba7ce9`](https://github.com/MoonshotAI/kimi-code/commit/dba7ce9f40e5fa8217d41b8d89666afc8c5b64be) Thanks [@7Sageer](https://github.com/7Sageer)! - Add experimental tool approval review (`auto_review`), where a separate model reviews Bash and MCP tool calls in Ask When Needed and Never Ask modes, directly blocks clear denials, and escalates ambiguous calls with confirmation reasons in Ask When Needed approval prompts. Enable it in `/lab` or Settings > Lab (**Tool approval review**), with `KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW=1`, or with `auto_review = true` under `[experimental.cli]` / `[experimental.desktop]`.

- [#6495](https://github.com/MoonshotAI/kimi-code/pull/6495) [`028f909`](https://github.com/MoonshotAI/kimi-code/commit/028f90920fdf9d8a78c034d797fa97a6180b8e75) Thanks [@sailist](https://github.com/sailist)! - Read the non-interactive prompt from standard input or a UTF-8 file with `kimi -p --stdin` and `kimi -p --file <path>`.

- [#6689](https://github.com/MoonshotAI/kimi-code/pull/6689) [`03e730f`](https://github.com/MoonshotAI/kimi-code/commit/03e730fa4d1a8f0760e8eb39e3e07d5699194cd1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support installing plugins from Git repositories and GitHub or GitLab monorepo subdirectories, such as passing `https://git.example.com/acme/plugins/-/tree/main/packages/board` to `/plugins install`.

- [#6645](https://github.com/MoonshotAI/kimi-code/pull/6645) [`cec3a0a`](https://github.com/MoonshotAI/kimi-code/commit/cec3a0a31167cad890164c7bcdbadd75e73149fb) Thanks [@sailist](https://github.com/sailist)! - Retire `WaitFor` for new sessions and remove the `wait_for` experimental flag and Desktop Lab toggle; `TaskOutput` now handles both waiting and reading output. Retired built-in tools (`deprecated: true` contributions) stay registered with the executor without entering the new-session tool registry: restored sessions whose initial tool set included `WaitFor` keep it visible and executable unless denied by tool policy, emitting `deprecated_tool_called` on each execution, and TUI, Desktop, and Web continue to render historical `WaitFor` results.

- [#5490](https://github.com/MoonshotAI/kimi-code/pull/5490) [`b3866ec`](https://github.com/MoonshotAI/kimi-code/commit/b3866ec20cdc033807ba73f9537c823489c96a24) Thanks [@7Sageer](https://github.com/7Sageer)! - Support multiple subagent model candidates in `[secondary_model]` (`follow_main`, `providers`, per-model `description` and `effort`, and `rule`), with `/secondary-model <alias>` to select a single model or `/secondary-model follow` to follow the current session.

- [#6644](https://github.com/MoonshotAI/kimi-code/pull/6644) [`d4626aa`](https://github.com/MoonshotAI/kimi-code/commit/d4626aa904877604e1eb35bbe155b8cee38f1144) Thanks [@sailist](https://github.com/sailist)! - Add blocking wait and incremental output to `TaskOutput`. `TaskOutput` accepts an optional `timeout` (`0`–`1500` seconds, default `0`, hard cap 25 minutes): `timeout=0` with `task_id` returns an immediate snapshot, while a positive `timeout` waits inside the current turn for a specific task or any running background task until completion, timeout, or steering (without stopping the task). Every call with `task_id` returns incremental `[new_output]` (capped at a 32 KiB tail on first read) plus up to 20 lines of `[old_output]` context, aligned to UTF-8 character boundaries, with omitted byte counts and `output_path` for full-log paging. TUI, Desktop, and Web render `TaskOutput` waiting, snapshot, timeout, and interrupted states, and queued input auto-steers during a blocking `TaskOutput` wait.

- [#6341](https://github.com/MoonshotAI/kimi-code/pull/6341) [`a9c5bb0`](https://github.com/MoonshotAI/kimi-code/commit/a9c5bb00972a526919a2d6312f3092d47bf9b30a) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Separate provider-overload and quota-exhaustion Tower wake backoff, legacy session `TowerExec` allowlist migration on restore, and continuation of failed injection-woken turns.

### Patch Changes

- [#6758](https://github.com/MoonshotAI/kimi-code/pull/6758) [`20b9972`](https://github.com/MoonshotAI/kimi-code/commit/20b9972a632ce82690a02036b6a964d08129d2d3) Thanks [@RealKai42](https://github.com/RealKai42)! - Show why context compaction failed in `kimi acp`, and stop asking for a retry while an automatic compaction is running.

- [#6738](https://github.com/MoonshotAI/kimi-code/pull/6738) [`845a65c`](https://github.com/MoonshotAI/kimi-code/commit/845a65cb178c60baf8a74cb60e99e3324fe3fd3b) Thanks [@sailist](https://github.com/sailist)! - Fix `kimi acp` rejecting the first message of a new session as busy when MCP servers are still starting.

- [#6490](https://github.com/MoonshotAI/kimi-code/pull/6490) [`28d3c06`](https://github.com/MoonshotAI/kimi-code/commit/28d3c068e2d92df495f4f32ac91a8954d4601ccc) Thanks [@7Sageer](https://github.com/7Sageer)! - Attach stable message IDs to streamed and replayed ACP message chunks, and honor `additionalDirectories` when loading or resuming ACP sessions.

- [#6039](https://github.com/MoonshotAI/kimi-code/pull/6039) [`08da995`](https://github.com/MoonshotAI/kimi-code/commit/08da9956c4e8a445fa861a39398642d094e7d667) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Emit `usage_update` notifications for every queued autonomous follow-up turn in ACP editors when the prompt launch acknowledgement arrives late, instead of skipping earlier continuations.

- [#6656](https://github.com/MoonshotAI/kimi-code/pull/6656) [`dd3cb80`](https://github.com/MoonshotAI/kimi-code/commit/dd3cb80be8b2482f17070dc5b0d758c85c61b2da) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep build errors in long editor-hosted terminal logs and flag possible gaps or repetition.

- [#6542](https://github.com/MoonshotAI/kimi-code/pull/6542) [`942eaa9`](https://github.com/MoonshotAI/kimi-code/commit/942eaa9e9930d60f13378b5b8729b08d901d87e2) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix experimental Tool approval review (`auto_review`) falling back to the main model instead of using the default Kimi Code review model when signed in.

- [#5522](https://github.com/MoonshotAI/kimi-code/pull/5522) [`a772738`](https://github.com/MoonshotAI/kimi-code/commit/a7727387bff42b050a7803b973893e75adb19255) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the default Kimi Code review setup for Auto Review when the main model is a Kimi Code model and `[auto_review]` does not set a model.

- [#6536](https://github.com/MoonshotAI/kimi-code/pull/6536) [`a21ce63`](https://github.com/MoonshotAI/kimi-code/commit/a21ce63a655f80e6a0979c0bc8625740d2b1348b) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the default Kimi Code review model for Tool approval review whenever signed in to Kimi Code even if the main model is from another provider, fall back silently when a review times out, and update the Lab description.

- [#6508](https://github.com/MoonshotAI/kimi-code/pull/6508) [`4942078`](https://github.com/MoonshotAI/kimi-code/commit/49420785c4ad692c1e6a5dee4c12377a83f44e60) Thanks [@sailist](https://github.com/sailist)! - Bash background execution and timeout promotion to background are now always available whenever the Bash tool is enabled, including for agents without the task management tools.

- [#6466](https://github.com/MoonshotAI/kimi-code/pull/6466) [`a56f12b`](https://github.com/MoonshotAI/kimi-code/commit/a56f12b14d4dd097149fac22ced8b6885cc3edc4) Thanks [@sailist](https://github.com/sailist)! - Background Bash tasks no longer have a 10-minute default timeout, including commands promoted to background after a foreground timeout; they run without a timeout unless a `timeout` (or `bash_task_timeout_s` config) is explicitly set. Small task outputs (up to 2 KiB) are included inline in completion notifications, and after context compaction a reminder lists still-running background tasks so they are not lost from context.

- [#6706](https://github.com/MoonshotAI/kimi-code/pull/6706) [`33e51cc`](https://github.com/MoonshotAI/kimi-code/commit/33e51cc68f9a2ed4e019ea5d4fcd4088dc2abff7) Thanks [@Aries-441](https://github.com/Aries-441)! - Report cache-write tokens from Chat Completions providers separately from uncached input tokens.

- [#6617](https://github.com/MoonshotAI/kimi-code/pull/6617) [`8103254`](https://github.com/MoonshotAI/kimi-code/commit/81032549fe62db11a7c46679fc0a0ed8f4bf5c44) Thanks [@RealKai42](https://github.com/RealKai42)! - Show goal completion summaries and blocker explanations in connected ACP editors without reopening the session.

- [#6620](https://github.com/MoonshotAI/kimi-code/pull/6620) [`1eceb8b`](https://github.com/MoonshotAI/kimi-code/commit/1eceb8bd2efe541a3ccc4f552bbea2965e5568f7) Thanks [@RealKai42](https://github.com/RealKai42)! - Report failed editor approvals in `kimi acp` without attributing a rejection to the user.

- [#6493](https://github.com/MoonshotAI/kimi-code/pull/6493) [`00449b3`](https://github.com/MoonshotAI/kimi-code/commit/00449b36fa10aca2b205a45bcbbff1a24747a364) Thanks [@sailist](https://github.com/sailist)! - Add the `KIMI_LOOP_COMPACTION_TRIGGER_RATIO` environment variable to override the automatic compaction trigger ratio. Set it to a number from `0.5` to `0.99` to take precedence over `[loop_control] compaction_trigger_ratio`.

- [#6525](https://github.com/MoonshotAI/kimi-code/pull/6525) [`bd17cd1`](https://github.com/MoonshotAI/kimi-code/commit/bd17cd1f5fc3338608ea095acb02591276b6d22b) Thanks [@Grapedge](https://github.com/Grapedge)! - Clicking an item in the `/` and `@` completion list now inserts it, as Tab does.

- [#6525](https://github.com/MoonshotAI/kimi-code/pull/6525) [`bd17cd1`](https://github.com/MoonshotAI/kimi-code/commit/bd17cd1f5fc3338608ea095acb02591276b6d22b) Thanks [@Grapedge](https://github.com/Grapedge)! - A file selected with the mouse in the `@` completion list now stays selected while more results arrive.

- [#6406](https://github.com/MoonshotAI/kimi-code/pull/6406) [`ee25d42`](https://github.com/MoonshotAI/kimi-code/commit/ee25d42f27ceb2074d88163e20f53f1325260b92) Thanks [@sailist](https://github.com/sailist)! - Enforce `KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY` during `AgentSwarm` rate-limit retries and capacity recovery, not only during the initial launch ramp; unset or raise the variable to allow higher concurrency.

- [#6705](https://github.com/MoonshotAI/kimi-code/pull/6705) [`beffd1d`](https://github.com/MoonshotAI/kimi-code/commit/beffd1d6b7e3288156a300e20e0b311068f93e2e) Thanks [@Aries-441](https://github.com/Aries-441)! - Use `xhigh` thinking for Gemini models whose supported efforts include it, including models added under a custom name.

- [#5739](https://github.com/MoonshotAI/kimi-code/pull/5739) [`661fa2e`](https://github.com/MoonshotAI/kimi-code/commit/661fa2ec4cddc09d287d0a84f2208a6b2de2a744) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Allow `/goal resume` while a turn or foreground `!` command is running so the goal continues after it finishes instead of requiring you to stop first, and resume idle goals directly into a continuation turn without adding a synthetic user message.

- [#6580](https://github.com/MoonshotAI/kimi-code/pull/6580) [`6405d31`](https://github.com/MoonshotAI/kimi-code/commit/6405d31ea8ef4023dd51cac6e83b534b1d0d091d) Thanks [@sailist](https://github.com/sailist)! - Agent-triggered hooks such as `PreToolUse` and `Stop` now receive `agent_id` in their stdin JSON (`"main"` for the main agent, or the subagent's ID), so scripts can tell concurrent agents apart in the same session.

- [#6754](https://github.com/MoonshotAI/kimi-code/pull/6754) [`01ee91b`](https://github.com/MoonshotAI/kimi-code/commit/01ee91b12ed7748544079dfb99a183e9c47e0264) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce memory use in long sessions with many tools that stream output.

- [#6661](https://github.com/MoonshotAI/kimi-code/pull/6661) [`25bb7ed`](https://github.com/MoonshotAI/kimi-code/commit/25bb7ed9a53562fe45cf722b91e65fb97603a55d) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop automatically repeating MCP tool calls when a reply is lost.

- [#6651](https://github.com/MoonshotAI/kimi-code/pull/6651) [`f7bd4ca`](https://github.com/MoonshotAI/kimi-code/commit/f7bd4cabd7a893093968c4e62e181231d6d7d743) Thanks [@RealKai42](https://github.com/RealKai42)! - Prevent duplicate MCP tool calls when a server returns a malformed result.

- [#6762](https://github.com/MoonshotAI/kimi-code/pull/6762) [`f98ba9c`](https://github.com/MoonshotAI/kimi-code/commit/f98ba9cf2a678ca20e135901e5604c494b7f30a8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix tools missing from MCP servers that return their tool list in several pages.

- [#6496](https://github.com/MoonshotAI/kimi-code/pull/6496) [`ecf5204`](https://github.com/MoonshotAI/kimi-code/commit/ecf52048f3e904204e4f44b1494f859217993a28) Thanks [@sailist](https://github.com/sailist)! - Add non-streaming LLM request support via `[model_overrides] stream = false` or `KIMI_CODE_MODEL_STREAM=false`, converting complete responses from OpenAI, Anthropic, OpenAI Responses, and Google GenAI into the same event stream as streaming requests.

- [#6563](https://github.com/MoonshotAI/kimi-code/pull/6563) [`a0a1afa`](https://github.com/MoonshotAI/kimi-code/commit/a0a1afabbbfb7b62627da1798807caeeebd38b49) Thanks [@7Sageer](https://github.com/7Sageer)! - Use cloud-tuned main agent instructions for signed-in Kimi Code models when available, falling back to the bundled ones. Set `cloud_instructions = false` in `config.toml` to always use the bundled instructions.

- [#6563](https://github.com/MoonshotAI/kimi-code/pull/6563) [`a0a1afa`](https://github.com/MoonshotAI/kimi-code/commit/a0a1afabbbfb7b62627da1798807caeeebd38b49) Thanks [@7Sageer](https://github.com/7Sageer)! - Move the NotifyUser, plan mode, and TodoList guidance from the system prompt into their tool descriptions, and share one set of reply-writing rules across hosts; on desktop this drops the prose-first, bullet-style, and table hints. No setting restores the previous wording.

- [#6758](https://github.com/MoonshotAI/kimi-code/pull/6758) [`20b9972`](https://github.com/MoonshotAI/kimi-code/commit/20b9972a632ce82690a02036b6a964d08129d2d3) Thanks [@RealKai42](https://github.com/RealKai42)! - Send the desktop notification for the first turns after switching to another session.

- [#6060](https://github.com/MoonshotAI/kimi-code/pull/6060) [`dba7ce9`](https://github.com/MoonshotAI/kimi-code/commit/dba7ce9f40e5fa8217d41b8d89666afc8c5b64be) Thanks [@7Sageer](https://github.com/7Sageer)! - Evaluate explicit permission rules and exact session approvals before built-in guards: matching `allow` rules and "Approve for this session" entries now bypass dangerous-command prompts and experimental Auto Review, while user `ask` rules in Ask When Needed mode always require human confirmation even for dangerous commands.

- [#6629](https://github.com/MoonshotAI/kimi-code/pull/6629) [`e8cb11e`](https://github.com/MoonshotAI/kimi-code/commit/e8cb11e878d20a81be5a0fc7f88edf5f5260c092) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep command output visible once in the conversation when you stop a running command.

- [#6506](https://github.com/MoonshotAI/kimi-code/pull/6506) [`332b604`](https://github.com/MoonshotAI/kimi-code/commit/332b604d012a99fd18b518599122041791d93851) Thanks [@RealKai42](https://github.com/RealKai42)! - Prevent `kimi -p` from sending an extra model request when background tasks finish in `drain` mode or stop in `exit` mode.

- [#6522](https://github.com/MoonshotAI/kimi-code/pull/6522) [`9f71aa1`](https://github.com/MoonshotAI/kimi-code/commit/9f71aa107fc2d6c1e21e7eb13f5370d3833c5101) Thanks [@RealKai42](https://github.com/RealKai42)! - Session titles and last prompts in the session list now only reflect prompts that actually ran, and a message withdrawn right after sending no longer reaches the model.

- [#6455](https://github.com/MoonshotAI/kimi-code/pull/6455) [`716027a`](https://github.com/MoonshotAI/kimi-code/commit/716027a41e8dde6463f6b8bfa42a9769b65dc07f) Thanks [@sailist](https://github.com/sailist)! - Sending a message no longer waits for prompt hooks or the turn to start, and a message whose prompt hook fails before its turn starts now shows the hook error in the conversation instead of a send-failure notice. Stopping a message before the server has queued it puts the message and its attachments back in the input box as a draft and never sends it to the model.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix requests failing instead of being compacted or resent with fewer images when a gateway rejects them as too large with an HTML or plain-text page.

- [#6760](https://github.com/MoonshotAI/kimi-code/pull/6760) [`702e099`](https://github.com/MoonshotAI/kimi-code/commit/702e099b8d8fcef2f87921e4364c18c1ddba666a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix empty error messages when a model provider or gateway returns an HTML page, plain text, or no message.

- [#6472](https://github.com/MoonshotAI/kimi-code/pull/6472) [`5787b63`](https://github.com/MoonshotAI/kimi-code/commit/5787b638d9485ecf2197556c7a46902c934d95aa) Thanks [@liruifengv](https://github.com/liruifengv)! - Share the key of a custom registry imported with `kimi provider add` across all of its providers, so re-importing with a new `--api-key` rotates it everywhere and refreshes no longer revert it; existing imports are migrated automatically.

- [#6633](https://github.com/MoonshotAI/kimi-code/pull/6633) [`de6d130`](https://github.com/MoonshotAI/kimi-code/commit/de6d130ebc3af7a9b4f46d05f409ae3d352e0948) Thanks [@RealKai42](https://github.com/RealKai42)! - On macOS and Linux, use `doctor path` from the global npm installation to check why `kimi` still opens the Python CLI. The recovery command can save a single blocking launcher as `kimi-legacy` without overwriting a backup. CLI-managed npm updates check the destination before installing and leave Python launchers in place.

- [#6586](https://github.com/MoonshotAI/kimi-code/pull/6586) [`3b630ae`](https://github.com/MoonshotAI/kimi-code/commit/3b630ae2bd074c03c481639680469712023d908a) Thanks [@liruifengv](https://github.com/liruifengv)! - Store which startup banners were shown in a new cache file, so banners already shown once may appear one more time after upgrading.

- [#6601](https://github.com/MoonshotAI/kimi-code/pull/6601) [`c07c0d8`](https://github.com/MoonshotAI/kimi-code/commit/c07c0d822f89b96b9ae8176c7f568d7094820e2d) Thanks [@Aries-441](https://github.com/Aries-441)! - Show cache writes reported by the OpenAI Responses API in CLI debug output.

- [#6625](https://github.com/MoonshotAI/kimi-code/pull/6625) [`fba05fe`](https://github.com/MoonshotAI/kimi-code/commit/fba05fe11870560d3235453eb4bd5e4d0d66ae06) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix requests failing after you reopen an older session that used a tool without arguments.

- [#6660](https://github.com/MoonshotAI/kimi-code/pull/6660) [`a053884`](https://github.com/MoonshotAI/kimi-code/commit/a0538842bb5e87affd06fd429de4d79723aff810) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep your latest instructions when reopening or forking a conversation that compacted after an interrupted tool call.

- [#6759](https://github.com/MoonshotAI/kimi-code/pull/6759) [`f94e3f0`](https://github.com/MoonshotAI/kimi-code/commit/f94e3f006b9843c40c2062ae92c82bb5299981ff) Thanks [@RealKai42](https://github.com/RealKai42)! - Update bundled dependencies to fix published security advisories. On Windows, put MCP server arguments in `args` rather than in `command`.

- [#6635](https://github.com/MoonshotAI/kimi-code/pull/6635) [`cf2de54`](https://github.com/MoonshotAI/kimi-code/commit/cf2de54873a193d1714114e14b32782d9abb0053) Thanks [@RealKai42](https://github.com/RealKai42)! - Preserve conversation history and instruction updates when switching between clients, and report conflicting edits before confirming them.

- [#6650](https://github.com/MoonshotAI/kimi-code/pull/6650) [`4c099cb`](https://github.com/MoonshotAI/kimi-code/commit/4c099cb1c7c14390848ecc26248cb242f45ca607) Thanks [@RealKai42](https://github.com/RealKai42)! - Reduce the size of the CLI download.

- [#6746](https://github.com/MoonshotAI/kimi-code/pull/6746) [`46e730f`](https://github.com/MoonshotAI/kimi-code/commit/46e730f4de1cc454fc785b5e48dfebb7a4ebb1eb) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep cell size replies, SGR mouse reports, and Kitty key events with colon subparameters buffered past the input sequence timeout once their report header has arrived, so a late final byte such as `t`, `u`, or `M` is no longer typed into the editor or treated as keyboard activity.

- [#6658](https://github.com/MoonshotAI/kimi-code/pull/6658) [`5b674b2`](https://github.com/MoonshotAI/kimi-code/commit/5b674b24545b664f542e5f7cb55bb480343c712c) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep long command logs accessible after a stop and flag background output that may still change.

- [#6638](https://github.com/MoonshotAI/kimi-code/pull/6638) [`25e791b`](https://github.com/MoonshotAI/kimi-code/commit/25e791b2ab518bee2de025c89c9f256eac7c47f5) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep a stopped subagent's unfinished findings available even when it takes time to exit.

- [#6752](https://github.com/MoonshotAI/kimi-code/pull/6752) [`f36086c`](https://github.com/MoonshotAI/kimi-code/commit/f36086cd81b196f75c5afcbee90434342a6716a4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix failed subagents showing `[object Object]` instead of the model provider's error message.

- [#6685](https://github.com/MoonshotAI/kimi-code/pull/6685) [`dd0a2f9`](https://github.com/MoonshotAI/kimi-code/commit/dd0a2f9e1fe85c1bc5e569ec9f470e52d2eb8674) Thanks [@Aries-441](https://github.com/Aries-441)! - Restore the input cursor and normal text brightness when typing or pasting after a missed terminal focus event.

- [#6494](https://github.com/MoonshotAI/kimi-code/pull/6494) [`d2893c0`](https://github.com/MoonshotAI/kimi-code/commit/d2893c0e799681ce67c51c58aa164d2701489d52) Thanks [@sailist](https://github.com/sailist)! - Add the `KIMI_CODE_TOOLS_DISABLED` environment variable to disable tools for every agent without editing `config.toml`. Set it to a comma-separated list of tool names or MCP globs such as `Agent,AgentSwarm,mcp__github__*` to override `[tools] disabled`.

- [#6523](https://github.com/MoonshotAI/kimi-code/pull/6523) [`e7d3196`](https://github.com/MoonshotAI/kimi-code/commit/e7d3196569ba4d76f41fcb8a5556e19a9ac438ba) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix intermittent Tower failures when multiple agents update tasks or send messages at the same time on Windows.

- [#6765](https://github.com/MoonshotAI/kimi-code/pull/6765) [`5c1a181`](https://github.com/MoonshotAI/kimi-code/commit/5c1a181c6b6b2299ade510c395601f02faa6625f) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the terminal showing a task as finished while a follow-up turn is still running after the first session failed to finish setting up.

- [#6589](https://github.com/MoonshotAI/kimi-code/pull/6589) [`723705e`](https://github.com/MoonshotAI/kimi-code/commit/723705efa5109e67e126c9da5879f888af00b73d) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), choice lists such as `/theme` and `/settings` fade toward the terminal's background when they lose the focus, and wrap long words in their descriptions instead of cutting them.

- [#6525](https://github.com/MoonshotAI/kimi-code/pull/6525) [`bd17cd1`](https://github.com/MoonshotAI/kimi-code/commit/bd17cd1f5fc3338608ea095acb02591276b6d22b) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the `/` and `@` completion menu floats above the input instead of pushing the conversation up, and hovering a row selects it.

- [#6571](https://github.com/MoonshotAI/kimi-code/pull/6571) [`ad26d70`](https://github.com/MoonshotAI/kimi-code/commit/ad26d70cf83991a159c585faa05fa42cd8b89085) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`) in a terminal that shows images, an `[image #N]` marker in the input shows its image above the input when you paste it or put the caret on it.

- [#6571](https://github.com/MoonshotAI/kimi-code/pull/6571) [`ad26d70`](https://github.com/MoonshotAI/kimi-code/commit/ad26d70cf83991a159c585faa05fa42cd8b89085) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), an image in a sent message shows at its own size, up to 40×12 cells, and shrinks to fit a narrow window instead of turning into text. Copying a selection across it no longer copies its `[image #N]` line.

- [#6380](https://github.com/MoonshotAI/kimi-code/pull/6380) [`60769bf`](https://github.com/MoonshotAI/kimi-code/commit/60769bf1e5b913ed94ba8ed13668ed8472ee56f6) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), dragging across messages and thoughts copies only their text, without the message markers, borders or the line breaks that wrapping adds. A drag also stays inside the area it starts in.

- [#6603](https://github.com/MoonshotAI/kimi-code/pull/6603) [`6fc47fd`](https://github.com/MoonshotAI/kimi-code/commit/6fc47fd0d03b74e498ac03920e5add273d18cec8) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the other panels, such as `/help`, `/sessions`, `/lab` and the trust prompt, follow the pointer: hovering a list moves its selection, and buttons and tabs show hover and press backgrounds.

- [#6574](https://github.com/MoonshotAI/kimi-code/pull/6574) [`bfc92de`](https://github.com/MoonshotAI/kimi-code/commit/bfc92de5135d38e17a35ab624de0729559123733) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), `/status`, `/usage` and `/mcp` open at once in a dialog over the conversation instead of adding a card to it, load their data inside the dialog, and offer R to retry a failed load. `/status` and `/usage` are two tabs of one dialog.

- [#6611](https://github.com/MoonshotAI/kimi-code/pull/6611) [`ad98018`](https://github.com/MoonshotAI/kimi-code/commit/ad98018c7667d2ff6462ab0e1fc388e3bb06c2ba) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), Ctrl+F search no longer matches the characters of borders, such as the lines of Markdown tables.

- [#6674](https://github.com/MoonshotAI/kimi-code/pull/6674) [`2a5067f`](https://github.com/MoonshotAI/kimi-code/commit/2a5067f5a3b2e8f1c4fbbb9afcda31c153fba1a4) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), `/model` and `/secondary-model` open in a modal dialog over the conversation with a horizontally scrollable provider tab bar, click-to-select model rows, and a dedicated thinking effort selector. Wide ASCII Mermaid diagrams scroll horizontally in place, and inline panels and tool outputs render as native elements with direct pointer and wheel support.

- [#6668](https://github.com/MoonshotAI/kimi-code/pull/6668) [`0c29704`](https://github.com/MoonshotAI/kimi-code/commit/0c29704ef811db5cbcec8e819f0b50a541a902f3) Thanks [@Grapedge](https://github.com/Grapedge)! - With the Beta `New fullscreen renderer` on (`/lab`), the rows of a tool group that a click folds or unfolds light up under the pointer.

- [#6451](https://github.com/MoonshotAI/kimi-code/pull/6451) [`c011a40`](https://github.com/MoonshotAI/kimi-code/commit/c011a40145ba8dbffa3f84c1ce50dc42cfc7126c) Thanks [@Aries-441](https://github.com/Aries-441)! - Show the Ctrl+B background hint only after a foreground Bash command or subagent task is actually running, and tell the user when the task is still starting.

- [#6574](https://github.com/MoonshotAI/kimi-code/pull/6574) [`bfc92de`](https://github.com/MoonshotAI/kimi-code/commit/bfc92de5135d38e17a35ab624de0729559123733) Thanks [@Grapedge](https://github.com/Grapedge)! - With `theme = auto`, the TUI switches between its light and dark theme when the terminal does, in terminals that report the switch. It used to keep the theme it started with.

- [#6454](https://github.com/MoonshotAI/kimi-code/pull/6454) [`34f7a9f`](https://github.com/MoonshotAI/kimi-code/commit/34f7a9fd26e1a245bae9da2d07047451fdd0eaf4) Thanks [@sailist](https://github.com/sailist)! - When a prompt hook blocks a message, remove the blocked message from the transcript and show the hook's reason as the turn error.

- [#6380](https://github.com/MoonshotAI/kimi-code/pull/6380) [`60769bf`](https://github.com/MoonshotAI/kimi-code/commit/60769bf1e5b913ed94ba8ed13668ed8472ee56f6) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix an extra blank line in your message in the transcript when a line exactly fills the width and the next word is too long to fit on one line.

- [#6505](https://github.com/MoonshotAI/kimi-code/pull/6505) [`818f700`](https://github.com/MoonshotAI/kimi-code/commit/818f7007beaf3bc10c41b534d978ad0119570d62) Thanks [@7Sageer](https://github.com/7Sageer)! - Automatically omit older videos when their combined duration exceeds Kimi's 500-second per-request limit instead of failing the request.

- [#6564](https://github.com/MoonshotAI/kimi-code/pull/6564) [`51c81da`](https://github.com/MoonshotAI/kimi-code/commit/51c81da60592476e1db3caa86ac0c364bd7d6287) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix flickering messages and overlapping controls in narrow `kimi web` windows.

- [#6424](https://github.com/MoonshotAI/kimi-code/pull/6424) [`46f3d6b`](https://github.com/MoonshotAI/kimi-code/commit/46f3d6bba97cd043daa0954fcdd7511c48a0b968) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix shifted pixels in images pasted from the Windows clipboard with Alt+V.

- [#6473](https://github.com/MoonshotAI/kimi-code/pull/6473) [`528345e`](https://github.com/MoonshotAI/kimi-code/commit/528345eed64d752fc6e218349dd96e61088be2b0) Thanks [@Aries-441](https://github.com/Aries-441)! - Fix the mouse wheel navigating prompt history instead of scrolling the conversation in fullscreen mode on Windows terminals.

- [#6539](https://github.com/MoonshotAI/kimi-code/pull/6539) [`e5faede`](https://github.com/MoonshotAI/kimi-code/commit/e5faedebfa5af880128a66ce0e4f7f72330689f4) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce terminal UI stutter on Windows while git checks and local commands start.

- [#6598](https://github.com/MoonshotAI/kimi-code/pull/6598) [`d3ecb12`](https://github.com/MoonshotAI/kimi-code/commit/d3ecb12c7d08c290490fe2ff8c9d1da700688e33) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix an intermittent crash when exiting the CLI on Windows just after a reply.

## 2.10.2

### Patch Changes

- [#6716](https://github.com/MoonshotAI/kimi-code/pull/6716) [`189b313`](https://github.com/MoonshotAI/kimi-code/commit/189b31389f061d0d3dc3f277abec47117f526411) Thanks [@sailist](https://github.com/sailist)! - Fix Anthropic tool-use turns sending redacted thinking back to the API as a regular thinking block.

- [#6697](https://github.com/MoonshotAI/kimi-code/pull/6697) [`70f7d1a`](https://github.com/MoonshotAI/kimi-code/commit/70f7d1a9ae0c83b2eb538b88c39ec7363c1e8931) Thanks [@sailist](https://github.com/sailist)! - Fix the first message in a new conversation briefly flickering back to the creating screen when MCP servers are slow to start.

- [#6713](https://github.com/MoonshotAI/kimi-code/pull/6713) [`12381f0`](https://github.com/MoonshotAI/kimi-code/commit/12381f0cac98cd005520b390abd4153c9ddf76a2) Thanks [@sailist](https://github.com/sailist)! - Stop sending tool update reminders when a tool changes only its description.

- [#6707](https://github.com/MoonshotAI/kimi-code/pull/6707) [`4470efa`](https://github.com/MoonshotAI/kimi-code/commit/4470efa34c77ec150fcfd1d834684cbe443bd0a6) Thanks [@sailist](https://github.com/sailist)! - Fix sessions getting stuck retrying empty or thinking-only responses near the model context limit instead of compacting the conversation and continuing.

## 2.10.1

### Patch Changes

- [#6234](https://github.com/MoonshotAI/kimi-code/pull/6234) [`9a3d0db`](https://github.com/MoonshotAI/kimi-code/commit/9a3d0db34442fc5cd17ed0021fa30f51f4052b81) Thanks [@liruifengv](https://github.com/liruifengv)! - Show the turn Kimi continues after a `Stop` hook blocks below the answer it follows in ACP editors.

- [#6178](https://github.com/MoonshotAI/kimi-code/pull/6178) [`b90ad00`](https://github.com/MoonshotAI/kimi-code/commit/b90ad00eafed6f63812dd40219dd69f86c08ff3d) Thanks [@sailist](https://github.com/sailist)! - Write Bash command output directly to the task log file so detached processes no longer crash with broken-pipe errors when the CLI exits, and stop terminating background tasks after 16 MiB of output.

- [#6223](https://github.com/MoonshotAI/kimi-code/pull/6223) [`9fd6a87`](https://github.com/MoonshotAI/kimi-code/commit/9fd6a8721f7237e6884604433e4ea1a6788e9878) Thanks [@7Sageer](https://github.com/7Sageer)! - Upload agent-read images without shrinking them to `[image] read_byte_budget` (uploads grow larger and `[image] read_byte_budget` now applies only to inline delivery; `[image] max_edge_px` still caps resolution) and raise the default inline read cap from 256 KB to 500 KB (older inline images leave request history sooner; set `[image] read_byte_budget = 262144` to restore the previous cap).

- [#6161](https://github.com/MoonshotAI/kimi-code/pull/6161) [`02f06c1`](https://github.com/MoonshotAI/kimi-code/commit/02f06c1a7e9b90c8e92258f8d65fd2ba5e4d8b0d) Thanks [@sailist](https://github.com/sailist)! - Keep the full first user message intact during context compaction, and summarize later oversized messages instead of cutting them into fragments.

- [#6304](https://github.com/MoonshotAI/kimi-code/pull/6304) [`7746f84`](https://github.com/MoonshotAI/kimi-code/commit/7746f84066c5d6bf53b9c0115d4ff1bb1dc916ec) Thanks [@sailist](https://github.com/sailist)! - Make terminal `@` file suggestions case-insensitive and consistent whether or not `fd` or `rg` is installed, with incremental results in large projects.

- [#6228](https://github.com/MoonshotAI/kimi-code/pull/6228) [`f82e4ba`](https://github.com/MoonshotAI/kimi-code/commit/f82e4ba5080551cb339b132432bf42d4fb325767) Thanks [@sailist](https://github.com/sailist)! - Keep the context left after compaction within the model's compaction threshold so oversized prompts sent near the context limit recover in one compaction instead of failing repeatedly with context overflow.

- [#6310](https://github.com/MoonshotAI/kimi-code/pull/6310) [`9a8ca04`](https://github.com/MoonshotAI/kimi-code/commit/9a8ca041f76fafc6b296c730b2cbf48dd3bdc585) Thanks [@sailist](https://github.com/sailist)! - Bound compaction summary requests to the latest usage-anchored assistant message (`[0..k]`), pairing its tool calls with short `[Tool result omitted for compaction]` placeholders instead of sending large trailing tool outputs, while still replacing the trailing tool results in session history. This prevents concurrent large tool results from pushing compaction or overflow-recovery requests past the model context window and clamping the summary completion budget to 1 token, and shrinks the oldest history instead of retrying the same request when a window-squeezed summary stops during thinking without producing text.

- [#6180](https://github.com/MoonshotAI/kimi-code/pull/6180) [`580d40e`](https://github.com/MoonshotAI/kimi-code/commit/580d40ed08b015a12d4bdf45eb1cae966fdddfd9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add an optional contact email field to the /feedback dialog.

- [#6308](https://github.com/MoonshotAI/kimi-code/pull/6308) [`7ceba4f`](https://github.com/MoonshotAI/kimi-code/commit/7ceba4f3bb62f8f81a6c6dee7b329100b6d54f40) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix the colors, reverse video and links of a fullscreen line wider than the terminal spilling into the lines below it.

- [#6087](https://github.com/MoonshotAI/kimi-code/pull/6087) [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81) Thanks [@sailist](https://github.com/sailist)! - Keep Gemini prompt caches intact when a user message or compaction instruction follows tool results.

- [#6286](https://github.com/MoonshotAI/kimi-code/pull/6286) [`011b00a`](https://github.com/MoonshotAI/kimi-code/commit/011b00ae58d2f51e298940785f6d73619727c394) Thanks [@sailist](https://github.com/sailist)! - Capture `x-request-id` response headers on Google Gemini and Vertex AI requests so error reports and feedback include the request ID when the endpoint provides one.

- [#6194](https://github.com/MoonshotAI/kimi-code/pull/6194) [`40c9fda`](https://github.com/MoonshotAI/kimi-code/commit/40c9fdad305c7ed85fc41476b896009f0228459e) Thanks [@7Sageer](https://github.com/7Sageer)! - Send over-budget images at full resolution as JPEG when possible and flatten transparent PNG backgrounds onto white instead of shrinking them first.

- [#6257](https://github.com/MoonshotAI/kimi-code/pull/6257) [`482a458`](https://github.com/MoonshotAI/kimi-code/commit/482a458e345d28ec10afff46a0b8e17ede4be088) Thanks [@sailist](https://github.com/sailist)! - Keep context token counts near the last measured size when a response is interrupted, avoiding unexpected automatic compaction in long sessions.

- [#6273](https://github.com/MoonshotAI/kimi-code/pull/6273) [`a33f335`](https://github.com/MoonshotAI/kimi-code/commit/a33f335924664feb9c9517e3b833d1d05f23cde6) Thanks [@sailist](https://github.com/sailist)! - Fix resumed sessions failing every request with a tool schema validation error when MCP tools declare top-level oneOf or anyOf parameter unions.

- [#6132](https://github.com/MoonshotAI/kimi-code/pull/6132) [`4952899`](https://github.com/MoonshotAI/kimi-code/commit/495289937107de20f36f644118f6e9c5d6649e38) Thanks [@wbxl2000](https://github.com/wbxl2000)! - `kimi web` started with `KIMI_CODE_DEBUG=1` now opens the browser page in debug mode.

- [#6087](https://github.com/MoonshotAI/kimi-code/pull/6087) [`37e1da2`](https://github.com/MoonshotAI/kimi-code/commit/37e1da286b01c82b620b0ea740fb2b7280e10d81) Thanks [@sailist](https://github.com/sailist)! - Report conservative context token counts for text, images, and videos, and trigger and budget automatic compaction strictly from the latest assistant token usage instead of pending prompt size.

- [#6250](https://github.com/MoonshotAI/kimi-code/pull/6250) [`9e4871f`](https://github.com/MoonshotAI/kimi-code/commit/9e4871fed05c553e9c591cff24a4cf26ec2ec13d) Thanks [@sailist](https://github.com/sailist)! - Apply MCP servers added, updated, enabled, disabled, or removed during a session automatically, announcing tool changes without requiring /reload or /new.

- [#5854](https://github.com/MoonshotAI/kimi-code/pull/5854) [`7713b03`](https://github.com/MoonshotAI/kimi-code/commit/7713b0319a650553731826f73b997201d68511e9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Disconnect stdio MCP servers that send a message or an unterminated stream larger than 32 MiB. Raise `[mcp] max_stdio_message_bytes` in `config.toml` or set `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES` if a server needs larger messages.

- [#6289](https://github.com/MoonshotAI/kimi-code/pull/6289) [`fc646df`](https://github.com/MoonshotAI/kimi-code/commit/fc646dff7b8b6cedcb88584ea57d421268eab165) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop re-uploading earlier images on every step when the model endpoint does not support file uploads.

- [#6258](https://github.com/MoonshotAI/kimi-code/pull/6258) [`ca80a04`](https://github.com/MoonshotAI/kimi-code/commit/ca80a04e68dab0a67f8d5dee2d4ed4a0497fe92f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Make `@` file completion match case-insensitively instead of only for all-lowercase queries, and rank exact-case matches first within the same match tier.

- [#6354](https://github.com/MoonshotAI/kimi-code/pull/6354) [`7b2bead`](https://github.com/MoonshotAI/kimi-code/commit/7b2bead73d8c629d094ff106338ead1c4bb19c88) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Reject `Origin: null`, malformed `Origin` headers, and non-HTTP(S) loopback origins on `kimi web` HTTP CORS and WebSocket requests.

- [#6288](https://github.com/MoonshotAI/kimi-code/pull/6288) [`e9cd847`](https://github.com/MoonshotAI/kimi-code/commit/e9cd84721c2aef23a238414c87ff507ded052c72) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show a Member badge on paid plugins in Desktop/Web and show a membership credit notice before first-time paid plugin installs in Desktop/Web and CLI `/plugins`. Signed-out users are prompted to log in (continuing the install automatically in Desktop/Web), and Free or Go users are directed to upgrade instead of installing directly.

- [#6262](https://github.com/MoonshotAI/kimi-code/pull/6262) [`7c2783d`](https://github.com/MoonshotAI/kimi-code/commit/7c2783d2d8de882d01a72720301ca00e316d230d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Keep `.git` and `node_modules` collapsed to a single line and omit `.DS_Store` files in the workspace directory overview in the system prompt.

- [#6272](https://github.com/MoonshotAI/kimi-code/pull/6272) [`271d8a1`](https://github.com/MoonshotAI/kimi-code/commit/271d8a118ba15999732cd3538b7f8e2c24bdf932) Thanks [@sailist](https://github.com/sailist)! - Download remote images returned by MCP tools locally before sending them to the model, and fall back to a text link when an image cannot be downloaded so the session stays usable.

- [#6269](https://github.com/MoonshotAI/kimi-code/pull/6269) [`c63cd3e`](https://github.com/MoonshotAI/kimi-code/commit/c63cd3ef9f5374d4772fe4c3fb50aeb4f10648dc) Thanks [@sailist](https://github.com/sailist)! - Remove the unused `kimi web --debug-endpoints` flag along with the internal `/api/v1/debug/*` introspection endpoints it enabled.

- [#6042](https://github.com/MoonshotAI/kimi-code/pull/6042) [`2c38574`](https://github.com/MoonshotAI/kimi-code/commit/2c38574823fff9a42ff54fd27cf0b622f5246818) Thanks [@sailist](https://github.com/sailist)! - Schedule /compact at the current turn boundary while a turn is running, show it as a fixed status row above the queued messages, and allow withdrawing it with Up Arrow or cancelling it with Esc once the turn ends.

- [#6201](https://github.com/MoonshotAI/kimi-code/pull/6201) [`a7885e2`](https://github.com/MoonshotAI/kimi-code/commit/a7885e2e583bef8b6748060be85502557d0a56b8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi -S -m <model>` ignoring the model for the session picked in the session picker.

- [#6135](https://github.com/MoonshotAI/kimi-code/pull/6135) [`bf2ea61`](https://github.com/MoonshotAI/kimi-code/commit/bf2ea6114fe3b07fbfef044f690107d50a5711b3) Thanks [@liruifengv](https://github.com/liruifengv)! - Add `[[skills.config]]` in `config.toml` to disable skills by name or `SKILL.md` path. Set `enabled = false` on an entry to hide a skill from the model and slash commands.

- [#6363](https://github.com/MoonshotAI/kimi-code/pull/6363) [`496a058`](https://github.com/MoonshotAI/kimi-code/commit/496a058f28613f62ff1c25c758a59a8222fa87c6) Thanks [@liruifengv](https://github.com/liruifengv)! - Show only the added, updated, or removed skills when the skill catalog changes during a session, instead of repeating the full skill list.

- [#6362](https://github.com/MoonshotAI/kimi-code/pull/6362) [`3a2ae9d`](https://github.com/MoonshotAI/kimi-code/commit/3a2ae9da1df6203f3ba2bf97757b7f82df638786) Thanks [@liruifengv](https://github.com/liruifengv)! - Avoid repeated skill catalog reminders when plugins or skill folders refresh without a lasting change.

- [#6308](https://github.com/MoonshotAI/kimi-code/pull/6308) [`7ceba4f`](https://github.com/MoonshotAI/kimi-code/commit/7ceba4f3bb62f8f81a6c6dee7b329100b6d54f40) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a Beta `New fullscreen renderer` option that draws fullscreen mode in the TUI with a new rendering engine. Turn it on in `/lab` or set `KIMI_CODE_EXPERIMENTAL_TUI_DOM=1`; it takes effect after restart.

- [#6165](https://github.com/MoonshotAI/kimi-code/pull/6165) [`ff9b25f`](https://github.com/MoonshotAI/kimi-code/commit/ff9b25f5c1dd5ddc6a4e639929006139fd2236de) Thanks [@7Sageer](https://github.com/7Sageer)! - Apply `[image] max_edge_px` to pasted clipboard images before the first agent starts.

- [#6203](https://github.com/MoonshotAI/kimi-code/pull/6203) [`25a619c`](https://github.com/MoonshotAI/kimi-code/commit/25a619c355502ad243e94ea4f41dcca4de420bce) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the finished turn summary disappearing after closing `/sessions` when the session was renamed while it was open.

- [#6218](https://github.com/MoonshotAI/kimi-code/pull/6218) [`c533fc4`](https://github.com/MoonshotAI/kimi-code/commit/c533fc403b194561defcff66db9d9c82f8df2d2a) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve the order of the Skills menu.

- [#6336](https://github.com/MoonshotAI/kimi-code/pull/6336) [`d280977`](https://github.com/MoonshotAI/kimi-code/commit/d280977bbc8442a219a99431624fb9d2432457a0) Thanks [@7Sageer](https://github.com/7Sageer)! - Preserve original images in sessions and fit them to each model's delivery channel when sending requests.

- [#6136](https://github.com/MoonshotAI/kimi-code/pull/6136) [`6def98c`](https://github.com/MoonshotAI/kimi-code/commit/6def98c150fcb50ef5f7ff6f29419fba3ae0228e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fetch custom provider model lists in `kimi web` through the server and show specific failure details when fetching fails.

- [#6347](https://github.com/MoonshotAI/kimi-code/pull/6347) [`dfb93ae`](https://github.com/MoonshotAI/kimi-code/commit/dfb93ae6571bdce7a15ddcb13cc7cb1d73a58b2b) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix `kimi web` failing to open files with `&` or `%` in their paths on Windows.

## 2.10.0

### Minor Changes

- [#4845](https://github.com/MoonshotAI/kimi-code/pull/4845) [`827dc5f`](https://github.com/MoonshotAI/kimi-code/commit/827dc5f507be6660e63b772b3d28fa64bbedfea2) Thanks [@sailist](https://github.com/sailist)! - Remove global full-text search (`/api/v1/search` and its config keys are no longer available) and replace the minidb session index with a single backend built on Node.js `node:sqlite` that falls back to reading session files directly when unavailable.

- [#5722](https://github.com/MoonshotAI/kimi-code/pull/5722) [`dc4014a`](https://github.com/MoonshotAI/kimi-code/commit/dc4014accfbe80c61ed2f0e8a71339878d471843) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Add the TowerExec JavaScript sandbox (`tower.*`) as tower mode's single orchestration tool, replacing the individual Tower tools. Enable it with the `tower` experiment and `/tower on`.

### Patch Changes

- [#6172](https://github.com/MoonshotAI/kimi-code/pull/6172) [`22052ec`](https://github.com/MoonshotAI/kimi-code/commit/22052ecdc7a4309cc17615c964196e6c69b6b504) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix subagent and side-chat status updates failing after their configured model or provider is removed.

- [#5880](https://github.com/MoonshotAI/kimi-code/pull/5880) [`c5aa105`](https://github.com/MoonshotAI/kimi-code/commit/c5aa1054156fb9328e1cb90ae08c6cf649f7ada7) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a shell command in an IDE terminal staying alive when the turn was stopped right after approving it.

- [#5850](https://github.com/MoonshotAI/kimi-code/pull/5850) [`a707dce`](https://github.com/MoonshotAI/kimi-code/commit/a707dce698e2ce0fcac7c2e175ed44f16809c3a1) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix MCP servers and background commands being left running when the CLI, `kimi web` or `kimi acp` exits on a closed terminal, a second Ctrl+C, a crash or a termination signal.

- [#6021](https://github.com/MoonshotAI/kimi-code/pull/6021) [`b9dcf32`](https://github.com/MoonshotAI/kimi-code/commit/b9dcf32ba773db544a41921448c47991fb01e7d6) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix a new session sometimes missing from the session list for up to a minute after you start in a new folder, when you already have many sessions.

- [#6106](https://github.com/MoonshotAI/kimi-code/pull/6106) [`095dafa`](https://github.com/MoonshotAI/kimi-code/commit/095dafaf0ffdbf40abc10ab0b38900964a9876d4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix removing a worktree on Windows sometimes failing and leaving an empty folder behind.

- [#5913](https://github.com/MoonshotAI/kimi-code/pull/5913) [`b5169dd`](https://github.com/MoonshotAI/kimi-code/commit/b5169dda6735822e0cd445c3baa8614c4ab17739) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix failed conversation compaction when context usage is overestimated.

- [#6015](https://github.com/MoonshotAI/kimi-code/pull/6015) [`220db5f`](https://github.com/MoonshotAI/kimi-code/commit/220db5fc1d3c7516b6c485dc2cb7862dafeb2b77) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix memory use growing with every request in long sessions that use Gemini or Vertex AI models.

- [#5865](https://github.com/MoonshotAI/kimi-code/pull/5865) [`e11612c`](https://github.com/MoonshotAI/kimi-code/commit/e11612c531b6617cd800f14aa1e2e8b1d3505a4f) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix git commands run in another terminal sometimes failing with "index.lock: File exists" right after a reply finishes.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Allow `/undo`, `/compact`, and `:continue` when a held session has only pending reminders, and close or archive sessions with unasked side chats without a 3-second stall.

- [#6044](https://github.com/MoonshotAI/kimi-code/pull/6044) [`b8733af`](https://github.com/MoonshotAI/kimi-code/commit/b8733af81bf07eefbbde58f334eec7ded519f1f0) Thanks [@sailist](https://github.com/sailist)! - Fix /undo and /compact staying blocked after a background task finishes during a turn that is then stopped.

- [#5992](https://github.com/MoonshotAI/kimi-code/pull/5992) [`d0a3461`](https://github.com/MoonshotAI/kimi-code/commit/d0a3461cabb80a2b351af65e0d1801e2dc9957eb) Thanks [@sailist](https://github.com/sailist)! - Apply hooks saved to config.toml automatically in running sessions when file watching is enabled, without requiring /plugins reload or /reload.

- [#5986](https://github.com/MoonshotAI/kimi-code/pull/5986) [`30fcc5e`](https://github.com/MoonshotAI/kimi-code/commit/30fcc5ea0b5f26a762b243f74db34b2887ecc714) Thanks [@sailist](https://github.com/sailist)! - Keep resumed sessions working when earlier inline images, videos, or audio were spilled to local storage.

- [#5933](https://github.com/MoonshotAI/kimi-code/pull/5933) [`8fffd0e`](https://github.com/MoonshotAI/kimi-code/commit/8fffd0ed92fddbaa511c39d1f27f818c1f2ef7e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix signing in, signing out and switching workspaces failing with an invalid config error when config.toml has hooks on newer events or a model using the `google-genai` protocol.

- [#5933](https://github.com/MoonshotAI/kimi-code/pull/5933) [`8fffd0e`](https://github.com/MoonshotAI/kimi-code/commit/8fffd0ed92fddbaa511c39d1f27f818c1f2ef7e5) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop copying a deprecated `max_steps_per_run` value into `max_steps_per_turn` in config.toml when signing in or out.

- [#6064](https://github.com/MoonshotAI/kimi-code/pull/6064) [`9504711`](https://github.com/MoonshotAI/kimi-code/commit/95047111d2e0440ad8522183bc6d743daafe8815) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi login` and `kimi acp --login` sometimes crashing on Windows after a successful sign-in, which made editors report the sign-in as failed.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep backing off when reconnecting an MCP server that disconnects soon after it connects, instead of restarting it every few seconds.

- [#5812](https://github.com/MoonshotAI/kimi-code/pull/5812) [`b9e1259`](https://github.com/MoonshotAI/kimi-code/commit/b9e1259e70bfaec992027899292df42e273f8690) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop leaving stdio MCP server processes running after a server disconnects and is restarted.

- [#6025](https://github.com/MoonshotAI/kimi-code/pull/6025) [`f9bb59f`](https://github.com/MoonshotAI/kimi-code/commit/f9bb59f6c8c671eb2dffd4fc6c896be84b691d17) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the @ file menu showing absolute instead of workspace-relative paths for workspace files when fd is unavailable.

- [#6083](https://github.com/MoonshotAI/kimi-code/pull/6083) [`43ec981`](https://github.com/MoonshotAI/kimi-code/commit/43ec981b5a0cace18221dfd3e2f460d072f71515) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Accept empty business workspace names from the OAuth workspaces endpoint instead of failing with a malformed-response or schema validation error, and display unnamed business workspaces as "Not set" ("未设置" in Chinese) across the CLI, Desktop, Web, and VS Code workspace menus.

- [#6046](https://github.com/MoonshotAI/kimi-code/pull/6046) [`3b7cdc8`](https://github.com/MoonshotAI/kimi-code/commit/3b7cdc89238e22a285b68405d3f38f18a91602e1) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix full-resolution image reads failing for images larger than 256 KB.

- [#5801](https://github.com/MoonshotAI/kimi-code/pull/5801) [`af183cc`](https://github.com/MoonshotAI/kimi-code/commit/af183cca00c5a1b811a61db0d0524424c8995515) Thanks [@7Sageer](https://github.com/7Sageer)! - Add an experimental `read_media_merged` option to read images and videos directly with `Read` instead of a separate `ReadMediaFile` tool in new sessions. Enable it in `/lab`, Settings > Lab, or via `KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED=1`.

- [#5939](https://github.com/MoonshotAI/kimi-code/pull/5939) [`e471088`](https://github.com/MoonshotAI/kimi-code/commit/e471088c15e32792dfa95b73dccc934ba5f81feb) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix signing in, signing out and switching workspaces failing with an invalid config error when config.toml has entries the rest of the app accepts, such as a model without `max_context_size`.

- [#5939](https://github.com/MoonshotAI/kimi-code/pull/5939) [`e471088`](https://github.com/MoonshotAI/kimi-code/commit/e471088c15e32792dfa95b73dccc934ba5f81feb) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop removing unrelated `[services.*]` entries from config.toml when signing out.

- [#5928](https://github.com/MoonshotAI/kimi-code/pull/5928) [`572aba6`](https://github.com/MoonshotAI/kimi-code/commit/572aba66a607ae45aa8fe72b96a7b09579c1e314) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the three-level nesting limit on model-invoked skills and stop emitting the `nested-skill` activation trigger.

- [#5831](https://github.com/MoonshotAI/kimi-code/pull/5831) [`59e0a41`](https://github.com/MoonshotAI/kimi-code/commit/59e0a41ab819b1e8d8e6bc697d2bd0ea4f83d9cd) Thanks [@sailist](https://github.com/sailist)! - Stopping right after sending a message in the terminal UI or an ACP editor now cancels that message before its turn starts, instead of letting it run later.

- [#6185](https://github.com/MoonshotAI/kimi-code/pull/6185) [`0cc369c`](https://github.com/MoonshotAI/kimi-code/commit/0cc369c0d6f14f0b9a8ccafe270715da8775ce7b) Thanks [@Grapedge](https://github.com/Grapedge)! - The agent now reports results directly, without unrequested disclaimers or rebuttals of points you did not raise.

- [#5998](https://github.com/MoonshotAI/kimi-code/pull/5998) [`132c91a`](https://github.com/MoonshotAI/kimi-code/commit/132c91a817675805b5a3fdbdd7da7cba52009331) Thanks [@sailist](https://github.com/sailist)! - Run file edits and writes from parallel tool calls before dependent shell commands, and allow read-only shell commands to run concurrently.

- [#5868](https://github.com/MoonshotAI/kimi-code/pull/5868) [`1852455`](https://github.com/MoonshotAI/kimi-code/commit/185245529fc138603ee466a2a554f63039ea48e7) Thanks [@RealKai42](https://github.com/RealKai42)! - Resuming, forking or compacting a session no longer breaks the prompt cache for a few rare kinds of tool results.

- [#6058](https://github.com/MoonshotAI/kimi-code/pull/6058) [`fe3f739`](https://github.com/MoonshotAI/kimi-code/commit/fe3f7394389c4bceb2a819073eec740cb81b3fe6) Thanks [@RealKai42](https://github.com/RealKai42)! - Resuming a session no longer breaks the prompt cache when a tool call failed with an error or was stopped earlier in the session.

- [#6055](https://github.com/MoonshotAI/kimi-code/pull/6055) [`98d05f9`](https://github.com/MoonshotAI/kimi-code/commit/98d05f9e3a4fba9970fe89c7d595cb23888012c9) Thanks [@liruifengv](https://github.com/liruifengv)! - Saving a model or thinking effort as the default from `/model` or `/effort` now always saves the effort with the model; for Kimi subscription models, an effort at or above the model's default effort is saved as the model's default effort, and other providers save the picked effort.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Kimi Code on Windows occasionally reporting a session as not found, or reading settings as empty, while another Kimi Code process was saving the same file.

- [#6065](https://github.com/MoonshotAI/kimi-code/pull/6065) [`c7e276e`](https://github.com/MoonshotAI/kimi-code/commit/c7e276e2a6fa5c9e5807ee140def778d7c897022) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix path completion in the input box and `/add-dir` on Windows for absolute paths that start with a drive letter, such as `C:\Users\` or `C:/Users/`.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Show the worktree subfolder in the footer with Windows path separators on Windows.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix project changes occasionally failing on Windows when the CLI and the desktop app update projects at the same time.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix custom status line commands that contain double quotes failing to run on Windows.

- [#6048](https://github.com/MoonshotAI/kimi-code/pull/6048) [`674a829`](https://github.com/MoonshotAI/kimi-code/commit/674a829cf0cf934daeac7bfd5918d064248462e3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Kimi Code exiting on Windows when a folder that holds a watched project file, such as `.kimi-code/`, is deleted.

- [#6022](https://github.com/MoonshotAI/kimi-code/pull/6022) [`695365e`](https://github.com/MoonshotAI/kimi-code/commit/695365e704e1f71d6c2551eeb79aa85fa791ff49) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi -w` leaving a stale git worktree entry behind when creating the worktree fails, which made the same name unavailable afterwards.

## 2.9.1

### Patch Changes

- [#5871](https://github.com/MoonshotAI/kimi-code/pull/5871) [`b2f47b8`](https://github.com/MoonshotAI/kimi-code/commit/b2f47b810f34881ba036776bfe984ee42565dc5d) Thanks [@sailist](https://github.com/sailist)! - Fix follow-up requests failing with HTTP 400 after tool calls when OpenAI-compatible third-party providers return custom extension fields.

- [#6070](https://github.com/MoonshotAI/kimi-code/pull/6070) [`4de5b72`](https://github.com/MoonshotAI/kimi-code/commit/4de5b7224b233e3a7419fabfbbc336c3bed30d39) Thanks [@github-actions](https://github.com/apps/github-actions)! - Show invalid tool call arguments as a failed tool result so the agent can correct the call instead of ending the turn with a provider error. Invalid calls are no longer retried transparently in the background: the failed tool call, the assistant text before it, and its token usage are now kept visible in the conversation.

- [#6078](https://github.com/MoonshotAI/kimi-code/pull/6078) [`2d03874`](https://github.com/MoonshotAI/kimi-code/commit/2d03874886918d11d2e08533485e2428a80b8b26) Thanks [@sailist](https://github.com/sailist)! - Fix model requests failing with HTTP 400 when an MCP server or user-registered tool provides an empty or untyped parameter schema.

## 2.9.0

### Minor Changes

- [#5562](https://github.com/MoonshotAI/kimi-code/pull/5562) [`f3beb18`](https://github.com/MoonshotAI/kimi-code/commit/f3beb188c18664088d223e33b1d5c13e48954546) Thanks [@Grapedge](https://github.com/Grapedge)! - Add the `/workspace` slash command to switch between personal and business workspaces. Run `/workspace` to switch workspaces.

- [#5571](https://github.com/MoonshotAI/kimi-code/pull/5571) [`9f18936`](https://github.com/MoonshotAI/kimi-code/commit/9f1893628c15df2c5969cbd1b774e1cc671b0c6e) Thanks [@Grapedge](https://github.com/Grapedge)! - Report how to resume the active session via the OSC 7577 Program Resume Protocol in terminals that set `OSC7577_TOKEN`.

- [#5333](https://github.com/MoonshotAI/kimi-code/pull/5333) [`a731006`](https://github.com/MoonshotAI/kimi-code/commit/a731006e0204ffb2aafd5eb5b4f24996fbaaa3d8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Promote `/lab` as the primary Lab command (keeping `/experiments` and `/experimental` as aliases), split Lab into `Beta` (`Prompt prediction`) and `Experimental` (`NotifyUser tool`, `WaitFor tool`, and `Tower multi-agent mode`) with an `Enable all Beta features` switch under `[experimental.cli]` (shared by `kimi`, `kimi web`, and `kimi rc`), and stop enabling `WaitFor` or `Experimental`-tier flags by default or via `KIMI_CODE_EXPERIMENTAL_FLAG=1`; enable `WaitFor` in `/lab`, `[experimental.cli] wait_for = true`, or `KIMI_CODE_EXPERIMENTAL_WAIT_FOR=1`.

- [#5509](https://github.com/MoonshotAI/kimi-code/pull/5509) [`df01263`](https://github.com/MoonshotAI/kimi-code/commit/df012634965362680ac6169afa315b071d1f4d21) Thanks [@sailist](https://github.com/sailist)! - External hooks can now return structured `hookSpecificOutput` instructions: `additionalContext` on SessionStart injects model-visible context without showing it in the UI, `updatedInput` on PreToolUse replaces the tool call's input before checks and execution, `updatedToolOutput` on PostToolUse replaces the tool result, and the Stop payload now carries `response_text`, `transcript_path`, and `stop_hook_active`.

- [#5750](https://github.com/MoonshotAI/kimi-code/pull/5750) [`d57c6e5`](https://github.com/MoonshotAI/kimi-code/commit/d57c6e55bb729e9bcdf3aef42e8664e3ce8d78cb) Thanks [@Grapedge](https://github.com/Grapedge)! - The terminal UI now starts in fullscreen mode by default. To keep the conversation in your terminal's scrollback, choose Regular in /settings → TUI mode.

- [#5465](https://github.com/MoonshotAI/kimi-code/pull/5465) [`8f794b0`](https://github.com/MoonshotAI/kimi-code/commit/8f794b0094af8fb431881dcaefcf4a8b8fe3570b) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a Scroll speed setting for fullscreen mode that defaults to `auto` instead of 1 line per mouse-wheel event. Change it in `/settings` -> `Scroll speed` or set `wheel_scroll_lines` in `~/.kimi-code/tui.toml` (set `1` to keep the previous fixed 1-line behavior).

- [#5466](https://github.com/MoonshotAI/kimi-code/pull/5466) [`2bb9a98`](https://github.com/MoonshotAI/kimi-code/commit/2bb9a98f48566416bf0f6e68549b1e34c94b8bee) Thanks [@Grapedge](https://github.com/Grapedge)! - Support searching conversations in fullscreen mode with `Ctrl+F` or `/find`.

- [#5748](https://github.com/MoonshotAI/kimi-code/pull/5748) [`7e16ccd`](https://github.com/MoonshotAI/kimi-code/commit/7e16ccddabeaf5c4a8fdab589fe0b96ee4357284) Thanks [@sailist](https://github.com/sailist)! - Add organization-managed policy support for enforcing configuration, system-prompt instructions, hooks, MCP servers, read-only managed plugins, and model, permission, tool, and plugin restrictions. Administrators can place `config.toml`, `config.d/*.toml`, `policy.toml`, `AGENTS.md`, `rules/*.md`, `mcp.json`, or `plugins/<dir>/` in `/Library/Application Support/Kimi/Code` (macOS), `/etc/kimi/code` (Linux), or `%ProgramData%\Kimi\Code` (Windows) to apply them to every session, including resumed sessions.

- [#5091](https://github.com/MoonshotAI/kimi-code/pull/5091) [`48de2e1`](https://github.com/MoonshotAI/kimi-code/commit/48de2e11765a2190488f2d757c4b9fa20f5ce1c7) Thanks [@chengluyu](https://github.com/chengluyu)! - Add per-session git worktrees to the web UI and the server API. Choose Worktree in the Environment selector when starting a session on a git project; `POST /api/v1/sessions` accepts an optional `worktree` request.

- [#5293](https://github.com/MoonshotAI/kimi-code/pull/5293) [`a978771`](https://github.com/MoonshotAI/kimi-code/commit/a9787719237f39d605a4a4d1853f319ab3e30c70) Thanks [@Grapedge](https://github.com/Grapedge)! - Add `Cwd`, `Project`, and `All` tabs to `/sessions` in Git repositories, and allow resuming sessions across directories in the same project.

- [#5521](https://github.com/MoonshotAI/kimi-code/pull/5521) [`ccbe111`](https://github.com/MoonshotAI/kimi-code/commit/ccbe111d7203de72eef4128ab478f13f92cec1f1) Thanks [@sailist](https://github.com/sailist)! - Add the `KIMI_CODE_SWARM` environment variable to start new sessions with swarm mode on, including `kimi -p`. Set `KIMI_CODE_SWARM=1` to enable it. Turning swarm mode on no longer injects a workflow reminder into the conversation.

- [#5293](https://github.com/MoonshotAI/kimi-code/pull/5293) [`a978771`](https://github.com/MoonshotAI/kimi-code/commit/a9787719237f39d605a4a4d1853f319ab3e30c70) Thanks [@Grapedge](https://github.com/Grapedge)! - Add Git worktree support to start isolated sessions and manage worktrees in a repository. Run `kimi -w` to launch in a new worktree, or `/worktree` to list, create, switch, and delete worktrees.

- [#5646](https://github.com/MoonshotAI/kimi-code/pull/5646) [`9304e3b`](https://github.com/MoonshotAI/kimi-code/commit/9304e3b26dc67cecbcdccc5c6af584f26713cf4c) Thanks [@Grapedge](https://github.com/Grapedge)! - Move an ongoing local conversation into a newly created Git worktree without starting over. Open `/worktree`, press `Ctrl+N`, and keep `Move current` selected when creating the worktree.

### Patch Changes

- [#5244](https://github.com/MoonshotAI/kimi-code/pull/5244) [`63338e9`](https://github.com/MoonshotAI/kimi-code/commit/63338e9d06ff31ca4a37c0af1dfba195ff66ab63) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop a running UserPromptSubmit hook when you cancel the turn and discard its result.

- [#5586](https://github.com/MoonshotAI/kimi-code/pull/5586) [`64932bb`](https://github.com/MoonshotAI/kimi-code/commit/64932bb0cd79c3005193c5866782cf60eef644c5) Thanks [@RealKai42](https://github.com/RealKai42)! - Show ACP editors the turn Kimi continues after a `Stop` hook blocks, and other turns it starts on its own such as scheduled tasks, instead of dropping them silently.

- [#5403](https://github.com/MoonshotAI/kimi-code/pull/5403) [`f85f504`](https://github.com/MoonshotAI/kimi-code/commit/f85f504b8faa9e03545dde894801a42e695b4202) Thanks [@RealKai42](https://github.com/RealKai42)! - Show complete commands, working directories, and file paths in IDE approvals and clarify the Auto and YOLO modes.

- [#5447](https://github.com/MoonshotAI/kimi-code/pull/5447) [`9c57872`](https://github.com/MoonshotAI/kimi-code/commit/9c57872e91b33a5c0b01bb1458df7a6a675e64d5) Thanks [@RealKai42](https://github.com/RealKai42)! - Show background task replies in ACP editors and report when the session is busy.

- [#5404](https://github.com/MoonshotAI/kimi-code/pull/5404) [`9abb45c`](https://github.com/MoonshotAI/kimi-code/commit/9abb45cc93b859ea32d9144548ae7ec3ab96806d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Plan mode in ACP editors and keep the mode picker in sync when reviewing a plan or restoring a session.

- [#5446](https://github.com/MoonshotAI/kimi-code/pull/5446) [`dd2fd11`](https://github.com/MoonshotAI/kimi-code/commit/dd2fd11c7da94a35fb31b952b03375d1819b83c8) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` sometimes crashing on Windows when the editor closes it.

- [#5583](https://github.com/MoonshotAI/kimi-code/pull/5583) [`74475df`](https://github.com/MoonshotAI/kimi-code/commit/74475dfb1a68effddb587ff05c10d843f46ffd77) Thanks [@RealKai42](https://github.com/RealKai42)! - `kimi acp` no longer crashes with exit code 1 when the editor closes it while a background subagent is still running, and the agent is no longer told "Reason: [object Object]" about that subagent after the session is reopened.

- [#5357](https://github.com/MoonshotAI/kimi-code/pull/5357) [`111aae2`](https://github.com/MoonshotAI/kimi-code/commit/111aae25b0b692dc3953d9e621019cd6366a98e0) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` ending a failed turn silently; the editor now receives the error, such as a rejected model request or the per-turn step limit being reached.

- [#5525](https://github.com/MoonshotAI/kimi-code/pull/5525) [`d9f23b5`](https://github.com/MoonshotAI/kimi-code/commit/d9f23b5c56bedfada27388086506bb788da5514a) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` showing a running command's output only after the command ends when the editor offers no terminal.

- [#5547](https://github.com/MoonshotAI/kimi-code/pull/5547) [`94b0604`](https://github.com/MoonshotAI/kimi-code/commit/94b0604f7bd442bfbcc59a968535bf1b7655fb8e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` sometimes asking the editor to approve a tool call or answer a question before showing that tool call.

- [#5510](https://github.com/MoonshotAI/kimi-code/pull/5510) [`3e63682`](https://github.com/MoonshotAI/kimi-code/commit/3e636829d5b34ab39ac6598d4e28cd0b943da54e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` showing the product's own reminders as user messages when an editor reopens a session, show shell commands run in the terminal UI as `$ command` with their output, and show which file each earlier read or edit touched.

- [#5417](https://github.com/MoonshotAI/kimi-code/pull/5417) [`ff4cf7b`](https://github.com/MoonshotAI/kimi-code/commit/ff4cf7badda7c292afeee8123484b9ef89cee4ed) Thanks [@sailist](https://github.com/sailist)! - Show model retry progress in ACP clients.

- [#5455](https://github.com/MoonshotAI/kimi-code/pull/5455) [`562f4be`](https://github.com/MoonshotAI/kimi-code/commit/562f4bea012b413fb2a7a06e3e275d4e8d75e813) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `kimi acp` sometimes not showing the terminal for a command that runs without asking for approval.

- [#5595](https://github.com/MoonshotAI/kimi-code/pull/5595) [`42dc696`](https://github.com/MoonshotAI/kimi-code/commit/42dc696f084a984c800d08bf1fe889f9d3a7d082) Thanks [@sailist](https://github.com/sailist)! - Fix resuming a session sometimes failing with "updated by another client" when an MCP server fails to connect during startup.

- [#5585](https://github.com/MoonshotAI/kimi-code/pull/5585) [`a4bc573`](https://github.com/MoonshotAI/kimi-code/commit/a4bc57319e1ed0840ab5a3217d718b23443fbce8) Thanks [@RealKai42](https://github.com/RealKai42)! - Resuming a session no longer breaks the prompt cache when a permission rule denied a shell command earlier in the session.

- [#5394](https://github.com/MoonshotAI/kimi-code/pull/5394) [`4d833db`](https://github.com/MoonshotAI/kimi-code/commit/4d833dbe5d75f6ab208d4fb904280051ba6f8696) Thanks [@RealKai42](https://github.com/RealKai42)! - Prevent prompts cancelled before their first step from reaching the model.

- [#5662](https://github.com/MoonshotAI/kimi-code/pull/5662) [`59b372d`](https://github.com/MoonshotAI/kimi-code/commit/59b372df009792c7f7208e58d2fc10bbfc11cd05) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix editors connected through `kimi acp` on Windows missing sessions from their history when the folder is spelled with different slashes or letter case.

- [#5462](https://github.com/MoonshotAI/kimi-code/pull/5462) [`79dc02a`](https://github.com/MoonshotAI/kimi-code/commit/79dc02a98f66ca8c4ddc2fedb63f103e26d04401) Thanks [@Grapedge](https://github.com/Grapedge)! - Update the terminal UI: deduplicate prompt history, prefer contiguous matches in searchable pickers, keep Enter from submitting inside path and argument completion menus, let PageUp/PageDown page completion menus, expand fullscreen double-click selection across paths and identifiers, hide HTML comments in markdown, show raw LaTeX when display math exceeds narrow widths, skip clickable links for URLs over 8,192 characters, and stop emitting OSC 133 prompt markers in regular mode so terminal program status stays active.

- [#5538](https://github.com/MoonshotAI/kimi-code/pull/5538) [`2def6b4`](https://github.com/MoonshotAI/kimi-code/commit/2def6b449c0cdf0192c13ec5b544ee04ec9e0efb) Thanks [@7Sageer](https://github.com/7Sageer)! - Compaction close to the context window now summarizes the earliest messages instead of dropping them, and a summary that reaches the output limit fails the compaction instead of being retried.

- [#5639](https://github.com/MoonshotAI/kimi-code/pull/5639) [`c5d039d`](https://github.com/MoonshotAI/kimi-code/commit/c5d039d2ae29430712ecf6e7438e0e6b4f1f93fa) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Exclude discarded thinking tokens from the context token count reported after compaction.

- [#5443](https://github.com/MoonshotAI/kimi-code/pull/5443) [`7157001`](https://github.com/MoonshotAI/kimi-code/commit/715700143f299dc1de5211865a4c9ca48448b3e4) Thanks [@RealKai42](https://github.com/RealKai42)! - Show when the Web composer is waiting for project trust and preserve drafts and attachments.

- [#5785](https://github.com/MoonshotAI/kimi-code/pull/5785) [`83fa756`](https://github.com/MoonshotAI/kimi-code/commit/83fa7566e55579a8b2978390fcbbe86aa62bbcac) Thanks [@sailist](https://github.com/sailist)! - Preserve comments and table order in config.toml when logging in, logging out, or updating settings.

- [#5657](https://github.com/MoonshotAI/kimi-code/pull/5657) [`262d0ce`](https://github.com/MoonshotAI/kimi-code/commit/262d0ce45f485fe0ecdb3c1a92f4e5bdbbf3e864) Thanks [@RealKai42](https://github.com/RealKai42)! - Show a one-line warning naming the invalid config.toml section and key at startup and when the file is broken while Kimi Code is running.

- [#5576](https://github.com/MoonshotAI/kimi-code/pull/5576) [`cad77bf`](https://github.com/MoonshotAI/kimi-code/commit/cad77bfb1013efb72114e90f3cafef8a5d047535) Thanks [@RealKai42](https://github.com/RealKai42)! - Tell the model today's date, and when the date changes, in sessions started from the terminal on Windows.

- [#5592](https://github.com/MoonshotAI/kimi-code/pull/5592) [`10cbda8`](https://github.com/MoonshotAI/kimi-code/commit/10cbda8cc3f4e39e860caba6f321c26023a4e196) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix updated MCP tools appearing unavailable in ongoing and restored conversations.

- [#5454](https://github.com/MoonshotAI/kimi-code/pull/5454) [`5b4fa96`](https://github.com/MoonshotAI/kimi-code/commit/5b4fa96cb8a2ac3bd9398e4d5ffba93b7e631d47) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix automatic compaction being discarded and turns ending as cancelled when `loop_control.compaction_trigger_ratio` is set below 0.85.

- [#5452](https://github.com/MoonshotAI/kimi-code/pull/5452) [`90c3ca6`](https://github.com/MoonshotAI/kimi-code/commit/90c3ca6b01d2cd837b1f461eca4e6ecf4f316fe3) Thanks [@RealKai42](https://github.com/RealKai42)! - Rank files excluded by `.gitignore` below equally matching `@` file suggestions outside a git repository when fd is installed.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Add a 30-second timeout to FetchURL requests.

- [#5651](https://github.com/MoonshotAI/kimi-code/pull/5651) [`ca5a5c2`](https://github.com/MoonshotAI/kimi-code/commit/ca5a5c217fa8d971ce7039f565303fffcaacb055) Thanks [@sailist](https://github.com/sailist)! - Prevent FetchURL from crashing when concurrent HTTPS requests encounter unreachable IPv6 addresses.

- [#5599](https://github.com/MoonshotAI/kimi-code/pull/5599) [`a271189`](https://github.com/MoonshotAI/kimi-code/commit/a27118918d9d170bf7b003d5a5dc058a0518d5e8) Thanks [@sailist](https://github.com/sailist)! - Prevent undone prompts from reappearing and keep follow-up turns correctly assigned when forking older sessions.

- [#5372](https://github.com/MoonshotAI/kimi-code/pull/5372) [`14958e0`](https://github.com/MoonshotAI/kimi-code/commit/14958e050fd38d691b28fe199ca13087962224d4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Replace unintended browser focus outlines and message or scroll container focus rings with theme-consistent keyboard focus styles.

- [#5182](https://github.com/MoonshotAI/kimi-code/pull/5182) [`859b5f0`](https://github.com/MoonshotAI/kimi-code/commit/859b5f019c2f257821cad01377d687af84f3719c) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Preserve subagent and swarm timeout environment variables in print mode when they match the default value.

- [#5293](https://github.com/MoonshotAI/kimi-code/pull/5293) [`a978771`](https://github.com/MoonshotAI/kimi-code/commit/a9787719237f39d605a4a4d1853f319ab3e30c70) Thanks [@Grapedge](https://github.com/Grapedge)! - Support mouse selection and scrolling in fullscreen `/sessions`, `/worktree`, and choice dialogs.

- [#5761](https://github.com/MoonshotAI/kimi-code/pull/5761) [`13b273f`](https://github.com/MoonshotAI/kimi-code/commit/13b273f487c2bbab214c77e1274a6846d7c7c8d0) Thanks [@sailist](https://github.com/sailist)! - Fix Kimi requests failing with schema validation errors when MCP tools use mixed-type enums, nullable type arrays, unions with a parent type, tuples, or recursive references.

- [#5467](https://github.com/MoonshotAI/kimi-code/pull/5467) [`dd79452`](https://github.com/MoonshotAI/kimi-code/commit/dd7945232816041af388bf89fbd1ffaf6185828a) Thanks [@Grapedge](https://github.com/Grapedge)! - Switch between regular and fullscreen TUI modes immediately from `/settings`, `/reload`, and `/reload-tui` without restarting the CLI.

- [#5505](https://github.com/MoonshotAI/kimi-code/pull/5505) [`d98f858`](https://github.com/MoonshotAI/kimi-code/commit/d98f858e15d2a0d45bc5142d1dc79b39feaa2a3d) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix Remote Control reporting it is already running, sessions reporting they are in use, and updates staying blocked after the process holding the lock exited and another program reused its process ID.

- [#5487](https://github.com/MoonshotAI/kimi-code/pull/5487) [`b8f4b35`](https://github.com/MoonshotAI/kimi-code/commit/b8f4b356dd6b000ec61f1f8c44348ced59bef0c9) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix skills, `AGENTS.md` files, and project configuration created just as file watching starts going unnoticed on macOS.

- [#5762](https://github.com/MoonshotAI/kimi-code/pull/5762) [`8b154cb`](https://github.com/MoonshotAI/kimi-code/commit/8b154cb6b06f007eb41cf072f0e6c853db3d6858) Thanks [@sailist](https://github.com/sailist)! - Support `additionalContext` in `UserPromptSubmit` hooks and keep rejected startup permission flags from overriding the footer mode under organization-managed policy.

- [#5555](https://github.com/MoonshotAI/kimi-code/pull/5555) [`25b3431`](https://github.com/MoonshotAI/kimi-code/commit/25b343109e15acaadcbc3df2457f6071ad2a3264) Thanks [@sailist](https://github.com/sailist)! - Allow project MCP config files to disable a same-named user server with `{ "enabled": false }` without repeating its connection settings, avoid starting lower-priority MCP servers that are shadowed by a higher-priority source, and share MCP connections across sessions in the same project until the last session releases them.

- [#5433](https://github.com/MoonshotAI/kimi-code/pull/5433) [`357a311`](https://github.com/MoonshotAI/kimi-code/commit/357a3118c5cebea4991fa4c6beb4d6db251499e5) Thanks [@sailist](https://github.com/sailist)! - Load MCP tools on demand by default and cap the startup wait for MCP discovery at 2 seconds (`[mcp] startup_wait_ms`), letting slow-starting servers finish connecting in the background without blocking new sessions. Set `deferred: false` or `[mcp] default_deferred = false` to restore top-level inline tools, and reconnect failed initial stdio servers manually from `/mcp`.

- [#5573](https://github.com/MoonshotAI/kimi-code/pull/5573) [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339) Thanks [@RealKai42](https://github.com/RealKai42)! - Relative `extra_skill_dirs` entries now apply to every directory of a multi-directory workspace, not only the working directory.

- [#5659](https://github.com/MoonshotAI/kimi-code/pull/5659) [`d0a3bbe`](https://github.com/MoonshotAI/kimi-code/commit/d0a3bbe172a048a38228a6f15fb0434481f17cb6) Thanks [@RealKai42](https://github.com/RealKai42)! - Restarting or reloading a session no longer breaks the prompt cache after a batch of tool calls in which a permission rule denied one call.

- [#5778](https://github.com/MoonshotAI/kimi-code/pull/5778) [`d9284c0`](https://github.com/MoonshotAI/kimi-code/commit/d9284c04e219b06c94dd627815940672811c23c7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Wait for plugin subagent profile reloads before plugin operations return.

- [#5643](https://github.com/MoonshotAI/kimi-code/pull/5643) [`31b168d`](https://github.com/MoonshotAI/kimi-code/commit/31b168d300f0a6386391e793154d2fe2d8d8609d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - The model picker and the provider manager show a provider's display name when one is set.

- [#5769](https://github.com/MoonshotAI/kimi-code/pull/5769) [`6214c0a`](https://github.com/MoonshotAI/kimi-code/commit/6214c0afa366225f4b0bf27a60688c7b977b7963) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fall back to local media when an uploaded image or video reference no longer exists on the server.

- [#5532](https://github.com/MoonshotAI/kimi-code/pull/5532) [`0235ca0`](https://github.com/MoonshotAI/kimi-code/commit/0235ca0c06d0f80ea8324c3cb557c4fe99ce1403) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix quitting, or changing a remote environment, taking about five extra seconds after a git, gh or ripgrep command failed to start on that host, for example when gh is not installed there.

- [#5613](https://github.com/MoonshotAI/kimi-code/pull/5613) [`4452ad9`](https://github.com/MoonshotAI/kimi-code/commit/4452ad9632d9535a36de34a1f90631179d0f2083) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix Remote Control sometimes leaving a stale lock file behind on exit.

- [#5617](https://github.com/MoonshotAI/kimi-code/pull/5617) [`5f7f90a`](https://github.com/MoonshotAI/kimi-code/commit/5f7f90a98fe2e5d9ce21f1eabcb96699f26c7b93) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix resumed sessions not showing that an earlier turn failed or was stopped.

- [#5204](https://github.com/MoonshotAI/kimi-code/pull/5204) [`e6b16c4`](https://github.com/MoonshotAI/kimi-code/commit/e6b16c44d53d8573c8c624d4e67d0bf02f74d75d) Thanks [@Grapedge](https://github.com/Grapedge)! - Directories in the same git repository, including its worktrees, now belong to one project by default. `kimi -c` and the session picker no longer include sessions from desktop projects, and a `.kimi-code/mcp.json` in a subdirectory is no longer read.

- [#5591](https://github.com/MoonshotAI/kimi-code/pull/5591) [`63ed5a8`](https://github.com/MoonshotAI/kimi-code/commit/63ed5a898fce429f14a74a36b372c0142c4039f7) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix responses being truncated when many deferred tools are available.

- [#5573](https://github.com/MoonshotAI/kimi-code/pull/5573) [`abde108`](https://github.com/MoonshotAI/kimi-code/commit/abde108ee399630b93b77cba8bf144a0e8d53339) Thanks [@RealKai42](https://github.com/RealKai42)! - Resumed sessions now tell the model about skills, project directories, AGENTS.md files and subagents that changed while the session was closed.

- [#5649](https://github.com/MoonshotAI/kimi-code/pull/5649) [`da8bdbb`](https://github.com/MoonshotAI/kimi-code/commit/da8bdbb8a5ed87ec011ecac1e36803477a92a2da) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the experimental Auto Review feature, including the `[auto_review]` and `[experimental] auto_review` settings and review status in tool cards and approval prompts.

- [#5413](https://github.com/MoonshotAI/kimi-code/pull/5413) [`fdd8d24`](https://github.com/MoonshotAI/kimi-code/commit/fdd8d245aca7ec04ee65b53419e415804c6ba648) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep deleted sessions out of refreshed session lists, including in ACP editors.

- [#5620](https://github.com/MoonshotAI/kimi-code/pull/5620) [`2c5ce9a`](https://github.com/MoonshotAI/kimi-code/commit/2c5ce9af4534e34101a5fc0b269f8e7375bce253) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix missed skill updates while workspace catalogs are being refreshed on macOS.

- [#5478](https://github.com/MoonshotAI/kimi-code/pull/5478) [`e74f142`](https://github.com/MoonshotAI/kimi-code/commit/e74f14284ea59978506fa0bc7f704bc23c79c618) Thanks [@RealKai42](https://github.com/RealKai42)! - Show a failed context compaction and its reason in the conversation in the desktop app and web UI, instead of only noting that it did not finish.

- [#5618](https://github.com/MoonshotAI/kimi-code/pull/5618) [`26c2240`](https://github.com/MoonshotAI/kimi-code/commit/26c22409910da4366029937ae24255d3ddbcd48c) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix missing session titles for sessions started by invoking a skill, and generate titles after the first turn for skill-started sessions.

- [#5396](https://github.com/MoonshotAI/kimi-code/pull/5396) [`9101127`](https://github.com/MoonshotAI/kimi-code/commit/9101127e7d813528bff127495d85b4c48b3e49a8) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Hide the redundant `skill:` prefix from skill names in the slash command menu.

- [#5638](https://github.com/MoonshotAI/kimi-code/pull/5638) [`1f2f714`](https://github.com/MoonshotAI/kimi-code/commit/1f2f71446afd323119650e99b5466aaa29bc0ebb) Thanks [@sailist](https://github.com/sailist)! - Keep the request tool list unchanged when MCP servers connect after startup or add tools mid-session, preserving prompt cache prefixes. On models without dynamic tool loading, these tools are only announced in a reminder; increase `[mcp] startup_wait_ms` or start a new session to call them directly.

- [#5749](https://github.com/MoonshotAI/kimi-code/pull/5749) [`dae55c9`](https://github.com/MoonshotAI/kimi-code/commit/dae55c916d9ea10fea5853b1aa2522b2a8a141a3) Thanks [@sailist](https://github.com/sailist)! - Stop spurious tool update reminders when MCP tools only change loading mode, and deliver updated tool descriptions without disabling the tool.

- [#5640](https://github.com/MoonshotAI/kimi-code/pull/5640) [`2799623`](https://github.com/MoonshotAI/kimi-code/commit/27996233a18748d5644dc5d3fada4b0e98648be1) Thanks [@RealKai42](https://github.com/RealKai42)! - Restarting or reloading a session no longer breaks the prompt cache when the session wrote or edited files earlier.

- [#5730](https://github.com/MoonshotAI/kimi-code/pull/5730) [`d4f14dd`](https://github.com/MoonshotAI/kimi-code/commit/d4f14dda086bdede47bd656386500981e2ba85a5) Thanks [@7Sageer](https://github.com/7Sageer)! - After context compaction, the agent sees the current list of loadable MCP tools right away instead of being told that already disconnected tools are available.

- [#5479](https://github.com/MoonshotAI/kimi-code/pull/5479) [`59dda4a`](https://github.com/MoonshotAI/kimi-code/commit/59dda4ada5a5f0b621d156e580fa9b9032b611bf) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Tower tool calls timing out while waiting for Tower's state or inbox lock when several agents write at the same time. Tower is experimental; enable it with `[experimental] tower = true` in `config.toml` or `KIMI_CODE_EXPERIMENTAL_TOWER=1`.

- [#5481](https://github.com/MoonshotAI/kimi-code/pull/5481) [`b31ad09`](https://github.com/MoonshotAI/kimi-code/commit/b31ad09c4fead200f583f520bdb2a2fe73fb7de0) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Fix Tower mode mutual exclusion with Plan, Swarm, and Goal modes, and remove the NotifyUser tool from Tower worker profiles.

- [#5416](https://github.com/MoonshotAI/kimi-code/pull/5416) [`932e6fe`](https://github.com/MoonshotAI/kimi-code/commit/932e6fe4ffa954d0d9d27b1d10c37a39a836e153) Thanks [@7Sageer](https://github.com/7Sageer)! - Truncate oversized `!` shell command output before adding it to the conversation context.

- [#5808](https://github.com/MoonshotAI/kimi-code/pull/5808) [`099f5a8`](https://github.com/MoonshotAI/kimi-code/commit/099f5a8f408e34d97d9585428a45624f8526d398) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Exclude background task notifications from the terminal history turn limit so finished background tasks no longer hide earlier conversation.

- [#5590](https://github.com/MoonshotAI/kimi-code/pull/5590) [`3f3b06f`](https://github.com/MoonshotAI/kimi-code/commit/3f3b06f8c50b10f2fed904d8a98146089b48d4e1) Thanks [@Grapedge](https://github.com/Grapedge)! - Add fullscreen mouse scrolling, tab switching, and option click support to the /model, /undo, question, model-switch confirmation, and cache-expiry dialogs.

- [#5594](https://github.com/MoonshotAI/kimi-code/pull/5594) [`2dd8984`](https://github.com/MoonshotAI/kimi-code/commit/2dd8984432745e35d5a5086d7dd470f663ecfd64) Thanks [@Grapedge](https://github.com/Grapedge)! - Add fullscreen mouse scrolling, text selection, hover highlights, double-click task opening, and action-bar clicks to the /tasks browser, task output viewer, subagent activity viewer, and approval diff preview.

- [#5588](https://github.com/MoonshotAI/kimi-code/pull/5588) [`87058b9`](https://github.com/MoonshotAI/kimi-code/commit/87058b9085560b5d165d53a55ce6e938a134d2d4) Thanks [@Grapedge](https://github.com/Grapedge)! - Add fullscreen mouse scrolling, text selection, and click support to the /btw panel and /effort selector.

- [#5628](https://github.com/MoonshotAI/kimi-code/pull/5628) [`74d8315`](https://github.com/MoonshotAI/kimi-code/commit/74d8315a518d6e74cb2ca029e34d645e7f289793) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the terminal UI staying busy after `/init` finishes, which also held back the messages sent afterwards.

- [#5460](https://github.com/MoonshotAI/kimi-code/pull/5460) [`46beafd`](https://github.com/MoonshotAI/kimi-code/commit/46beafd3da53441749d6d0ceadebad7f75b320e8) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop the terminal UI from keeping the cut-off part of a reply after a dropped model response is retried.

- [#5456](https://github.com/MoonshotAI/kimi-code/pull/5456) [`fef5a9b`](https://github.com/MoonshotAI/kimi-code/commit/fef5a9b8248eafeacd552ed29ea07274eca99973) Thanks [@Grapedge](https://github.com/Grapedge)! - Show a live spinner and current step in the footer while exiting, including worktree deletion progress.

- [#5626](https://github.com/MoonshotAI/kimi-code/pull/5626) [`18fdf03`](https://github.com/MoonshotAI/kimi-code/commit/18fdf030913e8945702521bead84e69a91433192) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix duplicated or misassigned follow-up messages when reopening or forking older conversations.

- [#5663](https://github.com/MoonshotAI/kimi-code/pull/5663) [`5eb183d`](https://github.com/MoonshotAI/kimi-code/commit/5eb183d973d818688bf47b6cde5c84648e4b5c80) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Keep `kimi web` pins, sidebar order and layout, and project names when it opens on another port, and stop showing onboarding again there.

- [#5544](https://github.com/MoonshotAI/kimi-code/pull/5544) [`71b385b`](https://github.com/MoonshotAI/kimi-code/commit/71b385b4473233b0d636b10e6cf50d21497f6821) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `/undo` right after a turn sometimes failing with "Wire journal changed while the undo switch triple was appended".

- [#5406](https://github.com/MoonshotAI/kimi-code/pull/5406) [`23d230f`](https://github.com/MoonshotAI/kimi-code/commit/23d230fe155c48f1dc96dd9440db21c1038549f4) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Unify inline file, mention, attachment, and quote pills and text links with shared colors, consistent icons, compact spacing, and underline hover feedback.

- [#5434](https://github.com/MoonshotAI/kimi-code/pull/5434) [`e3b1904`](https://github.com/MoonshotAI/kimi-code/commit/e3b19047a742b495c4495d49aef3573ff4b26bb1) Thanks [@RealKai42](https://github.com/RealKai42)! - Report cleanup failures from `kimi web` on stderr and return exit code 1.

- [#5792](https://github.com/MoonshotAI/kimi-code/pull/5792) [`821ff45`](https://github.com/MoonshotAI/kimi-code/commit/821ff4551c699e79899e4376a8561816ff1df982) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the native Windows build of `kimi` and `kimi web` exiting without an error at random while it opens network connections.

- [#5754](https://github.com/MoonshotAI/kimi-code/pull/5754) [`e88cccc`](https://github.com/MoonshotAI/kimi-code/commit/e88ccccfd8db7eed5c096b0fb2627e26c6195f99) Thanks [@sailist](https://github.com/sailist)! - Reopening long sessions with background task history uses less memory and no longer runs out of heap from repeatedly loading the full session log.

## 2.8.1

### Patch Changes

- [`2ad500f`](https://github.com/MoonshotAI/kimi-code/commit/2ad500f948cf56b9fc2759e64c3f7145653e7f83) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Canceling Gemini and Vertex AI requests now closes the connection immediately.

- [`2ad500f`](https://github.com/MoonshotAI/kimi-code/commit/2ad500f948cf56b9fc2759e64c3f7145653e7f83) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Preserve token usage when canceling a Gemini or Vertex AI request.

- [#5516](https://github.com/MoonshotAI/kimi-code/pull/5516) [`0a9c794`](https://github.com/MoonshotAI/kimi-code/commit/0a9c794c0dadf383b9f19955280be8d6c7e26421) Thanks [@sailist](https://github.com/sailist)! - Fix unloaded_tool session errors when tools change or a session resumes.

## 2.8.0

### Minor Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve prompt prediction interactions. Enable with KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION=1 and press Tab or Right Arrow to accept.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the experimental `fork` parameter that let `Agent` and `AgentSwarm` start subagents with the caller's conversation history.

### Patch Changes

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix approval and question prompts occasionally not appearing in the web UI while the session waits for an answer.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix commands moved to the background after a foreground timeout flooding the conversation context with their full accumulated output.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically approve statically verified read-only Bash commands in Always Ask mode. Add an `ask` permission rule to keep confirming them.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Web: Fix avatars not displaying.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep long plugin catalogs scrollable with stable panel dimensions and concise entries.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Allow queuing context compaction from the context panel in `kimi web` while a turn is running without showing a separate queued toast, show elapsed time beside the compaction status indicator, and render a token-delta summary card when compaction finishes.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add Context usage, an experimental view of context usage and composition in the composer ring and session info sidebar, with a details panel listing each item the model receives. Turn it on in Settings → Lab.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Skip the legacy `[experimental]` section when migrating configuration from kimi-cli instead of carrying entries such as `tower` or `wait_for`.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix MCP tools discovered during session startup being unavailable for the whole session. Session creation and resume now wait for initial MCP server connections to settle, bounded by the per-server startup timeout.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix MCP servers being started more than once when the CLI starts.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Send saved image and video filenames to the model provider, with their absolute paths in local execution environments.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Recover conversations when an uploaded image or video can no longer be read: after a matching provider 400, the failed upload is confirmed via the file status endpoint, permanently marked to skip re-upload, and resent inline from the local original.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an experimental Sessions entry to the @ menu in `kimi web` for referencing other sessions in a message. Turn it on in Settings > Lab > Session mentions, then type @, open Sessions, and search by title, last message, or session ID.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the jump-to-latest button in the conversation stopping partway instead of reaching the bottom on mobile, especially in Safari.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Stop hover tooltips from opening and staying on screen after taps on touch devices.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix approved plans being marked as failed tool calls in the conversation.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Retry when a provider returns an invalid tool call.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Automatically reclaim session locks recorded under a different hostname. Shared state directories no longer protect live holders across machines or containers.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Continue a failed turn in place without adding a synthetic "Continue" user message. Click Continue on the error card after a failed turn.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix conversations with image or video attachments sometimes failing to render in `kimi web` and showing "Something went wrong".

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a stop button and double-Escape interrupt to side chats, prompt before closing non-empty or active side-chat tabs, and terminate the background side-chat agent on close.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Show the current `[secondary_model]` model choices to the agent as soon as they change mid-session, without changing subagent tool definitions, and reject `model` when resuming an existing subagent instead of ignoring it.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix TUI rendering issues during compaction.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove steered messages from the TUI queue as soon as the engine accepts them.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Tower reviewer model follows tower; artifact missions merge on the user's merge intent.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Resume sessions whose saved model was removed from `config.toml` with a warning to select another model, and block sending prompts until an available model is chosen with `/model`.

- [#5414](https://github.com/MoonshotAI/kimi-code/pull/5414) [`132c4e8`](https://github.com/MoonshotAI/kimi-code/commit/132c4e88b1d316a7d9a9b2f20df4d59a88061dc7) Thanks [@liruifengv](https://github.com/liruifengv)! - Suppress completion notifications in the web and desktop apps between consecutive queued turns, while still notifying when background tasks remain running.

## 2.7.3

### Patch Changes

- [#5300](https://github.com/MoonshotAI/kimi-code/pull/5300) [`fce3af9`](https://github.com/MoonshotAI/kimi-code/commit/fce3af9e694a5a572699546ebe8e28ccf004ed88) Thanks [@Grapedge](https://github.com/Grapedge)! - Rate individual replies or send feedback from the account menu or with `/feedback` in `kimi web`.

- [#5212](https://github.com/MoonshotAI/kimi-code/pull/5212) [`2348f53`](https://github.com/MoonshotAI/kimi-code/commit/2348f531923616e250639bf66dcbf67c169ee4ab) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix sessions that could not open after their model became unavailable.

## 2.7.2

### Patch Changes

- [#5191](https://github.com/MoonshotAI/kimi-code/pull/5191) [`7baee3c`](https://github.com/MoonshotAI/kimi-code/commit/7baee3cd9d74ac07efdf4a8587c19c1574fffbd2) Thanks [@chengluyu](https://github.com/chengluyu)! - Web: Fix the draft thinking effort inherited from the global thinking setting reverting to the model default after sending.

## 2.7.1

### Patch Changes

- [#5170](https://github.com/MoonshotAI/kimi-code/pull/5170) [`c2bec3f`](https://github.com/MoonshotAI/kimi-code/commit/c2bec3fb8e42aca9a7f7b3b80eff9dc1230d332c) Thanks [@liruifengv](https://github.com/liruifengv)! - Web: Fix draft thinking effort selections reverting to the model default after sending.

- [#5165](https://github.com/MoonshotAI/kimi-code/pull/5165) [`170c729`](https://github.com/MoonshotAI/kimi-code/commit/170c729e5e83472eea276458cf7a6c65489b57a3) Thanks [@sailist](https://github.com/sailist)! - Fix turn-specific fork failures after restoring sessions with in-turn steering.

- [#5173](https://github.com/MoonshotAI/kimi-code/pull/5173) [`7b20daf`](https://github.com/MoonshotAI/kimi-code/commit/7b20daf7ce8c734ad6150c5f56a9c107e0ecb44f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Web: Fix the input composer disappearing when accessed over insecure HTTP.

- [#5166](https://github.com/MoonshotAI/kimi-code/pull/5166) [`f0ea8ac`](https://github.com/MoonshotAI/kimi-code/commit/f0ea8ac1c02a3b37586d24c77c518c730a9afb2c) Thanks [@sailist](https://github.com/sailist)! - Keep queued prompts pending until background notification turns finish.

## 2.7.0

### Minor Changes

- [#4895](https://github.com/MoonshotAI/kimi-code/pull/4895) [`88e3c20`](https://github.com/MoonshotAI/kimi-code/commit/88e3c20739a20a9a4003e366db7ecad9b88e10bd) Thanks [@sailist](https://github.com/sailist)! - Add support for Amazon Bedrock providers, configured with `type = "bedrock"` and `AWS_REGION`.

- [#4754](https://github.com/MoonshotAI/kimi-code/pull/4754) [`482936a`](https://github.com/MoonshotAI/kimi-code/commit/482936afceaec4d513aa28f7b7e6b461e35e105f) Thanks [@sailist](https://github.com/sailist)! - Add experimental next-prompt predictions in the TUI after completed turns. Enable with KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION=1 and press Tab or Right Arrow to accept.

- [#5042](https://github.com/MoonshotAI/kimi-code/pull/5042) [`7e2c565`](https://github.com/MoonshotAI/kimi-code/commit/7e2c565e31fb81169a30bc924ff0f88a36f88c66) Thanks [@7Sageer](https://github.com/7Sageer)! - The feedback dialog accepts multiple lines, and thanks you for helping improve Kimi.

- [#4890](https://github.com/MoonshotAI/kimi-code/pull/4890) [`90d3a66`](https://github.com/MoonshotAI/kimi-code/commit/90d3a66c644d56f2e3a9d4ae9e55e59375fb750d) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a Follow-up behavior setting under /settings; pick Steer to make Enter steer your message into the running turn instead of queueing it.

- [#5049](https://github.com/MoonshotAI/kimi-code/pull/5049) [`a09bf85`](https://github.com/MoonshotAI/kimi-code/commit/a09bf8573cdfaa611366b7ca8c7bfefb1727409b) Thanks [@Grapedge](https://github.com/Grapedge)! - View running foreground agents and their activity in `/tasks`.

- [#4966](https://github.com/MoonshotAI/kimi-code/pull/4966) [`84439d5`](https://github.com/MoonshotAI/kimi-code/commit/84439d5f4ec7bcf69f3e1a5ba0e3145d8dddff08) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add `kimi web --json`, `GET /api/v1/sessions/{session_id}/interactions`, `POST /api/v1/sessions/{session_id}:wait`, and `GET /api/v1/kap.md` for HTTP-driven KAP automation.

- [#4784](https://github.com/MoonshotAI/kimi-code/pull/4784) [`13d363e`](https://github.com/MoonshotAI/kimi-code/commit/13d363e1800152daecffd80b67f0986d492df811) Thanks [@7Sageer](https://github.com/7Sageer)! - Run the local server without opening a browser with `kimi server` (pass `--open` to open the web UI).

### Patch Changes

- [#4910](https://github.com/MoonshotAI/kimi-code/pull/4910) [`6130601`](https://github.com/MoonshotAI/kimi-code/commit/61306018717cc45caa73ce591f4ef51f41981a29) Thanks [@7Sageer](https://github.com/7Sageer)! - Allow resuming sessions that are open in another client.

- [#4886](https://github.com/MoonshotAI/kimi-code/pull/4886) [`1fc7be4`](https://github.com/MoonshotAI/kimi-code/commit/1fc7be400100695a93ee5d12d812e626b608280d) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix corrupted characters in the truncated output of background Bash tasks.

- [#5053](https://github.com/MoonshotAI/kimi-code/pull/5053) [`50ec3c3`](https://github.com/MoonshotAI/kimi-code/commit/50ec3c3940a3f265cf1b99123d6d2ebf9c23aaa0) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Expose `KIMI_CODE_SESSION_ID` and `KIMI_CODE_WORKSPACE_ID` in `Bash` tool child processes.

- [#5096](https://github.com/MoonshotAI/kimi-code/pull/5096) [`cab0c0e`](https://github.com/MoonshotAI/kimi-code/commit/cab0c0e5ad031cbdb172f1337bbebbceaebe2cba) Thanks [@sailist](https://github.com/sailist)! - Prevent compaction requests from exceeding the output limits of Claude Opus 5 and Haiku 5 models.

- [#4844](https://github.com/MoonshotAI/kimi-code/pull/4844) [`4108143`](https://github.com/MoonshotAI/kimi-code/commit/410814349d4677fc2844ad79069b0ad4a751303a) Thanks [@Grapedge](https://github.com/Grapedge)! - Show CronCreate, CronDelete, and MCP authorization calls on their own line instead of in the compact tool call summary, with the authorization link shown while it waits and the reason shown if it fails.

- [#4891](https://github.com/MoonshotAI/kimi-code/pull/4891) [`f538d53`](https://github.com/MoonshotAI/kimi-code/commit/f538d534cc9f4e96f4bacfdf02e28df682a4f611) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Remove `/api/v2/mcp/*` and `POST /api/v1/mcp/servers/{id}:restart`, serving MCP server and OAuth management on `/api/v1/mcp/*` instead of the live-session `/api/v1/mcp/servers` list.

- [#4891](https://github.com/MoonshotAI/kimi-code/pull/4891) [`f538d53`](https://github.com/MoonshotAI/kimi-code/commit/f538d534cc9f4e96f4bacfdf02e28df682a4f611) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Remove `/api/v2/sessions*` and serve grouped views, git metadata, id projections, and batch `:archive`/`:restore` on `/api/v1/sessions*`, replacing `include_archive`, `archived_only`, and `exclude_empty` with `archived` and `has_prompt`.

- [#4979](https://github.com/MoonshotAI/kimi-code/pull/4979) [`fec7428`](https://github.com/MoonshotAI/kimi-code/commit/fec742878d73678082b304c887e4fb1564088c54) Thanks [@7Sageer](https://github.com/7Sageer)! - Restore the original environment and tools after closing an ACP session preview.

- [#5021](https://github.com/MoonshotAI/kimi-code/pull/5021) [`5ae9739`](https://github.com/MoonshotAI/kimi-code/commit/5ae973905cb3b2f80e3a781ec21f7bc5e76ee205) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix /btw failing when another client has updated the current session.

- [#5013](https://github.com/MoonshotAI/kimi-code/pull/5013) [`2931c7e`](https://github.com/MoonshotAI/kimi-code/commit/2931c7efd542a7cb2486faec0fc35bc2fde0f533) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix session list loading for grouped sessions across SSH hosts.

- [#5015](https://github.com/MoonshotAI/kimi-code/pull/5015) [`de1fdaa`](https://github.com/MoonshotAI/kimi-code/commit/de1fdaa89d34800e6f37af88987c9adc9baab8c4) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix unpaginated session ID lists across SSH hosts and honor the requested sort order.

- [#4868](https://github.com/MoonshotAI/kimi-code/pull/4868) [`68b849c`](https://github.com/MoonshotAI/kimi-code/commit/68b849c90d38f08fd1e11fdb37694e6b856eb90a) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix subagents timing out immediately in `kimi -p` and when `[subagent] timeout_ms = 0` is set.

- [#4866](https://github.com/MoonshotAI/kimi-code/pull/4866) [`0ea324c`](https://github.com/MoonshotAI/kimi-code/commit/0ea324cafb4b1754ae5b1737147a141a618d4a4e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix conversation history disappearing during live trimming, long-turn folding, and replay of damaged session journals.

- [#5056](https://github.com/MoonshotAI/kimi-code/pull/5056) [`b37c9bb`](https://github.com/MoonshotAI/kimi-code/commit/b37c9bb857d556034afcb0004beaba6e2c2bb15a) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix Vertex AI authentication with Google ADC and honor the configured project and location.

- [#5102](https://github.com/MoonshotAI/kimi-code/pull/5102) [`0b73b62`](https://github.com/MoonshotAI/kimi-code/commit/0b73b629dea1a8918813d2e3eb46bb597a5dad32) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep local projects visible when an SSH host stops responding and fix loading older project sessions in the Web sidebar.

- [#5045](https://github.com/MoonshotAI/kimi-code/pull/5045) [`baa7b4b`](https://github.com/MoonshotAI/kimi-code/commit/baa7b4bcfcb86f558318f220686c60eddd9ab4a4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Include the host `product` name in `~/.kimi-code/server/instances/*.json` and `GET /api/v1/meta`.

- [#4784](https://github.com/MoonshotAI/kimi-code/pull/4784) [`13d363e`](https://github.com/MoonshotAI/kimi-code/commit/13d363e1800152daecffd80b67f0986d492df811) Thanks [@7Sageer](https://github.com/7Sageer)! - Support configuring SSH hosts for Kimi Code projects, with each host using its own Kimi login and optional copied custom model providers.

  Fix missing or out-of-order sessions when paging projects across SSH hosts.

## 2.6.3

### Patch Changes

- [#4994](https://github.com/MoonshotAI/kimi-code/pull/4994) [`2016917`](https://github.com/MoonshotAI/kimi-code/commit/20169174c815ada19093bc687b1433ef8b52f8f9) Thanks [@sailist](https://github.com/sailist)! - 修复前台 Shell 命令输出重复且加载状态不消失的问题。

- [#4982](https://github.com/MoonshotAI/kimi-code/pull/4982) [`9d7f9af`](https://github.com/MoonshotAI/kimi-code/commit/9d7f9af9fba7d1282873a31ec8486f9ea956c591) Thanks [@sailist](https://github.com/sailist)! - 修复了若干已知的问题。

- [#4999](https://github.com/MoonshotAI/kimi-code/pull/4999) [`9bf2891`](https://github.com/MoonshotAI/kimi-code/commit/9bf2891bc629bd0fa6b826b7c10762e4a45765be) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - 修复 Windows 上 WebBridge 守护进程运行时无法更新的问题。

- [#4995](https://github.com/MoonshotAI/kimi-code/pull/4995) [`f6996a9`](https://github.com/MoonshotAI/kimi-code/commit/f6996a9292cd970491247d00783f18e92991f417) Thanks [@sailist](https://github.com/sailist)! - 修复每轮回复完成后外部 Stop 钩子未执行的问题。

- [#4989](https://github.com/MoonshotAI/kimi-code/pull/4989) [`9c75e5a`](https://github.com/MoonshotAI/kimi-code/commit/9c75e5aa97e6720add1f7e5833d5b31d99bb25c4) Thanks [@sailist](https://github.com/sailist)! - 修复恢复或创建会话分支时后台任务通知意外触发新回复的问题。

- [#4992](https://github.com/MoonshotAI/kimi-code/pull/4992) [`0617b20`](https://github.com/MoonshotAI/kimi-code/commit/0617b20ce76cd4aaf6be8c8b6093b424833e2746) Thanks [@sailist](https://github.com/sailist)! - 修复后台通知导致 Tower 任务意外停止的问题。

## 2.6.2

### Patch Changes

- [#4875](https://github.com/MoonshotAI/kimi-code/pull/4875) [`4c72e1d`](https://github.com/MoonshotAI/kimi-code/commit/4c72e1d53b33c69c5f3e2bd293cb117577becbd7) Thanks [@7Sageer](https://github.com/7Sageer)! - Support optional `search_url` and `feedback_url` fields on custom registry (`api.json`) providers for `WebSearch` and `/feedback`.

- [#4876](https://github.com/MoonshotAI/kimi-code/pull/4876) [`d532f4f`](https://github.com/MoonshotAI/kimi-code/commit/d532f4f9adf8633a515d0628bc97247dd91dcfbc) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the text-only "No attachment" option from `/feedback` (text-only `/feedback` submissions are no longer available), show the current session's files before confirmation, and include session `request_id` metadata.

- [#4885](https://github.com/MoonshotAI/kimi-code/pull/4885) [`ec35f9a`](https://github.com/MoonshotAI/kimi-code/commit/ec35f9ac158c195d17b4736054e4ffc16dac3c3c) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix multi-second loading delays when reopening long sessions with many tool calls.

- [#4905](https://github.com/MoonshotAI/kimi-code/pull/4905) [`90d8e31`](https://github.com/MoonshotAI/kimi-code/commit/90d8e31ba34eef50d25b9e8020501c4e46a59d9d) Thanks [@sailist](https://github.com/sailist)! - Reject failed or unfinished Kimi media uploads instead of caching unusable file references.

- [#4922](https://github.com/MoonshotAI/kimi-code/pull/4922) [`a27bd82`](https://github.com/MoonshotAI/kimi-code/commit/a27bd82d32061d68a012ececa8d6f6dbe6ce9df8) Thanks [@sailist](https://github.com/sailist)! - Fix missing live subagent updates in the Swarm panel during execution.

- [#4927](https://github.com/MoonshotAI/kimi-code/pull/4927) [`102bc1f`](https://github.com/MoonshotAI/kimi-code/commit/102bc1f96b7bbf3845f25c043c3cad30b6f539a9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Improved interactions and fixed known bugs.

## 2.6.1

### Patch Changes

- [#4888](https://github.com/MoonshotAI/kimi-code/pull/4888) [`0341ca4`](https://github.com/MoonshotAI/kimi-code/commit/0341ca4f81e11fd57df2fa7ac98f42ee8afb80ae) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix multi-second loading delays when reopening long sessions.

- [#4907](https://github.com/MoonshotAI/kimi-code/pull/4907) [`397248f`](https://github.com/MoonshotAI/kimi-code/commit/397248f6de1dedf5230e5783e41636390a9fdbe3) Thanks [@sailist](https://github.com/sailist)! - Fix long sessions stalling with empty replies instead of compacting when tool results include notes, errors, or timing headers.

## 2.6.0

### Minor Changes

- [#4752](https://github.com/MoonshotAI/kimi-code/pull/4752) [`5aa81c5`](https://github.com/MoonshotAI/kimi-code/commit/5aa81c5e22de5a446290e33ce02ddc259b0f5c36) Thanks [@sailist](https://github.com/sailist)! - Align `fs:suggest` with local fd completion, using bounded scans and at most 20 results with optional streamed previews, while including hidden and gitignored paths by default and placing regular files first at equal match quality.

- [#4618](https://github.com/MoonshotAI/kimi-code/pull/4618) [`e6ae8ed`](https://github.com/MoonshotAI/kimi-code/commit/e6ae8ed4bdd0a99a3f5d4c4dc1b19b0b2f9a4a9c) Thanks [@Grapedge](https://github.com/Grapedge)! - Fold consecutive tool calls and thinking into summary lines in fullscreen mode, and no longer show the Activated skill card for skills the model loads. Choose how much folds under Tool call density and Thinking folding in /settings, with a preview of each choice, or set `tool_call_density = "ungrouped"` and `thinking = "ungrouped"` under `[transcript]` in tui.toml to keep the previous layout.

### Patch Changes

- [#4751](https://github.com/MoonshotAI/kimi-code/pull/4751) [`b64a016`](https://github.com/MoonshotAI/kimi-code/commit/b64a016b16dbd8f775d87c9f6890b4c5c7b13ee5) Thanks [@Grapedge](https://github.com/Grapedge)! - Show how long the current turn has been running in the activity bar while the model writes, and how long the last turn took and when it finished once it completes.

- [#4663](https://github.com/MoonshotAI/kimi-code/pull/4663) [`1dd5578`](https://github.com/MoonshotAI/kimi-code/commit/1dd5578649e01dd8f5a2c0c7f924977f919c0b22) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Report context compaction as a `compacting` flag on the WebSocket `agent` frame.

- [#4839](https://github.com/MoonshotAI/kimi-code/pull/4839) [`afadca2`](https://github.com/MoonshotAI/kimi-code/commit/afadca241660e68a9cbdb3374ef047d6cdf36750) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Server API sessions now get their agent profile, model, and thinking level when created; prompts no longer accept `profile`, so pass `agent_config.profile` when creating the session instead.

- [#4836](https://github.com/MoonshotAI/kimi-code/pull/4836) [`5ad9aa1`](https://github.com/MoonshotAI/kimi-code/commit/5ad9aa18f140321ec257f29af0003526a5e82424) Thanks [@sailist](https://github.com/sailist)! - Prevent duplicate background task notifications after resume or undo, and preserve prompt lifecycle completion during turn finalization.

- [#4755](https://github.com/MoonshotAI/kimi-code/pull/4755) [`322d036`](https://github.com/MoonshotAI/kimi-code/commit/322d0363f4c5cf332034ff81759653bf341f165c) Thanks [@Grapedge](https://github.com/Grapedge)! - Outside SSH and mosh, copying now goes only to the system clipboard instead of also through the terminal (OSC 52); set `KIMI_CODE_CLIPBOARD_OSC52=1` to keep the old behavior.

- [#4773](https://github.com/MoonshotAI/kimi-code/pull/4773) [`881e61b`](https://github.com/MoonshotAI/kimi-code/commit/881e61b4076a40223c01668c458a0bfc458b2c27) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Report an error instead of silently ignoring a manual compaction requested while another compaction is running in the web UI.

- [#4663](https://github.com/MoonshotAI/kimi-code/pull/4663) [`1dd5578`](https://github.com/MoonshotAI/kimi-code/commit/1dd5578649e01dd8f5a2c0c7f924977f919c0b22) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Stream each subscribed agent's conversation over the server WebSocket as `turns`, `turns.removed`, `turns.failed`, `turn.*`, `item.*` and `notice` frames, and page older turns with `GET /sessions/{id}/agents/{agent_id}/turns`; `subscribe_v2` takes `agent_ids` instead of transcript grades, prompts with bundled skills and skill activations accept a client `prompt_id`, and the transcript frames and the `GET /sessions/{id}/transcript` endpoints (with `/ops`, `/plan` and `/user-messages`) are no longer available.

- [#4618](https://github.com/MoonshotAI/kimi-code/pull/4618) [`e6ae8ed`](https://github.com/MoonshotAI/kimi-code/commit/e6ae8ed4bdd0a99a3f5d4c4dc1b19b0b2f9a4a9c) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix Ctrl+O expanding too little of the latest turn after the model loads several skills.

- [#4708](https://github.com/MoonshotAI/kimi-code/pull/4708) [`d0cd33c`](https://github.com/MoonshotAI/kimi-code/commit/d0cd33c300acdc1540f75568d77babea7b9d55c8) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop forbidding multiple Edit calls to the same file and stop requiring a re-read of the file before each Edit.

- [#4777](https://github.com/MoonshotAI/kimi-code/pull/4777) [`b9c1897`](https://github.com/MoonshotAI/kimi-code/commit/b9c18978accb4da89adaed53d40483331cfaaa66) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Stop sending server stack traces in error responses, and report a missing provider, credential, or model as a setup error instead of an internal error.

- [#4665](https://github.com/MoonshotAI/kimi-code/pull/4665) [`8d1af37`](https://github.com/MoonshotAI/kimi-code/commit/8d1af37d5d9cdff06c17f726a83ba69ae4e02080) Thanks [@Grapedge](https://github.com/Grapedge)! - Keep the terminal UI responsive when a lot of tool output is expanded with ctrl+o.

- [#4766](https://github.com/MoonshotAI/kimi-code/pull/4766) [`adc46cc`](https://github.com/MoonshotAI/kimi-code/commit/adc46cc072688e4ad27c53f7a5dfba245fcb2bbd) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Reload skills when files in explicitly selected skill directories change.

- [#4663](https://github.com/MoonshotAI/kimi-code/pull/4663) [`1dd5578`](https://github.com/MoonshotAI/kimi-code/commit/1dd5578649e01dd8f5a2c0c7f924977f919c0b22) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Report a prompt that fails before its turn starts with status `failed` instead of `queued`.

- [#4826](https://github.com/MoonshotAI/kimi-code/pull/4826) [`13590cd`](https://github.com/MoonshotAI/kimi-code/commit/13590cdea594d3dfa86fd38f19f3ff4de22dea15) Thanks [@wbxl2000](https://github.com/wbxl2000)! - The server API's file-history queries no longer accept `turn_id`; pass `turn_number` instead.

- [#4822](https://github.com/MoonshotAI/kimi-code/pull/4822) [`4ac656c`](https://github.com/MoonshotAI/kimi-code/commit/4ac656c5028a91210d3eff135f0f2063b005332f) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix context compaction being cancelled when system reminders arrive during compaction, and keep those reminders in the compacted history.

- [#4800](https://github.com/MoonshotAI/kimi-code/pull/4800) [`4b4cf3a`](https://github.com/MoonshotAI/kimi-code/commit/4b4cf3a9dea9dfa4b30d738e2b91879ad7bc5d10) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Return correct HTTP errors for failed file downloads.

- [#4719](https://github.com/MoonshotAI/kimi-code/pull/4719) [`bae3211`](https://github.com/MoonshotAI/kimi-code/commit/bae32119ca37229a301f8099e7812b07f205dbfe) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix duplicate tool definitions and empty tool announcements after tool updates.

- [#4720](https://github.com/MoonshotAI/kimi-code/pull/4720) [`df90d90`](https://github.com/MoonshotAI/kimi-code/commit/df90d90ec0714db23dcc830acd2db6232f5c7426) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix outdated tool definitions for models without dynamic tool loading.

- [#4563](https://github.com/MoonshotAI/kimi-code/pull/4563) [`1eb3c53`](https://github.com/MoonshotAI/kimi-code/commit/1eb3c537eb2ae83b044e34356932edf492f83a3e) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix file previews for non-ASCII filenames.

- [#4825](https://github.com/MoonshotAI/kimi-code/pull/4825) [`41b7acc`](https://github.com/MoonshotAI/kimi-code/commit/41b7acceb3cd2e51314fd2909996fcb0213f8ff8) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix crashes when starting commands in long Windows paths and file searches in long Windows directories.

- [#4832](https://github.com/MoonshotAI/kimi-code/pull/4832) [`6dd56ba`](https://github.com/MoonshotAI/kimi-code/commit/6dd56ba396a8c2ca6de73ce64d5a7728edea2430) Thanks [@sailist](https://github.com/sailist)! - Preserve prompt cache when forking an agent after its available tools change.

- [#4867](https://github.com/MoonshotAI/kimi-code/pull/4867) [`8aacf88`](https://github.com/MoonshotAI/kimi-code/commit/8aacf888c6d2b536dc60214973e413a3646893e4) Thanks [@sailist](https://github.com/sailist)! - Preserve tool result notes when forking conversations so side chats keep the same model-visible history and prompt-cache prefix.

- [#4755](https://github.com/MoonshotAI/kimi-code/pull/4755) [`322d036`](https://github.com/MoonshotAI/kimi-code/commit/322d0363f4c5cf332034ff81759653bf341f165c) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix copying in fullscreen mode and `/copy` not working in tmux and on Linux.

- [#4755](https://github.com/MoonshotAI/kimi-code/pull/4755) [`322d036`](https://github.com/MoonshotAI/kimi-code/commit/322d0363f4c5cf332034ff81759653bf341f165c) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a Copy on select setting for fullscreen mode; turn it off in `/settings` to copy only when you press `Ctrl-C`.

- [#4755](https://github.com/MoonshotAI/kimi-code/pull/4755) [`322d036`](https://github.com/MoonshotAI/kimi-code/commit/322d0363f4c5cf332034ff81759653bf341f165c) Thanks [@Grapedge](https://github.com/Grapedge)! - In fullscreen mode, you can now copy selected text with `Ctrl-C` or `Cmd-C`.

- [#4771](https://github.com/MoonshotAI/kimi-code/pull/4771) [`c01a04a`](https://github.com/MoonshotAI/kimi-code/commit/c01a04a2557fa8bae5c467a9d7bf2c13a2b3881e) Thanks [@Grapedge](https://github.com/Grapedge)! - Default the TUI to fullscreen mode instead of regular mode when `KIMI_CODE_EXPERIMENTAL_FLAG=1` is set.

- [#4814](https://github.com/MoonshotAI/kimi-code/pull/4814) [`f2ce60f`](https://github.com/MoonshotAI/kimi-code/commit/f2ce60f3206e1e30895219bf080542f23d04ea59) Thanks [@Grapedge](https://github.com/Grapedge)! - Show NotifyUser updates in fullscreen mode with a primary-colored bullet instead of the Update badge.

- [#4827](https://github.com/MoonshotAI/kimi-code/pull/4827) [`5518d54`](https://github.com/MoonshotAI/kimi-code/commit/5518d54472315e92936cf6a1bd5d60991f9aceaf) Thanks [@7Sageer](https://github.com/7Sageer)! - Preserve Gemini thought signatures and native tool context across turns.

- [#4735](https://github.com/MoonshotAI/kimi-code/pull/4735) [`bc6fa89`](https://github.com/MoonshotAI/kimi-code/commit/bc6fa89a759a15fa0a92a10b9ffb2180b7545655) Thanks [@7Sageer](https://github.com/7Sageer)! - Import `google-genai` providers from a custom registry, including endpoints that already end in `/v1beta`.

- [#4618](https://github.com/MoonshotAI/kimi-code/pull/4618) [`e6ae8ed`](https://github.com/MoonshotAI/kimi-code/commit/e6ae8ed4bdd0a99a3f5d4c4dc1b19b0b2f9a4a9c) Thanks [@Grapedge](https://github.com/Grapedge)! - Stop showing the ctrl+o expand and collapse hint in the fullscreen footer while tool or thinking grouping is on.

- [#4663](https://github.com/MoonshotAI/kimi-code/pull/4663) [`1dd5578`](https://github.com/MoonshotAI/kimi-code/commit/1dd5578649e01dd8f5a2c0c7f924977f919c0b22) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Answer a prompt resubmitted with the same `prompt_id` and request with the result of the first submission instead of a conflict error.

- [#4618](https://github.com/MoonshotAI/kimi-code/pull/4618) [`e6ae8ed`](https://github.com/MoonshotAI/kimi-code/commit/e6ae8ed4bdd0a99a3f5d4c4dc1b19b0b2f9a4a9c) Thanks [@Grapedge](https://github.com/Grapedge)! - Show live thinking as a highlighted `Thinking` title with an elapsed timer instead of the `thinking…` spinner.

- [#4757](https://github.com/MoonshotAI/kimi-code/pull/4757) [`c4f81f8`](https://github.com/MoonshotAI/kimi-code/commit/c4f81f832ebcb038b264a64f16e5586fd7fee0f1) Thanks [@7Sageer](https://github.com/7Sageer)! - Apply `[[permission.rules]]` from config.toml when a session starts, including deny, ask, and allow rules in print mode.

- [#4848](https://github.com/MoonshotAI/kimi-code/pull/4848) [`9ae2757`](https://github.com/MoonshotAI/kimi-code/commit/9ae2757d0385ca255ce3ca4bfd2babe6d31b0539) Thanks [@sailist](https://github.com/sailist)! - Prevent multiple app instances from restoring the same session and running its pending task turns concurrently.

- [#4831](https://github.com/MoonshotAI/kimi-code/pull/4831) [`392505c`](https://github.com/MoonshotAI/kimi-code/commit/392505cf579dcb2cfa92de1ca0262bb2407ace30) Thanks [@sailist](https://github.com/sailist)! - Fix desktop retry status, partial response history, and background task scheduling.

- [#4690](https://github.com/MoonshotAI/kimi-code/pull/4690) [`27bd9ba`](https://github.com/MoonshotAI/kimi-code/commit/27bd9baba10e9f73d3db0e0fdd6f81046b4cbac9) Thanks [@liruifengv](https://github.com/liruifengv)! - Keep same-name workspace skills selectable in a dedicated TUI Skills group, with directory names or global and built-in labels distinguishing their sources.

- [#4550](https://github.com/MoonshotAI/kimi-code/pull/4550) [`53d1caf`](https://github.com/MoonshotAI/kimi-code/commit/53d1caf70b2a07ed2b4d7e49716cd707a85bc2e8) Thanks [@sailist](https://github.com/sailist)! - Persist user and project permission rules and apply them when sessions start.

- [#4644](https://github.com/MoonshotAI/kimi-code/pull/4644) [`8985b71`](https://github.com/MoonshotAI/kimi-code/commit/8985b71d7aa1afe5723af115f3459c0881186295) Thanks [@7Sageer](https://github.com/7Sageer)! - Preserve UTF-8 byte order marks when editing files.

- [#4800](https://github.com/MoonshotAI/kimi-code/pull/4800) [`4b4cf3a`](https://github.com/MoonshotAI/kimi-code/commit/4b4cf3a9dea9dfa4b30d738e2b91879ad7bc5d10) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Preserve Unicode filenames when downloading uploaded files.

- [#4842](https://github.com/MoonshotAI/kimi-code/pull/4842) [`421388b`](https://github.com/MoonshotAI/kimi-code/commit/421388b74958bf4d5060e7eb08175572d4db62ad) Thanks [@wbxl2000](https://github.com/wbxl2000)! - The server API's session profile endpoint now ignores the reserved metadata keys `cwd`, `goal`, `parent_session_id`, and `child_session_kind`, as session creation already does.

- [#4662](https://github.com/MoonshotAI/kimi-code/pull/4662) [`8fc5e22`](https://github.com/MoonshotAI/kimi-code/commit/8fc5e22f966187ca93ec1027153e7f6028d3661e) Thanks [@sailist](https://github.com/sailist)! - Replace protocol details in session upgrade prompts with a concise upgrade message; reader versions remain in error details and diagnostic logs.

- [#4699](https://github.com/MoonshotAI/kimi-code/pull/4699) [`2a6d1cf`](https://github.com/MoonshotAI/kimi-code/commit/2a6d1cf570d15174d6d5add04eaa8d9d6d45348b) Thanks [@7Sageer](https://github.com/7Sageer)! - Record session title generation outcomes, timing, and title length in anonymous telemetry.

- [#4698](https://github.com/MoonshotAI/kimi-code/pull/4698) [`2be062e`](https://github.com/MoonshotAI/kimi-code/commit/2be062e8ea887193db9106013c85c81eb62f2826) Thanks [@7Sageer](https://github.com/7Sageer)! - Use the bound working directory in /status and Markdown export metadata, and read session-list git details from each session's environment.

- [#4427](https://github.com/MoonshotAI/kimi-code/pull/4427) [`1c259c8`](https://github.com/MoonshotAI/kimi-code/commit/1c259c8d35ff648ce8aa3f77169d9887e2a16384) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Allow `primary` as an ordinary `[secondary_model]` model alias and remove the reserved `PRIMARY_SUBAGENT_MODEL_CHOICE` SDK export; Tower reviewers now use the pool default instead of the primary model and no longer accept the special `model: "primary"` escape hatch, so primary-model reviews require explicitly selecting a pool alias for the primary model or setting it as `default_model` for all spawns.

- [#4855](https://github.com/MoonshotAI/kimi-code/pull/4855) [`fb8ea02`](https://github.com/MoonshotAI/kimi-code/commit/fb8ea02aaa20cb92e783e8d67e588d0968687b80) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix the partial reply of a model request that failed mid-stream staying on screen next to the reply from its automatic retry.

- [#4767](https://github.com/MoonshotAI/kimi-code/pull/4767) [`97637e5`](https://github.com/MoonshotAI/kimi-code/commit/97637e54a079cace2ba710b38ffb4ed85b232351) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Avoid repeatedly uploading the same MCP tool image across model requests.

- [#4617](https://github.com/MoonshotAI/kimi-code/pull/4617) [`6974ac8`](https://github.com/MoonshotAI/kimi-code/commit/6974ac880d405d5565a2189925f3bef6daea6892) Thanks [@Grapedge](https://github.com/Grapedge)! - Keep the file list in expanded Grep and Glob results indented when it wraps.

- [#4663](https://github.com/MoonshotAI/kimi-code/pull/4663) [`1dd5578`](https://github.com/MoonshotAI/kimi-code/commit/1dd5578649e01dd8f5a2c0c7f924977f919c0b22) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Remove the `source` field from `POST /api/v1/search` responses.

- [#4778](https://github.com/MoonshotAI/kimi-code/pull/4778) [`c87878a`](https://github.com/MoonshotAI/kimi-code/commit/c87878a72ff341da26536e87ae6bc3cd5fcfc676) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Apply the agent settings and custom metadata passed when creating a session through the server API; a creation request that turns on Tower mode is now rejected, so turn it on through the session profile once the session exists.

- [#4799](https://github.com/MoonshotAI/kimi-code/pull/4799) [`11d9fda`](https://github.com/MoonshotAI/kimi-code/commit/11d9fda8e39598ea13aa05fa9f69c8723861f66a) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the skill catalog being omitted from the system prompt when the `Skill` tool is disabled.

- [#4713](https://github.com/MoonshotAI/kimi-code/pull/4713) [`cd48f5e`](https://github.com/MoonshotAI/kimi-code/commit/cd48f5e84b74ddcd91c40e25d59470d43a05b6a0) Thanks [@RealKai42](https://github.com/RealKai42)! - Direct models to invoke skills through the `Skill` tool instead of reading skill files directly.

- [#4854](https://github.com/MoonshotAI/kimi-code/pull/4854) [`265783c`](https://github.com/MoonshotAI/kimi-code/commit/265783ca457191fec45b71a8532df23730a841fd) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix stopped tool calls showing a generic interruption notice instead of the output they produced before being stopped.

- [#4730](https://github.com/MoonshotAI/kimi-code/pull/4730) [`ce38ebf`](https://github.com/MoonshotAI/kimi-code/commit/ce38ebf25d19276b12eca1e1e864b0afe8cdc7d7) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Streamed reasoning and message items no longer get an early `item.ended` when the next block of their step starts; they now end once, after the step is persisted, so reasoning durations no longer change after the fact.

- [#4778](https://github.com/MoonshotAI/kimi-code/pull/4778) [`c87878a`](https://github.com/MoonshotAI/kimi-code/commit/c87878a72ff341da26536e87ae6bc3cd5fcfc676) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Return a validation error instead of an internal server error when a server API request asks for a thinking level the model does not support.

- [#4862](https://github.com/MoonshotAI/kimi-code/pull/4862) [`7980593`](https://github.com/MoonshotAI/kimi-code/commit/7980593a6d7f2f75b01260e5198f1b737a48aa63) Thanks [@sailist](https://github.com/sailist)! - Fix duplicate tool declaration errors after reloading dynamic tools.

- [#4689](https://github.com/MoonshotAI/kimi-code/pull/4689) [`51b47db`](https://github.com/MoonshotAI/kimi-code/commit/51b47db877149a38f2f14978ff526c752569a0b0) Thanks [@liruifengv](https://github.com/liruifengv)! - Follow the current primary directory for default local workdirs after a primary swap; use an explicit environmentCwd to retain the previous pinned-directory behavior, and keep tools, project configuration, and session indexes in sync.

- [#4772](https://github.com/MoonshotAI/kimi-code/pull/4772) [`aa12538`](https://github.com/MoonshotAI/kimi-code/commit/aa125382cb4d3040671a9c13ca626dbdd46e9f27) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix running tool calls showing as failed after you stop a turn in the web UI.

- [#4427](https://github.com/MoonshotAI/kimi-code/pull/4427) [`1c259c8`](https://github.com/MoonshotAI/kimi-code/commit/1c259c8d35ff648ce8aa3f77169d9887e2a16384) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Add artifact missions with key-deliverable review and whole-tip human acceptance, limit the LLM-facing TowerStatus detail lists to the newest 20 entries, and show mission kinds in status and mission views.

- [#4834](https://github.com/MoonshotAI/kimi-code/pull/4834) [`bd62933`](https://github.com/MoonshotAI/kimi-code/commit/bd629337a05e0840b985fe2aee3a143f85d0f3c0) Thanks [@sailist](https://github.com/sailist)! - Truncate oversized Skill tool content and preserve the full content in a file.

- [#4870](https://github.com/MoonshotAI/kimi-code/pull/4870) [`bd75a36`](https://github.com/MoonshotAI/kimi-code/commit/bd75a36f436c343e4cb3023b6a6f1b83ccbf62eb) Thanks [@Grapedge](https://github.com/Grapedge)! - Add the `KIMI_CODE_TUI_ANIMATION_FPS` environment variable to change the frame rate of the shimmer on in-progress titles. Set it to a whole number from 1 to 60.

- [#4663](https://github.com/MoonshotAI/kimi-code/pull/4663) [`1dd5578`](https://github.com/MoonshotAI/kimi-code/commit/1dd5578649e01dd8f5a2c0c7f924977f919c0b22) Thanks [@wbxl2000](https://github.com/wbxl2000)! - `POST /sessions/{id}:undo` now takes the `turn_id` and optional `agent_id` of the turn to undo and returns `removed_turn_ids`, instead of a `count` and a page of messages.

- [#4846](https://github.com/MoonshotAI/kimi-code/pull/4846) [`ac09c02`](https://github.com/MoonshotAI/kimi-code/commit/ac09c028b1bddb7c635f5f039f8e75875f85420e) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix two simultaneous undo requests for the same turn also removing the turns before it.

- [#4770](https://github.com/MoonshotAI/kimi-code/pull/4770) [`823c159`](https://github.com/MoonshotAI/kimi-code/commit/823c159a3825a2abaa163c1945893935c3fbab42) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Reload skills when files change in extra skill directories.

- [#4871](https://github.com/MoonshotAI/kimi-code/pull/4871) [`54087b8`](https://github.com/MoonshotAI/kimi-code/commit/54087b8a73a5076b39d91ffcb824b6206d6403f5) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Improved interactions and fixed known bugs.

- [#4747](https://github.com/MoonshotAI/kimi-code/pull/4747) [`79ff88b`](https://github.com/MoonshotAI/kimi-code/commit/79ff88bb2b518fc9a15a5645c7bd961447530285) Thanks [@hunshcn](https://github.com/hunshcn)! - Fix slow workspace operations when many projects are registered.

- [#4823](https://github.com/MoonshotAI/kimi-code/pull/4823) [`7a0205c`](https://github.com/MoonshotAI/kimi-code/commit/7a0205c25a017b90635b285d24db513e9fb5ff99) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix server websocket connections being closed with a heartbeat timeout after a server stall or a system clock jump.

## 2.5.3

### Patch Changes

- [#4762](https://github.com/MoonshotAI/kimi-code/pull/4762) [`e1912c8`](https://github.com/MoonshotAI/kimi-code/commit/e1912c801391c91d917be56a66c1e2e2e12ad2f0) Thanks [@sailist](https://github.com/sailist)! - Make steering interrupt active model requests and continue in the same turn, and add POST /api/v1/sessions/{session_id}/steer for one-request message steering.

- [#4808](https://github.com/MoonshotAI/kimi-code/pull/4808) [`e3c3a12`](https://github.com/MoonshotAI/kimi-code/commit/e3c3a1205ea2fdf1de2067a3b00dd6dececea29c) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Improved interactions and fixed known bugs.

- [#4804](https://github.com/MoonshotAI/kimi-code/pull/4804) [`c50a55b`](https://github.com/MoonshotAI/kimi-code/commit/c50a55bf44ddb6855ec49013e7810e0072376a15) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix stdio MCP servers configured with script commands such as npx failing to start on Windows.

## 2.5.2

### Patch Changes

- [#4728](https://github.com/MoonshotAI/kimi-code/pull/4728) [`7b906ea`](https://github.com/MoonshotAI/kimi-code/commit/7b906ea345f40ed44aae3e759f5204d420e58482) Thanks [@sailist](https://github.com/sailist)! - Fix duplicate tool declaration errors in select_tools when MCP tool definitions change.

- [#4731](https://github.com/MoonshotAI/kimi-code/pull/4731) [`ef10107`](https://github.com/MoonshotAI/kimi-code/commit/ef10107dd65ec6112f5b6cc836632fb068c02526) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix steered messages being incorrectly queued while a session is running.

- [#4731](https://github.com/MoonshotAI/kimi-code/pull/4731) [`ef10107`](https://github.com/MoonshotAI/kimi-code/commit/ef10107dd65ec6112f5b6cc836632fb068c02526) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix project creation when accessing the Web UI over HTTP.

## 2.5.1

### Patch Changes

- [#4687](https://github.com/MoonshotAI/kimi-code/pull/4687) [`2af56d2`](https://github.com/MoonshotAI/kimi-code/commit/2af56d29aec857778705c33d80f23e0eddd63ec5) Thanks [@sailist](https://github.com/sailist)! - Fix repeated HTTP 400 errors in sessions caused by empty system messages for dynamic tool schemas.

- [#4705](https://github.com/MoonshotAI/kimi-code/pull/4705) [`2391a77`](https://github.com/MoonshotAI/kimi-code/commit/2391a77f678d42f179f9f2345d7666d476426cd9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix session titles not being generated automatically after the first turn of a new session.

- [#4705](https://github.com/MoonshotAI/kimi-code/pull/4705) [`2391a77`](https://github.com/MoonshotAI/kimi-code/commit/2391a77f678d42f179f9f2345d7666d476426cd9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix local images not displaying when their paths contain spaces.

- [#4694](https://github.com/MoonshotAI/kimi-code/pull/4694) [`6dad2c8`](https://github.com/MoonshotAI/kimi-code/commit/6dad2c8de42c46f0dc1dc0895dbceba69ae43864) Thanks [@sailist](https://github.com/sailist)! - Fix missing image and video previews in live and reloaded tool results.

- [#4705](https://github.com/MoonshotAI/kimi-code/pull/4705) [`2391a77`](https://github.com/MoonshotAI/kimi-code/commit/2391a77f678d42f179f9f2345d7666d476426cd9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix the session info panel automatically floating over and covering chat messages in narrow layouts.

- [#4678](https://github.com/MoonshotAI/kimi-code/pull/4678) [`b4e4a84`](https://github.com/MoonshotAI/kimi-code/commit/b4e4a84fc7e425d9836187f9f7deb169f47c438c) Thanks [@liruifengv](https://github.com/liruifengv)! - Hide sessions belonging to deleted workspaces from session lists.

- [#4705](https://github.com/MoonshotAI/kimi-code/pull/4705) [`2391a77`](https://github.com/MoonshotAI/kimi-code/commit/2391a77f678d42f179f9f2345d7666d476426cd9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Hide stale empty implicit workspaces from the workspace list.

- [#4705](https://github.com/MoonshotAI/kimi-code/pull/4705) [`2391a77`](https://github.com/MoonshotAI/kimi-code/commit/2391a77f678d42f179f9f2345d7666d476426cd9) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix tool call summaries repeatedly expanding and collapsing while a response is in progress.

## 2.5.0

### Minor Changes

- [#4621](https://github.com/MoonshotAI/kimi-code/pull/4621) [`1b13934`](https://github.com/MoonshotAI/kimi-code/commit/1b13934ff83112ff7bb85f9afcfd1ab90fb0464a) Thanks [@Grapedge](https://github.com/Grapedge)! - Allow /model and /effort while the agent is working; a turn that has already started calling the model keeps its settings, the switch applies from the next turn, and choosing Compact and continue runs after the current turn ends.

- [#4544](https://github.com/MoonshotAI/kimi-code/pull/4544) [`e24e1e1`](https://github.com/MoonshotAI/kimi-code/commit/e24e1e1919d729edaa8fe0d60b820cd8f4fdd2b5) Thanks [@sailist](https://github.com/sailist)! - Add support for forking running sessions and forking from a selected historical turn.

- [#4520](https://github.com/MoonshotAI/kimi-code/pull/4520) [`3ed0e68`](https://github.com/MoonshotAI/kimi-code/commit/3ed0e68f3bbfb3d9ef5bfad0e7b0de2c497e3d00) Thanks [@liruifengv](https://github.com/liruifengv)! - Merge skills from every configured directory in multi-directory projects, with the primary directory taking precedence on name conflicts.

- [#4062](https://github.com/MoonshotAI/kimi-code/pull/4062) [`5f3ab5f`](https://github.com/MoonshotAI/kimi-code/commit/5f3ab5fac81e050fc2fa10787dd560655f377d16) Thanks [@7Sageer](https://github.com/7Sageer)! - Add creation-time SSH, Docker, and custom-command environments; use `--environment <id>` and optionally `--environment-cwd <path>` when creating a session.

### Patch Changes

- [#4606](https://github.com/MoonshotAI/kimi-code/pull/4606) [`011b1d4`](https://github.com/MoonshotAI/kimi-code/commit/011b1d4163e2846e66bc2d88868a66ae9aab39ee) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Send each agent's run status, settings, context usage, goal and todo list over the server WebSocket as `agent`, `usage`, `goal` and `todo` frames; transcripts and the REST transcript endpoints no longer include `meta` or `todos`.

- [#4540](https://github.com/MoonshotAI/kimi-code/pull/4540) [`4b58a0c`](https://github.com/MoonshotAI/kimi-code/commit/4b58a0cda232a638a2ae9290990511ae7a95b2fe) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix sessions sometimes still appearing in session lists right after being archived.

- [#4543](https://github.com/MoonshotAI/kimi-code/pull/4543) [`2d674cf`](https://github.com/MoonshotAI/kimi-code/commit/2d674cfa38d047e57a396124533ef0567c1ad434) Thanks [@7Sageer](https://github.com/7Sageer)! - Speed up remote file reads, edits, writes, search, and completion.

- [#4525](https://github.com/MoonshotAI/kimi-code/pull/4525) [`8019337`](https://github.com/MoonshotAI/kimi-code/commit/80193374ebb47973a97d21d0b4ce4c27128eee82) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve plugin marketplace interactions.

- [#3733](https://github.com/MoonshotAI/kimi-code/pull/3733) [`990580d`](https://github.com/MoonshotAI/kimi-code/commit/990580dfe828e49f820e5d78e10fbdec4038c372) Thanks [@gfunc](https://github.com/gfunc)! - Fix 400 "Invalid max_tokens" errors for models imported from a custom registry (api.json) by recording each model's advertised output token limit.

- [#4627](https://github.com/MoonshotAI/kimi-code/pull/4627) [`a5724dd`](https://github.com/MoonshotAI/kimi-code/commit/a5724dd32ec5d5f228f21c66597d55fb02c81fa7) Thanks [@Grapedge](https://github.com/Grapedge)! - Show steered messages faded until the agent reads them, including across turns, instead of at full intensity immediately.

- [#4541](https://github.com/MoonshotAI/kimi-code/pull/4541) [`3a0b86e`](https://github.com/MoonshotAI/kimi-code/commit/3a0b86ea06e7983d0c6313b969be7e5c91a5288e) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix ACP initialization failing when clients send the first request during startup.

- [#4543](https://github.com/MoonshotAI/kimi-code/pull/4543) [`2d674cf`](https://github.com/MoonshotAI/kimi-code/commit/2d674cfa38d047e57a396124533ef0567c1ad434) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix searches failing on dot-only filenames, completion exceeding its timeout, and false directory warnings.

- [#4600](https://github.com/MoonshotAI/kimi-code/pull/4600) [`1401bdd`](https://github.com/MoonshotAI/kimi-code/commit/1401bddd05f6e8f09e1748d973891a3fcec31465) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix local file tools in existing desktop sessions after upgrading.

- [#4516](https://github.com/MoonshotAI/kimi-code/pull/4516) [`be89803`](https://github.com/MoonshotAI/kimi-code/commit/be89803bc6db08ff8335c1dc12ade79e3bbed56e) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop building the global full-text search index by default, so `POST /api/v1/search` reports the index as unavailable and past sessions are no longer scanned in the background; set `[database] global_search = true` or `KIMI_CODE_GLOBAL_SEARCH=1` to turn it back on.

- [#4477](https://github.com/MoonshotAI/kimi-code/pull/4477) [`02d2e8f`](https://github.com/MoonshotAI/kimi-code/commit/02d2e8f3fc79b2ebf160d5aa132dac304608d34a) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show backend model error messages verbatim, stop inferring quota from message wording, and require decoded model errors to carry explicit retryability for retry policies.

- [#4643](https://github.com/MoonshotAI/kimi-code/pull/4643) [`42cb675`](https://github.com/MoonshotAI/kimi-code/commit/42cb675304e7c08f14acae59efef90e960f5cc73) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix cancelling one MCP sign-in attempt interrupting another.

- [#4470](https://github.com/MoonshotAI/kimi-code/pull/4470) [`8535bd7`](https://github.com/MoonshotAI/kimi-code/commit/8535bd79b8d7a42f1c30221a4dc0fa1933e2e340) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Remove the server's WebSocket `subscribe` / `unsubscribe` frames with their cursor replay and `resync_required`, `GET /sessions/{id}/snapshot`, and the session `last_seq` field; subscribe to sessions with `subscribe_v2` and send it again after reconnecting. `event.session.work_changed` now reaches every connection for every live session.

- [#4532](https://github.com/MoonshotAI/kimi-code/pull/4532) [`7cd571a`](https://github.com/MoonshotAI/kimi-code/commit/7cd571afbe39e641ffc11565918d55d8d69e76f4) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix model refresh reporting custom registry providers as updated when nothing changed.

- [#4609](https://github.com/MoonshotAI/kimi-code/pull/4609) [`fc3b521`](https://github.com/MoonshotAI/kimi-code/commit/fc3b521b8b68468268bb4cfe7f45008ce08b2b99) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop requiring Edit and prohibiting Bash `sed` for incremental file edits.

- [#4535](https://github.com/MoonshotAI/kimi-code/pull/4535) [`ebc2a9f`](https://github.com/MoonshotAI/kimi-code/commit/ebc2a9f9607414b1ddfc66a75d8725ea5fe47049) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Remove the REST task endpoints (`GET /sessions/{id}/tasks`, `GET /sessions/{id}/tasks/{task_id}`, and the `:cancel` / `:detach` actions); use the WebSocket task frames and the `task.stop` / `task.background` requests instead.

- [#4418](https://github.com/MoonshotAI/kimi-code/pull/4418) [`e3efbb9`](https://github.com/MoonshotAI/kimi-code/commit/e3efbb9d3b2241412edfe9b704fc33b09a4c2054) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove `[secondary_model] force`, which is now ignored with a warning: a lone `default_model` still pins every subagent to that model.

- [#4606](https://github.com/MoonshotAI/kimi-code/pull/4606) [`011b1d4`](https://github.com/MoonshotAI/kimi-code/commit/011b1d4163e2846e66bc2d88868a66ae9aab39ee) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Remove `GET /sessions/{id}/status` and the `status` field of the `:undo` response; read the main agent's state from the WebSocket `agent` and `usage` frames instead.

- [#4418](https://github.com/MoonshotAI/kimi-code/pull/4418) [`e3efbb9`](https://github.com/MoonshotAI/kimi-code/commit/e3efbb9d3b2241412edfe9b704fc33b09a4c2054) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop offering Agent and AgentSwarm subagents an implicit `primary` choice that ran them on your current model and thinking level, and hide the model choice entirely when `[secondary_model]` names only one model; list two or more aliases in `[secondary_model.models]` to choose again, noting a listed main model uses `default_effort` and does not follow `/model` switches.

- [#4526](https://github.com/MoonshotAI/kimi-code/pull/4526) [`8a5a430`](https://github.com/MoonshotAI/kimi-code/commit/8a5a4307cbc49da3355ed54240ae4dd6982481c3) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Refresh available tools during the current turn after MCP authentication or other tool changes.

- [#4465](https://github.com/MoonshotAI/kimi-code/pull/4465) [`89e07b8`](https://github.com/MoonshotAI/kimi-code/commit/89e07b81df8500b135e40b74b4f5a59748448e33) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show background task notifications while their resulting turn is running.

- [#4659](https://github.com/MoonshotAI/kimi-code/pull/4659) [`b5f14f7`](https://github.com/MoonshotAI/kimi-code/commit/b5f14f7e3faeb5db5dd03624a0d4af5659185def) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix the first side chat answer sometimes showing the main conversation's answer or disappearing.

- [#4658](https://github.com/MoonshotAI/kimi-code/pull/4658) [`e9de788`](https://github.com/MoonshotAI/kimi-code/commit/e9de788a174939e3e9eb55aa9504bfafbb7ca39b) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix side chat history dropping or reordering earlier turns after the server reloads a session from disk.

- [#4507](https://github.com/MoonshotAI/kimi-code/pull/4507) [`5fc3de8`](https://github.com/MoonshotAI/kimi-code/commit/5fc3de897e20828e15c75defd3cb92a6c2ff8c18) Thanks [@JochenYang](https://github.com/JochenYang)! - Keep long-running subagent cards responsive as the streamed output grows.

- [#4554](https://github.com/MoonshotAI/kimi-code/pull/4554) [`aeeaba8`](https://github.com/MoonshotAI/kimi-code/commit/aeeaba847f086959384af7e9dc9334b04cd307eb) Thanks [@YD-233](https://github.com/YD-233)! - Show the invalid workspace directory path instead of silently exiting during TUI startup.

- [#4535](https://github.com/MoonshotAI/kimi-code/pull/4535) [`ebc2a9f`](https://github.com/MoonshotAI/kimi-code/commit/ebc2a9f9607414b1ddfc66a75d8725ea5fe47049) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Stream a task's output over the server's WebSocket with `task.watch` / `task.unwatch`, and stop a task or move it to the background with `task.stop` / `task.background`.

- [#4535](https://github.com/MoonshotAI/kimi-code/pull/4535) [`ebc2a9f`](https://github.com/MoonshotAI/kimi-code/commit/ebc2a9f9607414b1ddfc66a75d8725ea5fe47049) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Send each agent's running tasks over the server WebSocket as a `task.list` frame followed by a `task` frame on every change; transcripts and the REST transcript endpoints no longer include tasks.

- [#4606](https://github.com/MoonshotAI/kimi-code/pull/4606) [`011b1d4`](https://github.com/MoonshotAI/kimi-code/commit/011b1d4163e2846e66bc2d88868a66ae9aab39ee) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix the todo list not reverting after undo.

- [#4524](https://github.com/MoonshotAI/kimi-code/pull/4524) [`47a518e`](https://github.com/MoonshotAI/kimi-code/commit/47a518ed4e1912c0682596f882b1b6c5431b7ccb) Thanks [@RealKai42](https://github.com/RealKai42)! - Remind the agent to update its todo list after 10 steps without an update instead of 5, and tell it that no update is needed while the list still matches its progress.

- [#4515](https://github.com/MoonshotAI/kimi-code/pull/4515) [`df7efe9`](https://github.com/MoonshotAI/kimi-code/commit/df7efe99a351eb211a334e0fb4f51519c498a2b9) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix @ file mentions to include files from additional workspace directories.

- [#4535](https://github.com/MoonshotAI/kimi-code/pull/4535) [`ebc2a9f`](https://github.com/MoonshotAI/kimi-code/commit/ebc2a9f9607414b1ddfc66a75d8725ea5fe47049) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Improved interactions and fixed known bugs.

- [#4649](https://github.com/MoonshotAI/kimi-code/pull/4649) [`75f35b0`](https://github.com/MoonshotAI/kimi-code/commit/75f35b02532a2331e5e6734b50f3285a162f122e) Thanks [@7Sageer](https://github.com/7Sageer)! - Show the remote working directory in the welcome panel and the remote repository's git status in the footer when using a remote environment, update the web and desktop pull request badge right after switching branches, never run a git or gh executable located inside the opened folder when reading git status, and stop leaving a "Ready." line in the transcript after startup.

- [#4517](https://github.com/MoonshotAI/kimi-code/pull/4517) [`7d72ae3`](https://github.com/MoonshotAI/kimi-code/commit/7d72ae396586ad82f48ca4335956235d3c38f0d8) Thanks [@sailist](https://github.com/sailist)! - Set [workspace] require_trust = false to skip workspace trust prompts.

## 2.4.1

### Patch Changes

- [#4553](https://github.com/MoonshotAI/kimi-code/pull/4553) [`9140ea0`](https://github.com/MoonshotAI/kimi-code/commit/9140ea0d980fc27c5c5ff983b2efe82191eb2b4a) Thanks [@RealKai42](https://github.com/RealKai42)! - A single file read by the agent now returns at most 100,000 characters or about 25,000 tokens, whichever comes first, instead of up to 500,000 characters; set `max_chars` under `[read]` in config.toml to raise both limits again.

- [#4521](https://github.com/MoonshotAI/kimi-code/pull/4521) [`dbb65af`](https://github.com/MoonshotAI/kimi-code/commit/dbb65affd82525096c439e01d34e99d5dcf85318) Thanks [@7Sageer](https://github.com/7Sageer)! - Shorten built-in tool and subagent prompts.

- [#4521](https://github.com/MoonshotAI/kimi-code/pull/4521) [`dbb65af`](https://github.com/MoonshotAI/kimi-code/commit/dbb65affd82525096c439e01d34e99d5dcf85318) Thanks [@7Sageer](https://github.com/7Sageer)! - Shorten repeated goal and plan mode reminders.

- [#4555](https://github.com/MoonshotAI/kimi-code/pull/4555) [`480a9b0`](https://github.com/MoonshotAI/kimi-code/commit/480a9b0499b86d1421ce2c751cd8aaa798e2190a) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Improved interactions and fixed known bugs.

## 2.4.0

### Minor Changes

- [#4322](https://github.com/MoonshotAI/kimi-code/pull/4322) [`44cdf8f`](https://github.com/MoonshotAI/kimi-code/commit/44cdf8f4039e2ff20d3fe8a4e7868bd90fd786e1) Thanks [@Grapedge](https://github.com/Grapedge)! - Allow expanding thinking during streaming with Ctrl-O

- [#4342](https://github.com/MoonshotAI/kimi-code/pull/4342) [`4a24ae1`](https://github.com/MoonshotAI/kimi-code/commit/4a24ae12389f1bc5db33c1aed39a092bfeb2fc13) Thanks [@RealKai42](https://github.com/RealKai42)! - Add `/import-sessions` and `kimi import-sessions` to import Claude Code and Codex sessions from the last 15 or 30 days. Run either one and choose a time range.

- [#4284](https://github.com/MoonshotAI/kimi-code/pull/4284) [`366fafb`](https://github.com/MoonshotAI/kimi-code/commit/366fafbf921bb121d3906aa6b685f1045be4e54d) Thanks [@7Sageer](https://github.com/7Sageer)! - Sessions in web and desktop now unload from memory after 30 minutes idle and resume transparently on next access.

- [#4247](https://github.com/MoonshotAI/kimi-code/pull/4247) [`0325b75`](https://github.com/MoonshotAI/kimi-code/commit/0325b755db46f865f2dc0bca0d6c3d95ad817fcb) Thanks [@RealKai42](https://github.com/RealKai42)! - Plan mode now starts only when you turn it on, and every plan waits for your review: the agent can no longer enter Plan mode by itself, Never Ask no longer approves plans automatically, and `kimi -p` skips `default_plan_mode` and cannot approve the plan of a session that is already in Plan mode.

- [#4316](https://github.com/MoonshotAI/kimi-code/pull/4316) [`874d9ab`](https://github.com/MoonshotAI/kimi-code/commit/874d9abb32f7d8e23fd95da5fbfbd446266653ec) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Add `/provider refresh [providerId]` to re-fetch provider model lists at runtime; unknown `/provider` subcommands now show a usage hint instead of opening the manager.

- [#4347](https://github.com/MoonshotAI/kimi-code/pull/4347) [`b3c6e0a`](https://github.com/MoonshotAI/kimi-code/commit/b3c6e0a75a3b1716a360a75eed7194be9b97c176) Thanks [@Grapedge](https://github.com/Grapedge)! - Report main-session and subagent status to compatible terminals with OSC 7501, including pending interactions and retained results.

- [#4312](https://github.com/MoonshotAI/kimi-code/pull/4312) [`01ef64e`](https://github.com/MoonshotAI/kimi-code/commit/01ef64ea926c3f939da5ecc7361e504f6f519060) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Raise Tower's default agent concurrency limit from 16 to 256, support the existing `max_running_tasks` limit and per-spawn model selection, and reduce lock contention during inbox, review, and status processing.

### Patch Changes

- [#4428](https://github.com/MoonshotAI/kimi-code/pull/4428) [`461c6e9`](https://github.com/MoonshotAI/kimi-code/commit/461c6e92d53cd4ff473fbe63fd1d238df819ef3f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix cancelled questions showing as answered in session history.

- [#4410](https://github.com/MoonshotAI/kimi-code/pull/4410) [`a9dc3a9`](https://github.com/MoonshotAI/kimi-code/commit/a9dc3a9af466a769a6dc93776c61ed89a0e653df) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix compaction missing the prompt cache when dynamically loaded MCP tools are enabled.

- [#4364](https://github.com/MoonshotAI/kimi-code/pull/4364) [`7ccac2b`](https://github.com/MoonshotAI/kimi-code/commit/7ccac2b45b8a3481c76f771bb99c043b562de2c5) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix missing dynamically loaded MCP tools in the first conversation turn.

- [#4431](https://github.com/MoonshotAI/kimi-code/pull/4431) [`98c1cfb`](https://github.com/MoonshotAI/kimi-code/commit/98c1cfbfbd397d2ebf7b4cf154296ed324e6e7cf) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Fix MCP authorization completion being delayed by idle browser connections.

- [#4460](https://github.com/MoonshotAI/kimi-code/pull/4460) [`78b72fe`](https://github.com/MoonshotAI/kimi-code/commit/78b72fe456ac730a1970ded9bb0d28f8b584ab95) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix Swarm mode being ignored when submitting a prompt.

- [#4434](https://github.com/MoonshotAI/kimi-code/pull/4434) [`f47400a`](https://github.com/MoonshotAI/kimi-code/commit/f47400a4187c8296d3cc879172d97c8f1e8cfe24) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix copying and saving data and blob images on non-loopback Web connections.

- [#4435](https://github.com/MoonshotAI/kimi-code/pull/4435) [`70a661c`](https://github.com/MoonshotAI/kimi-code/commit/70a661c873bfc30f0f0de954e0d13ad0a0ed3855) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix Shiki code highlighting on non-loopback Web connections.

- [#4310](https://github.com/MoonshotAI/kimi-code/pull/4310) [`8df234a`](https://github.com/MoonshotAI/kimi-code/commit/8df234a618f5ba1f5261cc1696b0cf4340989f8e) Thanks [@Grapedge](https://github.com/Grapedge)! - Keep fullscreen approval options visible while long requests scroll.

- [#4310](https://github.com/MoonshotAI/kimi-code/pull/4310) [`8df234a`](https://github.com/MoonshotAI/kimi-code/commit/8df234a618f5ba1f5261cc1696b0cf4340989f8e) Thanks [@Grapedge](https://github.com/Grapedge)! - Stop clicks used to refocus the fullscreen terminal from activating controls, opening links, or moving the editor caret.

- [#4310](https://github.com/MoonshotAI/kimi-code/pull/4310) [`8df234a`](https://github.com/MoonshotAI/kimi-code/commit/8df234a618f5ba1f5261cc1696b0cf4340989f8e) Thanks [@Grapedge](https://github.com/Grapedge)! - Add mouse selection to fullscreen approval, Settings, permission, and workspace trust dialogs, and fade the editor and waiting panels when they lose focus.

- [#4331](https://github.com/MoonshotAI/kimi-code/pull/4331) [`759958a`](https://github.com/MoonshotAI/kimi-code/commit/759958afdfeb0f8c7d09cb03cbc2cf85b6255e9e) Thanks [@RealKai42](https://github.com/RealKai42)! - Update cross-tool imports for custom homes, instruction duplicate checks, project skills, and MCP settings; stop importing standalone `.claude/AGENTS.md`, project `.codex/AGENTS.md`, `.codex/CLAUDE.md`, and loose skill files, which can still be copied manually.

- [#4428](https://github.com/MoonshotAI/kimi-code/pull/4428) [`461c6e9`](https://github.com/MoonshotAI/kimi-code/commit/461c6e92d53cd4ff473fbe63fd1d238df819ef3f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Replace the server's WebSocket `event.approval.*` and `event.question.*` events with a single flat `interaction` frame, and replace `POST /sessions/{id}/approvals/{id}`, `POST /sessions/{id}/questions/{id}` and `POST /sessions/{id}/questions/{id}:dismiss` with `POST /sessions/{id}/interactions/{id}`; the old events and endpoints, along with `GET /sessions/{id}/approvals` and `GET /sessions/{id}/questions`, are removed.

- [#4413](https://github.com/MoonshotAI/kimi-code/pull/4413) [`8dabf4a`](https://github.com/MoonshotAI/kimi-code/commit/8dabf4a10eaec7302344ba3060b7b3c69a5a76dc) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop resending full-size images on every turn after the provider rejects them as too large or unsupported; later turns and compaction keep the reduced images until you switch models or the conversation history is rewritten.

- [#4283](https://github.com/MoonshotAI/kimi-code/pull/4283) [`4be3f0b`](https://github.com/MoonshotAI/kimi-code/commit/4be3f0b741e13677f441c84eee40795ccc1df1db) Thanks [@sailist](https://github.com/sailist)! - Reconnect workspace MCP servers automatically with backoff when the initial connection fails or the connection drops, so their tools come back on their own; tune the interval with `[mcp] reconnect_initial_delay_ms` and `reconnect_max_delay_ms`.

- [#4310](https://github.com/MoonshotAI/kimi-code/pull/4310) [`8df234a`](https://github.com/MoonshotAI/kimi-code/commit/8df234a618f5ba1f5261cc1696b0cf4340989f8e) Thanks [@Grapedge](https://github.com/Grapedge)! - Show NotifyUser updates in cards with an Update badge, streaming titles, and expandable messages.

- [#4310](https://github.com/MoonshotAI/kimi-code/pull/4310) [`8df234a`](https://github.com/MoonshotAI/kimi-code/commit/8df234a618f5ba1f5261cc1696b0cf4340989f8e) Thanks [@Grapedge](https://github.com/Grapedge)! - Show each option's description in the plan approval panel.

- [#4313](https://github.com/MoonshotAI/kimi-code/pull/4313) [`256ce61`](https://github.com/MoonshotAI/kimi-code/commit/256ce61f0c1c6512d84b21e18814df60bc1f530a) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Speed up session resume for long conversations.

- [#4422](https://github.com/MoonshotAI/kimi-code/pull/4422) [`2e539f2`](https://github.com/MoonshotAI/kimi-code/commit/2e539f2f68c872d79a747655cb1962d5f0b596bd) Thanks [@sailist](https://github.com/sailist)! - Fix workspace resource leaks by releasing resources when no live sessions remain.

- [#4346](https://github.com/MoonshotAI/kimi-code/pull/4346) [`f70c365`](https://github.com/MoonshotAI/kimi-code/commit/f70c3652945a99e87c06d3ccf60275665eb410ab) Thanks [@Grapedge](https://github.com/Grapedge)! - Show a Compacting spinner with working tips in the activity pane instead of the in-progress transcript card.

- [#4430](https://github.com/MoonshotAI/kimi-code/pull/4430) [`93137ca`](https://github.com/MoonshotAI/kimi-code/commit/93137cad204eed4a6a66196e85cafbaf722a1d65) Thanks [@RealKai42](https://github.com/RealKai42)! - Pass the text a subagent wrote before it was stopped, timed out, or failed back to the parent agent, marked as incomplete.

- [#4310](https://github.com/MoonshotAI/kimi-code/pull/4310) [`8df234a`](https://github.com/MoonshotAI/kimi-code/commit/8df234a618f5ba1f5261cc1696b0cf4340989f8e) Thanks [@Grapedge](https://github.com/Grapedge)! - Move todo lists into expandable transcript cards and remove the old input-area panel and `Ctrl-T` shortcut.

- [#4365](https://github.com/MoonshotAI/kimi-code/pull/4365) [`eb1205c`](https://github.com/MoonshotAI/kimi-code/commit/eb1205c4023a5ed719bf62f2257c67cbe56a0aba) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix corrupted characters appearing in truncated tool results that contain emoji or other non-BMP characters.

- [#4347](https://github.com/MoonshotAI/kimi-code/pull/4347) [`b3c6e0a`](https://github.com/MoonshotAI/kimi-code/commit/b3c6e0a75a3b1716a360a75eed7194be9b97c176) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix CJK autocomplete and Markdown rendering, keyboard handling, and fullscreen image rendering.

- [#4310](https://github.com/MoonshotAI/kimi-code/pull/4310) [`8df234a`](https://github.com/MoonshotAI/kimi-code/commit/8df234a618f5ba1f5261cc1696b0cf4340989f8e) Thanks [@Grapedge](https://github.com/Grapedge)! - Add keyboard and mouse navigation to the experimental Updates panel, with clearer focus styling and a reading position that stays put; enable it with `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER=1`.

- [#4495](https://github.com/MoonshotAI/kimi-code/pull/4495) [`e851723`](https://github.com/MoonshotAI/kimi-code/commit/e8517233ef98fb5bd61db991fbfdfaeb789db8c0) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Improved interactions and fixed known bugs.

- [#4280](https://github.com/MoonshotAI/kimi-code/pull/4280) [`67325c1`](https://github.com/MoonshotAI/kimi-code/commit/67325c1b25e46b2fc66043bceab059221b719fa9) Thanks [@sailist](https://github.com/sailist)! - Fix the conversation view freezing at an old point after restarting the app when a turn had been interrupted; interrupted turns are now marked instead of shown as completed.

## 2.3.3

### Patch Changes

- [#4414](https://github.com/MoonshotAI/kimi-code/pull/4414) [`f36c127`](https://github.com/MoonshotAI/kimi-code/commit/f36c127ae10feb9cfd4cd2a44ddd9ddf585f9775) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop showing a failed swarm for `AgentSwarm` calls rejected before any subagent starts, such as while swarm mode is off; after such a rejection, the agent points you to `/swarm` if you asked for a swarm.

- [#4424](https://github.com/MoonshotAI/kimi-code/pull/4424) [`f895f30`](https://github.com/MoonshotAI/kimi-code/commit/f895f305cf05d371c73b93a7d5f1f55d05762013) Thanks [@liruifengv](https://github.com/liruifengv)! - Update model switch confirmation prompts.

- [#4423](https://github.com/MoonshotAI/kimi-code/pull/4423) [`07a34fe`](https://github.com/MoonshotAI/kimi-code/commit/07a34fe92664c77fb5f3e17757f0e7e00e9a03d4) Thanks [@RealKai42](https://github.com/RealKai42)! - Show a high-usage warning when you turn on swarm mode with `/swarm`.

- [#4432](https://github.com/MoonshotAI/kimi-code/pull/4432) [`be427e0`](https://github.com/MoonshotAI/kimi-code/commit/be427e0b2ab338b33f925b52e80e73696c397db4) Thanks [@RealKai42](https://github.com/RealKai42)! - Merge the two repeated permission-mode notice lines in the swarm and goal start confirmation prompts into one sentence each.

- [#4443](https://github.com/MoonshotAI/kimi-code/pull/4443) [`60c888f`](https://github.com/MoonshotAI/kimi-code/commit/60c888f300ab02cbd2cc08a3f6769ca23712cb12) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Improved interactions and fixed known bugs.

## 2.3.2

### Patch Changes

- [#4386](https://github.com/MoonshotAI/kimi-code/pull/4386) [`fd2e2c7`](https://github.com/MoonshotAI/kimi-code/commit/fd2e2c7e2a3672dda91365d66b2ba74a1630521e) Thanks [@RealKai42](https://github.com/RealKai42)! - Handle tasks directly by default instead of proactively launching subagents; request delegation explicitly in your message, AGENTS.md, a skill, or an enabled multi-agent mode.

- [#4384](https://github.com/MoonshotAI/kimi-code/pull/4384) [`c9a4836`](https://github.com/MoonshotAI/kimi-code/commit/c9a48369843fdee1b494b9d49b1f4b3aeee73497) Thanks [@RealKai42](https://github.com/RealKai42)! - Agent swarms now start only when you turn on swarm mode: the agent can no longer launch `AgentSwarm` by itself, so swarms are no longer available in `kimi -p` or ACP clients such as Zed.

## 2.3.1

### Patch Changes

- [#4348](https://github.com/MoonshotAI/kimi-code/pull/4348) [`c569bab`](https://github.com/MoonshotAI/kimi-code/commit/c569bab55d4d510b09f01205d760001d16117aff) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix workspace trust failures when Git Bash is unavailable on Windows.

- [#4348](https://github.com/MoonshotAI/kimi-code/pull/4348) [`c569bab`](https://github.com/MoonshotAI/kimi-code/commit/c569bab55d4d510b09f01205d760001d16117aff) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix sessions occasionally remaining occupied after an application crash on macOS and Linux.

- [#4356](https://github.com/MoonshotAI/kimi-code/pull/4356) [`0e3980e`](https://github.com/MoonshotAI/kimi-code/commit/0e3980e75e9af9d28955a5e93cff82d616b11353) Thanks [@7Sageer](https://github.com/7Sageer)! - Show the holding client's name in session-in-use errors.

- [#4348](https://github.com/MoonshotAI/kimi-code/pull/4348) [`c569bab`](https://github.com/MoonshotAI/kimi-code/commit/c569bab55d4d510b09f01205d760001d16117aff) Thanks [@liruifengv](https://github.com/liruifengv)! - Offer to take over a session that is still in use after a retry, so sessions left locked by an exited process can be used again, and add a `KIMI_CODE_SESSION_LOCK=0` switch that turns off the session lock.

- [#4348](https://github.com/MoonshotAI/kimi-code/pull/4348) [`c569bab`](https://github.com/MoonshotAI/kimi-code/commit/c569bab55d4d510b09f01205d760001d16117aff) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Improved interactions and fixed known bugs.

## 2.3.0

### Minor Changes

- [#4294](https://github.com/MoonshotAI/kimi-code/pull/4294) [`3f80896`](https://github.com/MoonshotAI/kimi-code/commit/3f80896a79c5b17867898bd829b6d7a78f569f47) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a confirmation dialog when switching models in a session with conversation history: start a new session, compact and continue, continue directly, or cancel. Shown only when enabled by cloud configuration.

- [#4188](https://github.com/MoonshotAI/kimi-code/pull/4188) [`3f0857e`](https://github.com/MoonshotAI/kimi-code/commit/3f0857eb7d612c4890c45dfa6acc8381f1e761c2) Thanks [@oocz](https://github.com/oocz)! - List plugin skills under their qualified `<pluginId>:<skillName>` name so same-named skills from different plugins all stay visible and invocable; invoking a plugin skill by its bare name no longer works, use the qualified name instead.

- [#4214](https://github.com/MoonshotAI/kimi-code/pull/4214) [`ef727e5`](https://github.com/MoonshotAI/kimi-code/commit/ef727e517923cb312cb48d42825c49dfacd528e7) Thanks [@sailist](https://github.com/sailist)! - Support streaming large requests and responses through remote control, raising the transfer limit from 10 MiB to 100 MiB, with concurrent transfers bounded to protect memory.

- [#4288](https://github.com/MoonshotAI/kimi-code/pull/4288) [`df0ff3c`](https://github.com/MoonshotAI/kimi-code/commit/df0ff3c5492e8f896927c4af9b4ae00b2b488607) Thanks [@github-actions](https://github.com/apps/github-actions)! - When the same session is open in multiple clients, sending from a second one now shows an occupancy prompt with retry/cancel, or reloads updates made elsewhere first and resends your message.

- [#4200](https://github.com/MoonshotAI/kimi-code/pull/4200) [`5bab748`](https://github.com/MoonshotAI/kimi-code/commit/5bab748dddaae4b2ac15822d72b83446e5fd7bf4) Thanks [@7Sageer](https://github.com/7Sageer)! - Automatically generate a session title after the first turn and show it as the terminal window title.

### Patch Changes

- [#4250](https://github.com/MoonshotAI/kimi-code/pull/4250) [`6e7cc90`](https://github.com/MoonshotAI/kimi-code/commit/6e7cc909da9084a424f822dd5a9aae5b98070b73) Thanks [@sailist](https://github.com/sailist)! - Setting `[permission] dangerous_command_guard = false` now turns off every built-in confirmation guard — dangerous commands, sensitive-file access, and git control-path access — instead of only the dangerous-command guard.

- [#4281](https://github.com/MoonshotAI/kimi-code/pull/4281) [`5710c54`](https://github.com/MoonshotAI/kimi-code/commit/5710c5496a213742ca0687f69dd8eeb5bde52dbf) Thanks [@sailist](https://github.com/sailist)! - Fix session events stopping after a session is archived and restored.

- [#4201](https://github.com/MoonshotAI/kimi-code/pull/4201) [`83a39b4`](https://github.com/MoonshotAI/kimi-code/commit/83a39b49ed62627c7a604b39e26d8e9d17ade296) Thanks [@Grapedge](https://github.com/Grapedge)! - Stop blocking the terminal while the footer reads git status.

- [#4230](https://github.com/MoonshotAI/kimi-code/pull/4230) [`b260326`](https://github.com/MoonshotAI/kimi-code/commit/b2603264ec4687cee766cf5d5e6d4976e432961c) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Report a clear error when thinking effort is set to off for Gemini 4 models.

- [#4208](https://github.com/MoonshotAI/kimi-code/pull/4208) [`20b5991`](https://github.com/MoonshotAI/kimi-code/commit/20b59915bb11fc56ec389aa96720f1b7daac0862) Thanks [@SeleneXX](https://github.com/SeleneXX)! - Fix Gemini 4 requests always failing with a 400 error.

- [#4242](https://github.com/MoonshotAI/kimi-code/pull/4242) [`c1459a6`](https://github.com/MoonshotAI/kimi-code/commit/c1459a61845056832b85a0a220ee11a2bc5132f8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Run hooks such as `PreToolUse` and `Stop` in the session's project directory, as documented, instead of the directory the server was started from.

- [#4210](https://github.com/MoonshotAI/kimi-code/pull/4210) [`f28c51c`](https://github.com/MoonshotAI/kimi-code/commit/f28c51c01f025bba9f0d0f58f6309e7517a8cd02) Thanks [@sailist](https://github.com/sailist)! - Add the [mcp] default_deferred config key: when the experimental tool-select flag is on, set default_deferred = true in config.toml to load every MCP server's tools on demand by default; a server can opt out with deferred: false.

- [#4171](https://github.com/MoonshotAI/kimi-code/pull/4171) [`0327e8e`](https://github.com/MoonshotAI/kimi-code/commit/0327e8e9a875949fd40141ef79f902d756dfd3db) Thanks [@7Sageer](https://github.com/7Sageer)! - Support custom-registry model upgrade metadata in model configuration.

- [#4188](https://github.com/MoonshotAI/kimi-code/pull/4188) [`3f0857e`](https://github.com/MoonshotAI/kimi-code/commit/3f0857eb7d612c4890c45dfa6acc8381f1e761c2) Thanks [@oocz](https://github.com/oocz)! - Allow uppercase letters, dot-separated segments, and @ suffixes in plugin names when installing plugins.

- [#4294](https://github.com/MoonshotAI/kimi-code/pull/4294) [`3f80896`](https://github.com/MoonshotAI/kimi-code/commit/3f80896a79c5b17867898bd829b6d7a78f569f47) Thanks [@liruifengv](https://github.com/liruifengv)! - Queue /compact while the agent is busy: the command now joins the message queue and runs in order instead of failing with an error; it is skipped if the context was auto-compacted while it waited.

- [#4190](https://github.com/MoonshotAI/kimi-code/pull/4190) [`e4c99a3`](https://github.com/MoonshotAI/kimi-code/commit/e4c99a3bad19b00bd1939b1cf254f427b50061f0) Thanks [@starquakee](https://github.com/starquakee)! - Clarify unavailable tools, announce when no tools can be loaded, and discourage repeated failed tool selections.

- [#4272](https://github.com/MoonshotAI/kimi-code/pull/4272) [`ce0834a`](https://github.com/MoonshotAI/kimi-code/commit/ce0834a8f301b89cc4523499a3e074c36851de8f) Thanks [@Grapedge](https://github.com/Grapedge)! - Move the session rating opt-out from tui.toml to config.toml.

- [#4066](https://github.com/MoonshotAI/kimi-code/pull/4066) [`85077a4`](https://github.com/MoonshotAI/kimi-code/commit/85077a419001285e49ede3574924f001935aed62) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep subagent tool descriptions aligned with currently available tools.

- [#3799](https://github.com/MoonshotAI/kimi-code/pull/3799) [`7e58f2d`](https://github.com/MoonshotAI/kimi-code/commit/7e58f2d2410d2b541ffd57f4501c0436bba4ccbd) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix the latest reply disappearing from the transcript after a background task completion notification arrives; the fold boundary is now anchored to the notification turn itself instead of the asynchronously mounted task card.

- [#4239](https://github.com/MoonshotAI/kimi-code/pull/4239) [`da5918c`](https://github.com/MoonshotAI/kimi-code/commit/da5918c0c861a1d670f4523a9f9dd968647fe4cb) Thanks [@RealKai42](https://github.com/RealKai42)! - Remind the agent to update its todo list after 5 steps without an update instead of 10, only while the list still has unfinished items, and ask it to bring the list up to date before its final reply.

- [#4248](https://github.com/MoonshotAI/kimi-code/pull/4248) [`8fcd332`](https://github.com/MoonshotAI/kimi-code/commit/8fcd3326e7488e5e0d4c595115ef74a10c340d5b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show a single overflowing preview line in full instead of swapping it for a same-height expand hint.

- [#4304](https://github.com/MoonshotAI/kimi-code/pull/4304) [`d36071e`](https://github.com/MoonshotAI/kimi-code/commit/d36071ede6ae3cbdc08cbb8a0f7daf7bc6d06f2d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Improved interactions and fixed known bugs.

## 2.2.0

### Minor Changes

- [#4159](https://github.com/MoonshotAI/kimi-code/pull/4159) [`0a3a2fb`](https://github.com/MoonshotAI/kimi-code/commit/0a3a2fbafab473df9e9f6609f825af78d2c1ce6d) Thanks [@RealKai42](https://github.com/RealKai42)! - Add an opt-in NotifyUser progress update feature (off by default): new sessions can show the agent's mid-turn progress with an optional one-line title, enabled in the TUI `/experiments` or the web/Desktop settings' Lab section; set `[experimental] notify_user = true` or `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER=1` to turn it on.

- [#4145](https://github.com/MoonshotAI/kimi-code/pull/4145) [`242ac23`](https://github.com/MoonshotAI/kimi-code/commit/242ac230006447f8601e1678c49182bfbae89fe9) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add `kimi app [path]` to open a new desktop chat in the current or specified directory.

- [#4061](https://github.com/MoonshotAI/kimi-code/pull/4061) [`20a2cea`](https://github.com/MoonshotAI/kimi-code/commit/20a2cea72f5d2c4be3a3845e4ff24ce302a6630e) Thanks [@chengluyu](https://github.com/chengluyu)! - Cap the agent's in-turn wait for background tasks at 90 seconds (longer timeouts are no longer accepted), discourage repeated waits, and let a new message end the wait immediately.

- [#3998](https://github.com/MoonshotAI/kimi-code/pull/3998) [`09af3b4`](https://github.com/MoonshotAI/kimi-code/commit/09af3b483faac51a767aee50adb1bc1a8de4cc53) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower mode: a message sent while the agent is running aborts the in-progress turn and runs as its own turn.

- [#4031](https://github.com/MoonshotAI/kimi-code/pull/4031) [`33e368a`](https://github.com/MoonshotAI/kimi-code/commit/33e368a1eff8d958856af8e2fb64f4db122b2247) Thanks [@Grapedge](https://github.com/Grapedge)! - Add sticky user message summaries in fullscreen mode; click a summary to jump to the original message.

- [#4074](https://github.com/MoonshotAI/kimi-code/pull/4074) [`c9f01f0`](https://github.com/MoonshotAI/kimi-code/commit/c9f01f07388abc2cdca40c9c5267f58c65086710) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower mode: deterministic orchestration with TowerRebase and LLM-free status, goal/tower mutual exclusion, and workspace protection.

- [#4059](https://github.com/MoonshotAI/kimi-code/pull/4059) [`1f6f0b1`](https://github.com/MoonshotAI/kimi-code/commit/1f6f0b1fa2117cc9374c1be62c534b4a4d60e412) Thanks [@7Sageer](https://github.com/7Sageer)! - Add the KIMI_CODE_TRUST_WORKSPACE environment variable to mark the workspace as trusted.

- [#4165](https://github.com/MoonshotAI/kimi-code/pull/4165) [`afd95f6`](https://github.com/MoonshotAI/kimi-code/commit/afd95f64a5444b649a4cc33504513bf88e4c54ba) Thanks [@Grapedge](https://github.com/Grapedge)! - Replace user skill cards with highlighted prompts and support Ctrl-S for skill prompts.

### Patch Changes

- [#4183](https://github.com/MoonshotAI/kimi-code/pull/4183) [`c15638b`](https://github.com/MoonshotAI/kimi-code/commit/c15638b0a1234e5aa97659fbc625d7dc4d60d93f) Thanks [@RealKai42](https://github.com/RealKai42)! - Cancel in-flight video uploads when a media read is interrupted.

- [#4081](https://github.com/MoonshotAI/kimi-code/pull/4081) [`06ebfc8`](https://github.com/MoonshotAI/kimi-code/commit/06ebfc821e304bd4ca3f828ae739954166463d65) Thanks [@sailist](https://github.com/sailist)! - Fix shifted turns and lost replies when a UserPromptSubmit hook injects text; hook JSON output without a "message" field is no longer added to the conversation.

- [#4154](https://github.com/MoonshotAI/kimi-code/pull/4154) [`419aced`](https://github.com/MoonshotAI/kimi-code/commit/419aced0e97fa04b75f8f71b089e1667f6de6d0a) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix media file reading on the first turn after resuming a session.

- [#4083](https://github.com/MoonshotAI/kimi-code/pull/4083) [`f409caa`](https://github.com/MoonshotAI/kimi-code/commit/f409caa21e71ce7beb158d29ffca1fed76216a64) Thanks [@sailist](https://github.com/sailist)! - Cron tasks from the source session no longer fire inside a forked session.

- [#4152](https://github.com/MoonshotAI/kimi-code/pull/4152) [`f0bc988`](https://github.com/MoonshotAI/kimi-code/commit/f0bc988bbc7db08d650f37ae0eaa69bcc6e90696) Thanks [@7Sageer](https://github.com/7Sageer)! - Forked subagents now inherit the parent's available agent types, including custom agents.

- [#4057](https://github.com/MoonshotAI/kimi-code/pull/4057) [`a940f2f`](https://github.com/MoonshotAI/kimi-code/commit/a940f2ff049ed57abce68c59526de7a6628a4112) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix the permission mode switch in the goal-start approval prompt not taking effect on the v2 engine.

- [#4081](https://github.com/MoonshotAI/kimi-code/pull/4081) [`06ebfc8`](https://github.com/MoonshotAI/kimi-code/commit/06ebfc821e304bd4ca3f828ae739954166463d65) Thanks [@sailist](https://github.com/sailist)! - Fix messages rendering out of place in sessions with a UserPromptSubmit hook.

- [#4153](https://github.com/MoonshotAI/kimi-code/pull/4153) [`7091138`](https://github.com/MoonshotAI/kimi-code/commit/7091138f5e66289d04b9b7a5cd77f94af9308be3) Thanks [@RealKai42](https://github.com/RealKai42)! - Let the agent write one- or two-sentence progress notes between tool calls instead of bare status lines; in the experimental Updates panel (`KIMI_CODE_EXPERIMENTAL_NOTIFY_USER=1`), stop asking the agent to repost its mid-turn text as an update and remind it to post updates less often.

- [#4054](https://github.com/MoonshotAI/kimi-code/pull/4054) [`4fbe065`](https://github.com/MoonshotAI/kimi-code/commit/4fbe065442179435c43d3c3dc8d11bb408b3fd30) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop prompting the agent to send NotifyUser updates when a session is opened in a host that does not display them.

- [#4091](https://github.com/MoonshotAI/kimi-code/pull/4091) [`21406fb`](https://github.com/MoonshotAI/kimi-code/commit/21406fb4c805cc8c715e6d1f16ad3fb5f25f4fe3) Thanks [@sailist](https://github.com/sailist)! - Omit max_tokens for models without an explicit output limit, fixing repeated 400 errors on strict serving stacks (e.g. bare vLLM) when the model's max output size is unknown.

- [#4184](https://github.com/MoonshotAI/kimi-code/pull/4184) [`cbd7540`](https://github.com/MoonshotAI/kimi-code/commit/cbd754049a114ee36d1b27675c82819e4963c692) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the never-implemented `executor = "kaos"` option from MCP stdio server configuration; configs using it now fail validation at load time.

- [#2919](https://github.com/MoonshotAI/kimi-code/pull/2919) [`0f052fe`](https://github.com/MoonshotAI/kimi-code/commit/0f052fee1399f34086bb6343a56867d7df9b70b5) Thanks [@duyphan154](https://github.com/duyphan154)! - Sanitize foreground Bash tool output so captured terminal escape sequences no longer change the host terminal state.

- [#4164](https://github.com/MoonshotAI/kimi-code/pull/4164) [`3395f5b`](https://github.com/MoonshotAI/kimi-code/commit/3395f5bea6c77feb6a835d1ca3f4935970f96c6b) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Show a "Shutting down" status hint while shutdown hooks run during exit, and let a Ctrl+C during that window force an immediate exit instead of waiting for the hook timeout.

- [#4033](https://github.com/MoonshotAI/kimi-code/pull/4033) [`eec9bbd`](https://github.com/MoonshotAI/kimi-code/commit/eec9bbd94958248034f5dbf109a639970308f05e) Thanks [@Grapedge](https://github.com/Grapedge)! - Feedback surveys now appear less often.

- [#4160](https://github.com/MoonshotAI/kimi-code/pull/4160) [`72fc1d0`](https://github.com/MoonshotAI/kimi-code/commit/72fc1d0a3375b2a87dff602a1d91726a99f360e0) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show "Working…" in the status spinner while thinking.

- [#4056](https://github.com/MoonshotAI/kimi-code/pull/4056) [`395d537`](https://github.com/MoonshotAI/kimi-code/commit/395d537237d737de0239159b60d1cc160bdf04e6) Thanks [@7Sageer](https://github.com/7Sageer)! - Replace inline MCP commands in the workspace trust prompt with activation summaries and configuration paths for manual inspection.

- [#4076](https://github.com/MoonshotAI/kimi-code/pull/4076) [`e3bf50c`](https://github.com/MoonshotAI/kimi-code/commit/e3bf50c0831d91ceb3656acf1b7a3f480eaada56) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove interruption reminders from the conversation when their interrupted turns are undone.

- [#4031](https://github.com/MoonshotAI/kimi-code/pull/4031) [`33e368a`](https://github.com/MoonshotAI/kimi-code/commit/33e368a1eff8d958856af8e2fb64f4db122b2247) Thanks [@Grapedge](https://github.com/Grapedge)! - Replace the user message bullet ✨ with ❯.

- [#4221](https://github.com/MoonshotAI/kimi-code/pull/4221) [`2e6821d`](https://github.com/MoonshotAI/kimi-code/commit/2e6821dcbd8034f128b2326a73d4704201b7c108) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Improved interactions and fixed known bugs.

## 2.1.1

### Patch Changes

- [#4013](https://github.com/MoonshotAI/kimi-code/pull/4013) [`929403b`](https://github.com/MoonshotAI/kimi-code/commit/929403b6db219eae6099dd23eae2f0efa2bb2823) Thanks [@7Sageer](https://github.com/7Sageer)! - Roll back some of the overly defensive changes in 2.1.0

- [#4015](https://github.com/MoonshotAI/kimi-code/pull/4015) [`c7dd841`](https://github.com/MoonshotAI/kimi-code/commit/c7dd84124a00d2dc1a68fbbc3e54b1095ee9ac23) Thanks [@sailist](https://github.com/sailist)! - Revert filesystem watchers for config and workspace files to on by default. Set `[watch] enabled` to `false` or `KIMI_CODE_WATCH=0` to keep them off.

## 2.1.0

### Minor Changes

- [#3990](https://github.com/MoonshotAI/kimi-code/pull/3990) [`32000d0`](https://github.com/MoonshotAI/kimi-code/commit/32000d08afcd019016fa60db0d68eaf21f3e35a6) Thanks [@Grapedge](https://github.com/Grapedge)! - In fullscreen, click a folded block to open or close it.

- [#4004](https://github.com/MoonshotAI/kimi-code/pull/4004) [`e17ff67`](https://github.com/MoonshotAI/kimi-code/commit/e17ff679281e340fd328bc2ebaba1237e79a9ad3) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a TUI mode setting to /settings with an experimental fullscreen layout; switching modes takes effect after restarting Kimi Code. You can also set `tui_mode` in `~/.kimi-code/tui.toml` directly: `"regular"` renders into the terminal scrollback, while `"fullscreen"` makes parts of the UI mouse-interactive for a smoother experience.

### Patch Changes

- [#3964](https://github.com/MoonshotAI/kimi-code/pull/3964) [`6451f1e`](https://github.com/MoonshotAI/kimi-code/commit/6451f1e056e90037bbf832f3578955cf8e55db64) Thanks [@7Sageer](https://github.com/7Sageer)! - Block file tools from accessing files outside the working directory through symlinks.

- [#3975](https://github.com/MoonshotAI/kimi-code/pull/3975) [`bb96d80`](https://github.com/MoonshotAI/kimi-code/commit/bb96d80748921618182369a40a6610f38fa16acb) Thanks [@RealKai42](https://github.com/RealKai42)! - Reduce the CLI's startup time and memory usage.

- [#3957](https://github.com/MoonshotAI/kimi-code/pull/3957) [`6a214b8`](https://github.com/MoonshotAI/kimi-code/commit/6a214b85e53e58a9ef6480f27bcb7b0103c0e34e) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix a "Maximum call stack size exceeded" error when opening large sessions.

- [#3974](https://github.com/MoonshotAI/kimi-code/pull/3974) [`994287a`](https://github.com/MoonshotAI/kimi-code/commit/994287acb3a7428b580c09cabd5aba1b5a818aaa) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix forked sessions getting their titles overwritten by auto-generated titles.

- [#3964](https://github.com/MoonshotAI/kimi-code/pull/3964) [`6451f1e`](https://github.com/MoonshotAI/kimi-code/commit/6451f1e056e90037bbf832f3578955cf8e55db64) Thanks [@7Sageer](https://github.com/7Sageer)! - Apply project-local configuration only after the workspace is trusted.

- [#3964](https://github.com/MoonshotAI/kimi-code/pull/3964) [`6451f1e`](https://github.com/MoonshotAI/kimi-code/commit/6451f1e056e90037bbf832f3578955cf8e55db64) Thanks [@7Sageer](https://github.com/7Sageer)! - Block repository git configuration from executing commands during background git operations.

- [#3969](https://github.com/MoonshotAI/kimi-code/pull/3969) [`b3212fd`](https://github.com/MoonshotAI/kimi-code/commit/b3212fd9abc1f4670fb47df16f0137957aed6f2d) Thanks [@sailist](https://github.com/sailist)! - Skip cloud telemetry on the global login until its collector is live, and keep shutdown from aborting TUI exit.

- [#3979](https://github.com/MoonshotAI/kimi-code/pull/3979) [`e796bb5`](https://github.com/MoonshotAI/kimi-code/commit/e796bb5d482ecb7976c25dad0563b74cc9ec2c68) Thanks [@sailist](https://github.com/sailist)! - Fix MCP OAuth not requesting the offline_access scope, which caused hourly browser re-authorization with providers like Vercel.

- [#3969](https://github.com/MoonshotAI/kimi-code/pull/3969) [`b3212fd`](https://github.com/MoonshotAI/kimi-code/commit/b3212fd9abc1f4670fb47df16f0137957aed6f2d) Thanks [@sailist](https://github.com/sailist)! - Fix Remote Control failing to start after `kimi login --region global`.

- [#3964](https://github.com/MoonshotAI/kimi-code/pull/3964) [`6451f1e`](https://github.com/MoonshotAI/kimi-code/commit/6451f1e056e90037bbf832f3578955cf8e55db64) Thanks [@7Sageer](https://github.com/7Sageer)! - Reject additional directories that resolve to the home directory or filesystem root.

- [#3995](https://github.com/MoonshotAI/kimi-code/pull/3995) [`a54e6f6`](https://github.com/MoonshotAI/kimi-code/commit/a54e6f6a9b36bc1346e41da576d96ff54aa557b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Turn off repeat reminders and forced stops with `KIMI_CODE_REPEAT_BREAKER=0`.

- [#3970](https://github.com/MoonshotAI/kimi-code/pull/3970) [`895e9d9`](https://github.com/MoonshotAI/kimi-code/commit/895e9d9b868cf9899e444784130fa1946c6cef6c) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix missing Swarm members after reopening an interrupted conversation.

- [#3989](https://github.com/MoonshotAI/kimi-code/pull/3989) [`a268ad7`](https://github.com/MoonshotAI/kimi-code/commit/a268ad775d9451d008d3c73de053655f6ab0772a) Thanks [@Grapedge](https://github.com/Grapedge)! - Show a Thinking… spinner and keep the status row height steady during streaming.

- [#3989](https://github.com/MoonshotAI/kimi-code/pull/3989) [`a268ad7`](https://github.com/MoonshotAI/kimi-code/commit/a268ad775d9451d008d3c73de053655f6ab0772a) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a clickable "Jump to bottom" indicator to the fullscreen TUI.

- [#3976](https://github.com/MoonshotAI/kimi-code/pull/3976) [`f7012aa`](https://github.com/MoonshotAI/kimi-code/commit/f7012aa23b38d90d1a643166e2e78f706a606a34) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower mode: smaller missions, stricter completion and review checks, and review history in rework briefings.

- [#3847](https://github.com/MoonshotAI/kimi-code/pull/3847) [`65ae3e3`](https://github.com/MoonshotAI/kimi-code/commit/65ae3e368c7cfa096242cacc12eeeb661e682977) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower mode: mission titles must be ASCII, and task cards show the mission id.

- [#3931](https://github.com/MoonshotAI/kimi-code/pull/3931) [`f17a22e`](https://github.com/MoonshotAI/kimi-code/commit/f17a22ebf4e21b8196bfaaa9a2490707676bf519) Thanks [@sailist](https://github.com/sailist)! - Turn off filesystem watchers for config and workspace files by default. Set `[watch] enabled` to `true` or `KIMI_CODE_WATCH=1` to turn them back on.

- [#4005](https://github.com/MoonshotAI/kimi-code/pull/4005) [`ba41d07`](https://github.com/MoonshotAI/kimi-code/commit/ba41d07810cae37a9e529cad6b0f8e8abc8d7aaf) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Improved interactions and fixed known bugs.

## 2.0.2

### Patch Changes

- [#3922](https://github.com/MoonshotAI/kimi-code/pull/3922) [`9df7a9c`](https://github.com/MoonshotAI/kimi-code/commit/9df7a9ccfb0d7d0713b51ae1ac165d0634fc40d2) Thanks [@sailist](https://github.com/sailist)! - Fix new messages occasionally landing at an old position in the conversation after resuming a session.

- [#3911](https://github.com/MoonshotAI/kimi-code/pull/3911) [`88a7d93`](https://github.com/MoonshotAI/kimi-code/commit/88a7d932f1cda95c78bf5488d34ff974a160fb08) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix compaction failing after switching to a model with a smaller context window.

- [#3929](https://github.com/MoonshotAI/kimi-code/pull/3929) [`6ffdf0d`](https://github.com/MoonshotAI/kimi-code/commit/6ffdf0d579fa1a9f30c2d00c437c6c8de0c03997) Thanks [@7Hanrui](https://github.com/7Hanrui)! - The agent no longer assumes the current working directory is the project root.

- [#3933](https://github.com/MoonshotAI/kimi-code/pull/3933) [`9721259`](https://github.com/MoonshotAI/kimi-code/commit/97212596f7d694b9683046ec7aad4d1247d29468) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix a message sent while the agent was running sometimes appearing twice in the chat.

- [#3934](https://github.com/MoonshotAI/kimi-code/pull/3934) [`2e605b1`](https://github.com/MoonshotAI/kimi-code/commit/2e605b10be906fb627c1f3aeaaa066b14ddbdbba) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Improved interactions and fixed known bugs.

## 2.0.1

### Patch Changes

- [#3878](https://github.com/MoonshotAI/kimi-code/pull/3878) [`f233f9d`](https://github.com/MoonshotAI/kimi-code/commit/f233f9de04d71c42d27df870b18e1bc1a6605f16) Thanks [@7Sageer](https://github.com/7Sageer)! - Stop listing unavailable media tools in subagent menus and clarify Read errors for images and videos.

- [#3762](https://github.com/MoonshotAI/kimi-code/pull/3762) [`c5ad17f`](https://github.com/MoonshotAI/kimi-code/commit/c5ad17f06aa12702d2b30dff63acba9ed08f688d) Thanks [@7Sageer](https://github.com/7Sageer)! - Providers can read their API key from a named environment variable (`api_key_env` in `config.toml` or the provider API).

- [#3896](https://github.com/MoonshotAI/kimi-code/pull/3896) [`73ebe9a`](https://github.com/MoonshotAI/kimi-code/commit/73ebe9ab2fbf9bf0ffc8fe5a5375060ce8e984b5) Thanks [@sailist](https://github.com/sailist)! - Keep follow-up messages sent during a turn from appearing twice after a session reload.

- [#3889](https://github.com/MoonshotAI/kimi-code/pull/3889) [`5108cad`](https://github.com/MoonshotAI/kimi-code/commit/5108cad9b65845ae992520dcf732cbbccc6a34b9) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Compact the session index on startup when many entries point to deleted sessions.

- [#3889](https://github.com/MoonshotAI/kimi-code/pull/3889) [`5108cad`](https://github.com/MoonshotAI/kimi-code/commit/5108cad9b65845ae992520dcf732cbbccc6a34b9) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Start the CLI faster by removing a duplicate skills directory scan.

- [#3889](https://github.com/MoonshotAI/kimi-code/pull/3889) [`5108cad`](https://github.com/MoonshotAI/kimi-code/commit/5108cad9b65845ae992520dcf732cbbccc6a34b9) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Open the session list and resume sessions faster on workspaces with many sessions.

- [#3889](https://github.com/MoonshotAI/kimi-code/pull/3889) [`5108cad`](https://github.com/MoonshotAI/kimi-code/commit/5108cad9b65845ae992520dcf732cbbccc6a34b9) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Resume long sessions faster.

- [#3889](https://github.com/MoonshotAI/kimi-code/pull/3889) [`5108cad`](https://github.com/MoonshotAI/kimi-code/commit/5108cad9b65845ae992520dcf732cbbccc6a34b9) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Index sessions for search in capped, incremental background passes, tunable via the [database] searchSyncSessionCap and searchSyncDebounceMs settings.

- [#3864](https://github.com/MoonshotAI/kimi-code/pull/3864) [`25dd4ce`](https://github.com/MoonshotAI/kimi-code/commit/25dd4ce97345c7ebfd9c036898e5eef955c45ea8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Rename the kimi install-app subcommand to kimi install-desktop; the old name keeps working as a hidden alias.

- [#3910](https://github.com/MoonshotAI/kimi-code/pull/3910) [`7dc253c`](https://github.com/MoonshotAI/kimi-code/commit/7dc253c5cefac7c277e5fc7071acf3e855fd503e) Thanks [@sailist](https://github.com/sailist)! - Restore thinking display for OpenAI-compatible providers that send a reasoning string next to an unrecognized reasoning_details array.

- [#3875](https://github.com/MoonshotAI/kimi-code/pull/3875) [`c1047a6`](https://github.com/MoonshotAI/kimi-code/commit/c1047a6bbe0e37d097e5da54d92dd3fb1b7a28da) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix `kimi -p` exiting early and cancelling the active turn when a cron task fires.

- [#3894](https://github.com/MoonshotAI/kimi-code/pull/3894) [`910aba2`](https://github.com/MoonshotAI/kimi-code/commit/910aba273e2bee3a8815666a3a9c4fff609f2366) Thanks [@7Sageer](https://github.com/7Sageer)! - Drop literal decision clauses from the system prompt and the auto permission mode reminder.

- [#3889](https://github.com/MoonshotAI/kimi-code/pull/3889) [`5108cad`](https://github.com/MoonshotAI/kimi-code/commit/5108cad9b65845ae992520dcf732cbbccc6a34b9) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Restore sessions with large file-edit histories faster.

- [#3889](https://github.com/MoonshotAI/kimi-code/pull/3889) [`5108cad`](https://github.com/MoonshotAI/kimi-code/commit/5108cad9b65845ae992520dcf732cbbccc6a34b9) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Serve session transcript APIs faster on repeated calls.

- [#3885](https://github.com/MoonshotAI/kimi-code/pull/3885) [`5acc863`](https://github.com/MoonshotAI/kimi-code/commit/5acc863ae60c092457bd9ecdde55266b5fad7040) Thanks [@starquakee](https://github.com/starquakee)! - select_tools now points out already-available tools to call directly and suggests announced names for near-miss selections.

- [#3887](https://github.com/MoonshotAI/kimi-code/pull/3887) [`e3f48a2`](https://github.com/MoonshotAI/kimi-code/commit/e3f48a225bbedbe167b30510e67d66ee67fcb0ec) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix deleting or archiving a session sometimes never finishing.

- [#3891](https://github.com/MoonshotAI/kimi-code/pull/3891) [`53e5e3f`](https://github.com/MoonshotAI/kimi-code/commit/53e5e3fca6bf377662bc4d61d220dde4ded8e7b7) Thanks [@sailist](https://github.com/sailist)! - Keep follow-up messages sent during a turn attached to that turn in the conversation history.

- [#3906](https://github.com/MoonshotAI/kimi-code/pull/3906) [`60f2a63`](https://github.com/MoonshotAI/kimi-code/commit/60f2a63278f28b77d9358cf589b2da6193bd2614) Thanks [@sailist](https://github.com/sailist)! - Keep a follow-up sent during a turn as one message, and undo the host turn instead of the follow-up alone.

- [#3879](https://github.com/MoonshotAI/kimi-code/pull/3879) [`1fddc16`](https://github.com/MoonshotAI/kimi-code/commit/1fddc16e3ea2de4c26a18acd764380adf9e2ed64) Thanks [@7Sageer](https://github.com/7Sageer)! - Remove the system-prompt rule that forbade all file access outside the working directory.

- [#3892](https://github.com/MoonshotAI/kimi-code/pull/3892) [`a80fe31`](https://github.com/MoonshotAI/kimi-code/commit/a80fe31cff0ebae686e60d7d5d0559ad2d2e843d) Thanks [@sailist](https://github.com/sailist)! - Stop workspace file watchers from scanning an unbounded project root, and add `[watch] enabled` / `KIMI_CODE_WATCH` to disable watching entirely.

- [#3869](https://github.com/MoonshotAI/kimi-code/pull/3869) [`86e0820`](https://github.com/MoonshotAI/kimi-code/commit/86e08208e3445171f6500c948234d7e3a0684324) Thanks [@sailist](https://github.com/sailist)! - Stop asking for approval of bash commands that cannot be statically analyzed in Ask When Needed permission mode.

## 2.0.0

### Major Changes

- [#3849](https://github.com/MoonshotAI/kimi-code/pull/3849) [`34ec5d2`](https://github.com/MoonshotAI/kimi-code/commit/34ec5d2a1700e540c39d2a1b6c905c9fa96af2db) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add the /desktop slash command (alias /install-desktop) and the kimi install-app subcommand to open the Kimi Code desktop app page in the browser.

### Minor Changes

- [#3851](https://github.com/MoonshotAI/kimi-code/pull/3851) [`faec32c`](https://github.com/MoonshotAI/kimi-code/commit/faec32c7e7c1df5d27b7060f75a2a665efb59268) Thanks [@Grapedge](https://github.com/Grapedge)! - Render mermaid code blocks as diagrams in the terminal; turn it off under /settings → Mermaid diagrams, or set `mermaid = "off"` in the `[markdown]` section of tui.toml.

### Patch Changes

- [#3838](https://github.com/MoonshotAI/kimi-code/pull/3838) [`f4e5822`](https://github.com/MoonshotAI/kimi-code/commit/f4e5822164800ec138f77b0f323e2374963bfe19) Thanks [@sailist](https://github.com/sailist)! - Fix an occasional crash when a running turn is canceled.

- [#3802](https://github.com/MoonshotAI/kimi-code/pull/3802) [`c72a202`](https://github.com/MoonshotAI/kimi-code/commit/c72a20270e5078987a65e63b3741d8c778f4e02e) Thanks [@Grapedge](https://github.com/Grapedge)! - Highlight diff code blocks.

- [#3844](https://github.com/MoonshotAI/kimi-code/pull/3844) [`0cf413f`](https://github.com/MoonshotAI/kimi-code/commit/0cf413f7759c314766ba30250a9875ac1af1185e) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix a steered message appearing twice after interrupting the turn.

- [#3848](https://github.com/MoonshotAI/kimi-code/pull/3848) [`b4d0b8a`](https://github.com/MoonshotAI/kimi-code/commit/b4d0b8a3889c1a6f0115c527341ccd2066bd180a) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix @ file mentions duplicating or dropping the path when accepting a suggestion while still typing.

- [#3828](https://github.com/MoonshotAI/kimi-code/pull/3828) [`2bb6e12`](https://github.com/MoonshotAI/kimi-code/commit/2bb6e12c7e3ecc19521d21fcffc832075ed13200) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix duplicate user messages when steering an ongoing conversation.

- [#3832](https://github.com/MoonshotAI/kimi-code/pull/3832) [`1c7e996`](https://github.com/MoonshotAI/kimi-code/commit/1c7e996aa8bdd7a6f32447f1d89e43c0646b41bc) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix files attached while steering an ongoing conversation appearing only after a reload.

- [#3853](https://github.com/MoonshotAI/kimi-code/pull/3853) [`bd06178`](https://github.com/MoonshotAI/kimi-code/commit/bd06178913d2cc4ebd229ecee6714081105e5ae1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Keep the original prompt visible when steering a running turn, instead of replacing it with the steered text.

- [#3832](https://github.com/MoonshotAI/kimi-code/pull/3832) [`1c7e996`](https://github.com/MoonshotAI/kimi-code/commit/1c7e996aa8bdd7a6f32447f1d89e43c0646b41bc) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix slash commands sent while steering an ongoing conversation missing from the transcript.

- [#3837](https://github.com/MoonshotAI/kimi-code/pull/3837) [`cafd9b5`](https://github.com/MoonshotAI/kimi-code/commit/cafd9b5a65509fe57332cbc0eb1fb19f0443fb0e) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix missing and reappearing chat messages after undoing a steered message.

- [#3818](https://github.com/MoonshotAI/kimi-code/pull/3818) [`19ce4b3`](https://github.com/MoonshotAI/kimi-code/commit/19ce4b3f0600c846e2f28828d8169829630fc666) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix /usage showing a wrong error message when no session has been created yet.

- [#3784](https://github.com/MoonshotAI/kimi-code/pull/3784) [`5653c73`](https://github.com/MoonshotAI/kimi-code/commit/5653c739b9c0dbafd1e4b3d36edeb0fe44ec71f4) Thanks [@7Sageer](https://github.com/7Sageer)! - Images sent to Kimi models are uploaded as file references instead of inline data, and a warning is shown when media are dropped from a retried request.

- [#3778](https://github.com/MoonshotAI/kimi-code/pull/3778) [`7d174ac`](https://github.com/MoonshotAI/kimi-code/commit/7d174ac93352ccfc835d186ac7b8185d0194e6b5) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Limit memory growth from finished subagents.

- [#3778](https://github.com/MoonshotAI/kimi-code/pull/3778) [`7d174ac`](https://github.com/MoonshotAI/kimi-code/commit/7d174ac93352ccfc835d186ac7b8185d0194e6b5) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Report background subagents that time out or are stopped as cancelled instead of failed.

- [#3846](https://github.com/MoonshotAI/kimi-code/pull/3846) [`31f1b68`](https://github.com/MoonshotAI/kimi-code/commit/31f1b6824d1900aeea71b69c824c6354a0dd9019) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix OAuth login never triggering for MCP servers that allow anonymous tool discovery but reject tool calls with 401.

- [#3784](https://github.com/MoonshotAI/kimi-code/pull/3784) [`5653c73`](https://github.com/MoonshotAI/kimi-code/commit/5653c739b9c0dbafd1e4b3d36edeb0fe44ec71f4) Thanks [@7Sageer](https://github.com/7Sageer)! - When accumulated images and videos exceed the request size budget, the oldest media are omitted from requests with a warning instead of failing.

- [#3778](https://github.com/MoonshotAI/kimi-code/pull/3778) [`7d174ac`](https://github.com/MoonshotAI/kimi-code/commit/7d174ac93352ccfc835d186ac7b8185d0194e6b5) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Report tools and subagents interrupted by the user as cancelled instead of aborted or failed.

- [#3803](https://github.com/MoonshotAI/kimi-code/pull/3803) [`39a7455`](https://github.com/MoonshotAI/kimi-code/commit/39a74556a662a96293e9838663e91b31dbdc7a0b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - The built-in browser plugin now appears as "Kimi Browser Extension" in the plugins panel, marketplace catalog, and docs, matching the product rename.

- [#3858](https://github.com/MoonshotAI/kimi-code/pull/3858) [`95d4a9d`](https://github.com/MoonshotAI/kimi-code/commit/95d4a9d0411b18f468345717c01c40f5ac996cdc) Thanks [@liruifengv](https://github.com/liruifengv)! - Sign the Windows CLI executable with a trusted publisher certificate.

- [#3795](https://github.com/MoonshotAI/kimi-code/pull/3795) [`a7bdabb`](https://github.com/MoonshotAI/kimi-code/commit/a7bdabbe82a089cd8631f6d613c252d96cbab639) Thanks [@Grapedge](https://github.com/Grapedge)! - Feedback surveys now appear at better times in long conversations.

- [#3833](https://github.com/MoonshotAI/kimi-code/pull/3833) [`8660a07`](https://github.com/MoonshotAI/kimi-code/commit/8660a07b3a0b7984971371d77f316e802e5e83fe) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Fix tower worker cards wrongly showing "completed" during rework.

- [#3840](https://github.com/MoonshotAI/kimi-code/pull/3840) [`9c5e9b4`](https://github.com/MoonshotAI/kimi-code/commit/9c5e9b48634be1dfae921fb48f9afc3a23ffd1ad) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix a Windows crash when a project or config folder is opened through a short 8.3 path.

## 0.43.1

### Patch Changes

- [#3780](https://github.com/MoonshotAI/kimi-code/pull/3780) [`486dcd2`](https://github.com/MoonshotAI/kimi-code/commit/486dcd26c76f2854fc351515a45d8f0fc2d31ed6) Thanks [@Grapedge](https://github.com/Grapedge)! - Update the terminal UI engine, fixing link colors in wrapped markdown tables and `@` file-completion ordering, and adding native clipboard support on Linux X11.

- [#3776](https://github.com/MoonshotAI/kimi-code/pull/3776) [`48fad6e`](https://github.com/MoonshotAI/kimi-code/commit/48fad6e7d9cd00511c6118e84ae6d22dafb96be9) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix memory not being released when subagent scopes are disposed.

- [#3777](https://github.com/MoonshotAI/kimi-code/pull/3777) [`dc76b0c`](https://github.com/MoonshotAI/kimi-code/commit/dc76b0caaa6e0aa406bf87957e6b5f8aca722221) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix progressively slower rendering on each round of large agent swarm runs.

- [#3631](https://github.com/MoonshotAI/kimi-code/pull/3631) [`1336be3`](https://github.com/MoonshotAI/kimi-code/commit/1336be38777959cc558fed2b51dc53caa07da5db) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Stop returning deleted sessions from global search before the search index catches up.

- [#3775](https://github.com/MoonshotAI/kimi-code/pull/3775) [`f248624`](https://github.com/MoonshotAI/kimi-code/commit/f2486241fb5e268d7a43cb589b5c2d59af8db571) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Reduce event-loop stalls and GC churn in sessions with many concurrent subagents.

- [#3779](https://github.com/MoonshotAI/kimi-code/pull/3779) [`82ec469`](https://github.com/MoonshotAI/kimi-code/commit/82ec469e47eed52feb664fd361e3d8dcb774596e) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix pressing Ctrl+C while subagents are running exiting the whole CLI instead of just interrupting the subagents.

- [#3752](https://github.com/MoonshotAI/kimi-code/pull/3752) [`0725ef1`](https://github.com/MoonshotAI/kimi-code/commit/0725ef1ce0a7f9c15db7ffc042f57308657b3ee6) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Fix tower mode mistaking newly spawned agents for previous sessions' roster entries.

## 0.43.0

### Minor Changes

- [#3749](https://github.com/MoonshotAI/kimi-code/pull/3749) [`6126472`](https://github.com/MoonshotAI/kimi-code/commit/6126472c7af421070f09c470c5750455dd277657) Thanks [@liruifengv](https://github.com/liruifengv)! - web: AI session titles are now always on — a title is generated after the first turn and can be regenerated from the rename field, with no experimental flag required.

- [#3670](https://github.com/MoonshotAI/kimi-code/pull/3670) [`a9efbe0`](https://github.com/MoonshotAI/kimi-code/commit/a9efbe053f966104d4b51090118da5135c084e22) Thanks [@Grapedge](https://github.com/Grapedge)! - Delete sessions from the session picker: press Ctrl+X on a session, then y to confirm.

### Patch Changes

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: add user agreement and privacy policy entries to the Settings → About page.

- [#3750](https://github.com/MoonshotAI/kimi-code/pull/3750) [`775a6c3`](https://github.com/MoonshotAI/kimi-code/commit/775a6c35de40e6dd8cc399cc848f95818733ee7c) Thanks [@7Sageer](https://github.com/7Sageer)! - Add the `loop_control.compaction_max_attempts` config option to set the maximum total attempts for a failing compaction request (default 5).

- [#3667](https://github.com/MoonshotAI/kimi-code/pull/3667) [`9296e68`](https://github.com/MoonshotAI/kimi-code/commit/9296e6877032328fcd9cf1d145f9286bec140897) Thanks [@sailist](https://github.com/sailist)! - Add the dynamically_loaded_tools capability to official Kimi Code models when the service declares support for message-level tool declarations.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix sessions containing many brackets or backslashes getting stuck while loading.

- [#3734](https://github.com/MoonshotAI/kimi-code/pull/3734) [`ee2cac1`](https://github.com/MoonshotAI/kimi-code/commit/ee2cac102b835fcd7adb3d4b9bc3d62b0b71cdfd) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix a crash that killed the process when a retried LLM request had streamed a partial tool call before disconnecting.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix persistent UI stuttering while streaming in long sessions.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix certain formulas, links, tool results, and log contents causing the UI to stutter or become unresponsive.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix the send button staying disabled when starting a new session.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix previous sessions being wrongly marked as unread and triggering "turn complete" notifications after starting a new conversation.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: render Markdown frontmatter metadata as key-value cards and tag lists.

- [#3688](https://github.com/MoonshotAI/kimi-code/pull/3688) [`9f7e68e`](https://github.com/MoonshotAI/kimi-code/commit/9f7e68e8bdb70d3e5cde5a924740e357ede2fc40) Thanks [@RealKai42](https://github.com/RealKai42)! - Preserve MCP attachments that cannot be delivered directly to the model.

- [#3667](https://github.com/MoonshotAI/kimi-code/pull/3667) [`9296e68`](https://github.com/MoonshotAI/kimi-code/commit/9296e6877032328fcd9cf1d145f9286bec140897) Thanks [@sailist](https://github.com/sailist)! - Add a per-server `deferred` field to MCP server configuration: when the model supports dynamic tool loading (experimental `tool-select` flag), set `deferred: true` to keep a server's tools out of the top-level tool list and load them on demand via `select_tools`; servers are exposed inline by default.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: drop the Changes entry from the panel new-tab menu while a diff tab is open.

- [#3657](https://github.com/MoonshotAI/kimi-code/pull/3657) [`5b3b5b6`](https://github.com/MoonshotAI/kimi-code/commit/5b3b5b6f7cfa4e9cca2a394632d52f8748dc8190) Thanks [@chengluyu](https://github.com/chengluyu)! - Exclude time spent with the session closed from goal time budgets.

- [#3728](https://github.com/MoonshotAI/kimi-code/pull/3728) [`b180725`](https://github.com/MoonshotAI/kimi-code/commit/b1807253c34e12b0ecf60c9b4da3890d0c80ce72) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Add the `KIMI_CODE_PERMISSION_MODE_REMINDER` environment variable: set it to `0` to stop injecting the auto permission-mode reminders into the model context.

- [#3696](https://github.com/MoonshotAI/kimi-code/pull/3696) [`d3dc594`](https://github.com/MoonshotAI/kimi-code/commit/d3dc5945548d3353a5e6cfc457a3a8cf84d7da71) Thanks [@sailist](https://github.com/sailist)! - Include the server token in the Remote Control Local UI link so it opens already signed in.

- [#3709](https://github.com/MoonshotAI/kimi-code/pull/3709) [`306f6f6`](https://github.com/MoonshotAI/kimi-code/commit/306f6f69251d65fda434463433c0761758eacb16) Thanks [@sailist](https://github.com/sailist)! - Fix Remote Control uploads larger than ~3.5MB always failing with a 400 error.

- [#3718](https://github.com/MoonshotAI/kimi-code/pull/3718) [`ab9e688`](https://github.com/MoonshotAI/kimi-code/commit/ab9e688cd0c753bd3cea3406a9e9194c73ab2239) Thanks [@sailist](https://github.com/sailist)! - Reuse unchanged Remote Control assets across page loads instead of retransferring them.

- [#3657](https://github.com/MoonshotAI/kimi-code/pull/3657) [`5b3b5b6`](https://github.com/MoonshotAI/kimi-code/commit/5b3b5b6f7cfa4e9cca2a394632d52f8748dc8190) Thanks [@chengluyu](https://github.com/chengluyu)! - Remove the 24-hour limit on goal time budgets.

- [#3714](https://github.com/MoonshotAI/kimi-code/pull/3714) [`565093f`](https://github.com/MoonshotAI/kimi-code/commit/565093f727eee07e2aa05f43859fa12b9e977989) Thanks [@sailist](https://github.com/sailist)! - Skip the confirmation prompt for rm -rf commands that target only /tmp or /temp paths.

- [#3667](https://github.com/MoonshotAI/kimi-code/pull/3667) [`9296e68`](https://github.com/MoonshotAI/kimi-code/commit/9296e6877032328fcd9cf1d145f9286bec140897) Thanks [@sailist](https://github.com/sailist)! - Fix the select_tools tool never being registered because agent profiles do not list it in their tool allowlists.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: restructure the Settings pages — Account moves right after General, Agent is renamed to Agents & Sessions and now includes message folding, Advanced is renamed to About, and data & privacy settings move into General.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix the selected segment background flashing and shifting while the Settings segmented control loads.

- [#3697](https://github.com/MoonshotAI/kimi-code/pull/3697) [`5e452fc`](https://github.com/MoonshotAI/kimi-code/commit/5e452fc2ddf5a0d9feedfbf3c7cdde4246fc44b6) Thanks [@RealKai42](https://github.com/RealKai42)! - Allow steering messages to interrupt waits for background tasks.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix the switch thumb deforming at both ends when stretched on hover.

- [#3763](https://github.com/MoonshotAI/kimi-code/pull/3763) [`dd6a411`](https://github.com/MoonshotAI/kimi-code/commit/dd6a4116ddfcc56cb3d37b0c1d526d64cb36086b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix tooltips popping up even when the mouse has not moved.

- [#3648](https://github.com/MoonshotAI/kimi-code/pull/3648) [`2da4aa2`](https://github.com/MoonshotAI/kimi-code/commit/2da4aa23b0d484312cc068b2d4b2a62e694a2bfe) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower mode reliability fixes across messaging, worktrees, and the review-to-merge gate.

- [#3707](https://github.com/MoonshotAI/kimi-code/pull/3707) [`e409bc8`](https://github.com/MoonshotAI/kimi-code/commit/e409bc8ba582c9f390146eca08812d22790c81f8) Thanks [@sailist](https://github.com/sailist)! - Compress Remote Control tunnel responses with gzip.

- [#3702](https://github.com/MoonshotAI/kimi-code/pull/3702) [`42998cf`](https://github.com/MoonshotAI/kimi-code/commit/42998cfc13cb03914256587f0b702ec95e2d156c) Thanks [@sailist](https://github.com/sailist)! - Add `-y, --yes` to `kimi upgrade` (alias `kimi update`) to skip the confirmation prompt and install the update directly.

- [#3681](https://github.com/MoonshotAI/kimi-code/pull/3681) [`1306a9a`](https://github.com/MoonshotAI/kimi-code/commit/1306a9a8dbd5acd9532182c36edcabbc7e8de807) Thanks [@7Sageer](https://github.com/7Sageer)! - Warn at startup when a [models] entry in config.toml is missing the model field and cannot be used.

## 0.42.0

### Minor Changes

- [#3613](https://github.com/MoonshotAI/kimi-code/pull/3613) [`d4d20d2`](https://github.com/MoonshotAI/kimi-code/commit/d4d20d21d733a7942056c15ffcc2c74cce51f7d5) Thanks [@liukx0205](https://github.com/liukx0205)! - Add read-only tools to the /btw side agent.

- [#3524](https://github.com/MoonshotAI/kimi-code/pull/3524) [`f6a9c39`](https://github.com/MoonshotAI/kimi-code/commit/f6a9c39e22a63b2a231684ed8426bfe4ec406cf7) Thanks [@RealKai42](https://github.com/RealKai42)! - Add an experimental Updates panel with paginated progress messages from the main agent and subagents; enable it with `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER=1`.

- [#3634](https://github.com/MoonshotAI/kimi-code/pull/3634) [`e831fd1`](https://github.com/MoonshotAI/kimi-code/commit/e831fd1ea9488ad5192bcc9d96579470cf0c4442) Thanks [@7Sageer](https://github.com/7Sageer)! - The subagent model pool (`[secondary_model]`) is now always on; the experimental secondary-model flag and the `KIMI_CODE_EXPERIMENTAL_SECONDARY_MODEL` opt-out have been removed.

- [#3671](https://github.com/MoonshotAI/kimi-code/pull/3671) [`e6bc8b8`](https://github.com/MoonshotAI/kimi-code/commit/e6bc8b8ad90def151f17e8e1d4b03b408d9f69ea) Thanks [@liruifengv](https://github.com/liruifengv)! - web: support permanently deleting sessions from the session row context menu, with a confirmation prompt.

- [#3526](https://github.com/MoonshotAI/kimi-code/pull/3526) [`55685c5`](https://github.com/MoonshotAI/kimi-code/commit/55685c58b5dbff692e16c66efa65fa6d32222f61) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop reminding the model of its context budget before automatic compaction.

- [#3671](https://github.com/MoonshotAI/kimi-code/pull/3671) [`e6bc8b8`](https://github.com/MoonshotAI/kimi-code/commit/e6bc8b8ad90def151f17e8e1d4b03b408d9f69ea) Thanks [@liruifengv](https://github.com/liruifengv)! - web: preview images and videos in a reorderable media rail in the composer, mention them in the text on demand, and keep the previews after queueing and sending.

### Patch Changes

- [#3671](https://github.com/MoonshotAI/kimi-code/pull/3671) [`e6bc8b8`](https://github.com/MoonshotAI/kimi-code/commit/e6bc8b8ad90def151f17e8e1d4b03b408d9f69ea) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix the conversation scrollbar being too thin to click and drag easily.

- [#3539](https://github.com/MoonshotAI/kimi-code/pull/3539) [`34ad513`](https://github.com/MoonshotAI/kimi-code/commit/34ad5137ce36f6eb03c4a42145e9bdcc8d607d87) Thanks [@RealKai42](https://github.com/RealKai42)! - Collapse finished tool calls in the transcript to a header plus one marked outcome row: short output is shown whole, hidden output is counted (`N more lines`, `+N more`) and revealed by `Ctrl+O`, which the footer advertises while it is available.

- [#3537](https://github.com/MoonshotAI/kimi-code/pull/3537) [`f12d59e`](https://github.com/MoonshotAI/kimi-code/commit/f12d59e089e2531a33fbca30b26ffeabd5862b45) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix the agent resuming the wrong request after automatic context compaction in long sessions.

- [#3552](https://github.com/MoonshotAI/kimi-code/pull/3552) [`f0434f2`](https://github.com/MoonshotAI/kimi-code/commit/f0434f2d25ead11d44f5616930157a59dfd524a5) Thanks [@sailist](https://github.com/sailist)! - The minidb session-index read model and global search worker are now always on; the experimental flags have been replaced by the `[database]` config section and the `KIMI_CODE_PERSISTENCE_MINIDB_READMODEL` / `KIMI_CODE_SEARCH_WORKER` env vars.

- [#3671](https://github.com/MoonshotAI/kimi-code/pull/3671) [`e6bc8b8`](https://github.com/MoonshotAI/kimi-code/commit/e6bc8b8ad90def151f17e8e1d4b03b408d9f69ea) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix background task notifications lingering at the bottom of the session during subsequent tool calls.

- [#3658](https://github.com/MoonshotAI/kimi-code/pull/3658) [`ff7371b`](https://github.com/MoonshotAI/kimi-code/commit/ff7371b70a7ae80ec70712b610f73e6d6f29edc0) Thanks [@RealKai42](https://github.com/RealKai42)! - Allow file searches to retrieve matches beyond the first 100 results.

- [#3652](https://github.com/MoonshotAI/kimi-code/pull/3652) [`7f5debf`](https://github.com/MoonshotAI/kimi-code/commit/7f5debfa71ac9e4a23b5dab1a511aa3672677381) Thanks [@RealKai42](https://github.com/RealKai42)! - Accept HEIC, HEIF, and BMP images on a session's first prompt when the configured default model is served by Kimi and no model has been selected yet.

- [#3649](https://github.com/MoonshotAI/kimi-code/pull/3649) [`80480c0`](https://github.com/MoonshotAI/kimi-code/commit/80480c01d27a921d4660ad043e78c8b61167f82b) Thanks [@RealKai42](https://github.com/RealKai42)! - Accept HEIC, HEIF, and BMP images in ReadMediaFile and prompt attachments when the model is served by Kimi.

- [#3671](https://github.com/MoonshotAI/kimi-code/pull/3671) [`e6bc8b8`](https://github.com/MoonshotAI/kimi-code/commit/e6bc8b8ad90def151f17e8e1d4b03b408d9f69ea) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix page jank caused by hundreds of simultaneous requests when reloading a session with many background tasks.

- [#3654](https://github.com/MoonshotAI/kimi-code/pull/3654) [`6de0cec`](https://github.com/MoonshotAI/kimi-code/commit/6de0cec174ae3af44fc9f9f74b2aa8599b928fdf) Thanks [@RealKai42](https://github.com/RealKai42)! - Preserve distinct structured data in MCP tool results.

- [#3669](https://github.com/MoonshotAI/kimi-code/pull/3669) [`f8c606e`](https://github.com/MoonshotAI/kimi-code/commit/f8c606e7d7b33a43190721d47ec6c8a2076eaec6) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support compressed downloads from updated native release manifests.

- [#3671](https://github.com/MoonshotAI/kimi-code/pull/3671) [`e6bc8b8`](https://github.com/MoonshotAI/kimi-code/commit/e6bc8b8ad90def151f17e8e1d4b03b408d9f69ea) Thanks [@liruifengv](https://github.com/liruifengv)! - web: reduce jank when opening and scrolling back through long conversations, while preserving message and tool expansion state.

- [#3548](https://github.com/MoonshotAI/kimi-code/pull/3548) [`baf17a8`](https://github.com/MoonshotAI/kimi-code/commit/baf17a8fcc289f20fa6c8d85dd8f93eeb3ff0cbc) Thanks [@chengluyu](https://github.com/chengluyu)! - Preserve image and video filenames in session history.

- [#3645](https://github.com/MoonshotAI/kimi-code/pull/3645) [`5000f98`](https://github.com/MoonshotAI/kimi-code/commit/5000f981c3ef8b59560f26fd01a20fbfe030d81e) Thanks [@RealKai42](https://github.com/RealKai42)! - Add configurable character limits and resumable long-line file reads without repeated output truncation.

- [#3645](https://github.com/MoonshotAI/kimi-code/pull/3645) [`5000f98`](https://github.com/MoonshotAI/kimi-code/commit/5000f981c3ef8b59560f26fd01a20fbfe030d81e) Thanks [@RealKai42](https://github.com/RealKai42)! - Read malformed UTF-16 files with an explicit lossy-decoding warning.

- [#3645](https://github.com/MoonshotAI/kimi-code/pull/3645) [`5000f98`](https://github.com/MoonshotAI/kimi-code/commit/5000f981c3ef8b59560f26fd01a20fbfe030d81e) Thanks [@RealKai42](https://github.com/RealKai42)! - Avoid repeated scanning for common tail reads and report file changes detected during tail rereads.

- [#3616](https://github.com/MoonshotAI/kimi-code/pull/3616) [`260ac3f`](https://github.com/MoonshotAI/kimi-code/commit/260ac3faad1cf0ca84dca26173ddf66a09220841) Thanks [@Grapedge](https://github.com/Grapedge)! - Upgrade the default thinking effort to the recommended level for eligible users.

- [#3552](https://github.com/MoonshotAI/kimi-code/pull/3552) [`f0434f2`](https://github.com/MoonshotAI/kimi-code/commit/f0434f2d25ead11d44f5616930157a59dfd524a5) Thanks [@sailist](https://github.com/sailist)! - Remote Control is now always on; the experimental `KIMI_CODE_EXPERIMENTAL_REMOTE_CONTROL` flag has been removed.

- [#3618](https://github.com/MoonshotAI/kimi-code/pull/3618) [`75682b0`](https://github.com/MoonshotAI/kimi-code/commit/75682b0ef130e0340a9d16421312e2766c327be1) Thanks [@sailist](https://github.com/sailist)! - Fix recent sessions missing from the session list when the sessions directory contains stray files.

- [#3671](https://github.com/MoonshotAI/kimi-code/pull/3671) [`e6bc8b8`](https://github.com/MoonshotAI/kimi-code/commit/e6bc8b8ad90def151f17e8e1d4b03b408d9f69ea) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix skills created mid-session not appearing in the slash list until the app restarts.

- [#3671](https://github.com/MoonshotAI/kimi-code/pull/3671) [`e6bc8b8`](https://github.com/MoonshotAI/kimi-code/commit/e6bc8b8ad90def151f17e8e1d4b03b408d9f69ea) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix trailing backticks briefly flashing at the end of code blocks while they stream.

- [#3596](https://github.com/MoonshotAI/kimi-code/pull/3596) [`0d7833e`](https://github.com/MoonshotAI/kimi-code/commit/0d7833ee8019d39161f8462977a3a2713bbfd39e) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - The /tasks panel now shows each background agent's model under its task row.

- [#3607](https://github.com/MoonshotAI/kimi-code/pull/3607) [`5eea890`](https://github.com/MoonshotAI/kimi-code/commit/5eea89016511d113480755907619defafaf025cf) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix the streaming debug timing attributing client-side busy time to the server.

- [#3596](https://github.com/MoonshotAI/kimi-code/pull/3596) [`0d7833e`](https://github.com/MoonshotAI/kimi-code/commit/0d7833ee8019d39161f8462977a3a2713bbfd39e) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower worker and reviewer briefings now carry the full mission context, and tower agent timeouts follow the subagent timeout setting (`[subagent] timeout_ms` or `KIMI_SUBAGENT_TIMEOUT_MS`), defaulting to 2 hours. Fix the /tasks list not showing the model for tower-spawned agents.

- [#3593](https://github.com/MoonshotAI/kimi-code/pull/3593) [`00cfbb0`](https://github.com/MoonshotAI/kimi-code/commit/00cfbb0547cee6ec2650fd3fc52e15d2072c41aa) Thanks [@7Sageer](https://github.com/7Sageer)! - Print a warning in `kimi -p` when project-level MCP servers are skipped because the folder is not trusted.

- [#3608](https://github.com/MoonshotAI/kimi-code/pull/3608) [`fb0353a`](https://github.com/MoonshotAI/kimi-code/commit/fb0353a8ba5ceb7e8ae4e27f3260b3c8c8d80784) Thanks [@liukx0205](https://github.com/liukx0205)! - Watch the user-level skill roots (`~/.kimi-code/skills` and `~/.agents/skills`) so the workspace skill catalog refreshes automatically when skills are created, modified, or deleted while the daemon is running — no restart or manual reload needed.

- [#3560](https://github.com/MoonshotAI/kimi-code/pull/3560) [`af81bb9`](https://github.com/MoonshotAI/kimi-code/commit/af81bb92215dca2f933579ce0119f7add452bc96) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Open the browser on localhost instead of the wildcard bind address for `kimi web --host 0.0.0.0`.

- [#3605](https://github.com/MoonshotAI/kimi-code/pull/3605) [`f1e9152`](https://github.com/MoonshotAI/kimi-code/commit/f1e915277655c68213cf91fe5010413bfde3cb65) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix slow response streaming and rendering after resuming sessions with many scheduled cron turns.

## 0.41.0

### Minor Changes

- [#3423](https://github.com/MoonshotAI/kimi-code/pull/3423) [`b199e33`](https://github.com/MoonshotAI/kimi-code/commit/b199e3326de28d5094ca5f18816a74ab336c51e0) Thanks [@RealKai42](https://github.com/RealKai42)! - Remind the model of its context budget before automatic compaction, and after compaction point it at the session's event log for exact details.

- [#3525](https://github.com/MoonshotAI/kimi-code/pull/3525) [`eba23ed`](https://github.com/MoonshotAI/kimi-code/commit/eba23edb93ec00aa11ffa288e2b89ebbf3d77a70) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Turn-level file history is now always on; the experimental file-history flag has been removed.

- [#3516](https://github.com/MoonshotAI/kimi-code/pull/3516) [`6013658`](https://github.com/MoonshotAI/kimi-code/commit/60136588a4218bc2423b93467c4fae8c6554219c) Thanks [@Grapedge](https://github.com/Grapedge)! - Add an occasional session rating prompt above the input box.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: add tower multi-agent collaboration mode (experimental), enabled via the /tower command or the composer plus menu; /tower supports specifying a base branch (e.g. /tower add-new-feature).

### Patch Changes

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: fix background agent message cards incorrectly showing a running indicator.

- [#3529](https://github.com/MoonshotAI/kimi-code/pull/3529) [`b184b31`](https://github.com/MoonshotAI/kimi-code/commit/b184b31497949ac019ac43d5a3dfe2ab87dbebc4) Thanks [@sailist](https://github.com/sailist)! - Stop blocking dangerous commands and commands that cannot be statically analyzed in auto permission mode.

- [#3522](https://github.com/MoonshotAI/kimi-code/pull/3522) [`523d35b`](https://github.com/MoonshotAI/kimi-code/commit/523d35b54b25a0b4589388a2b6c8c4261f1ef7db) Thanks [@RealKai42](https://github.com/RealKai42)! - Deliver background question answers to the agent directly instead of via a saved output file.

- [#3522](https://github.com/MoonshotAI/kimi-code/pull/3522) [`523d35b`](https://github.com/MoonshotAI/kimi-code/commit/523d35b54b25a0b4589388a2b6c8c4261f1ef7db) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix background questions being cancelled as soon as the agent finishes its turn.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: polish the style and interaction of Bash commands in the right-side panel.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: support selection comments and quote-to-chat in the diff and per-turn changes panels.

- [#3459](https://github.com/MoonshotAI/kimi-code/pull/3459) [`b6b9b37`](https://github.com/MoonshotAI/kimi-code/commit/b6b9b374dd5a3cda4257081b194760d7998e73f0) Thanks [@RealKai42](https://github.com/RealKai42)! - Subagent final messages are no longer bounced back for expansion when they are under 200 characters.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: fix file change previews showing added/removed lines that never existed when the same file is edited multiple times in one turn.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: pressing Esc no longer closes the right detail panel.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: fix the default thinking effort in settings not being settable to the highest level (Max).

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: rename the three permission modes to Always Ask / Ask When Needed / Never Ask and update their Chinese and English descriptions.

- [#3473](https://github.com/MoonshotAI/kimi-code/pull/3473) [`d567a6a`](https://github.com/MoonshotAI/kimi-code/commit/d567a6a4fdaeb052deae9d9b313df0d922105799) Thanks [@7Sageer](https://github.com/7Sageer)! - Show a warning after switching to Ask When Needed or Never Ask mode.

- [#3498](https://github.com/MoonshotAI/kimi-code/pull/3498) [`a3b48a7`](https://github.com/MoonshotAI/kimi-code/commit/a3b48a7272880dafb64e4c403006d94dc781d05c) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix print mode (`kimi -p`) ignoring the `KIMI_DISABLE_TELEMETRY` environment variable.

- [#3531](https://github.com/MoonshotAI/kimi-code/pull/3531) [`51bd52a`](https://github.com/MoonshotAI/kimi-code/commit/51bd52a589089f99a941e0d3285b0cf638e5b1a0) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix print mode (`kimi -p`) losing session records when the run exits on an error or a termination signal.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: restyle selection quote pills from blue to the same neutral ink as other mentions, with a vertical bar separating the quote and comment.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: shorten selection quote pill excerpts to at most 12 characters.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: restore selection quoting — after selecting text in a message or file preview, you can add a comment or quote it into the chat.

- [#3478](https://github.com/MoonshotAI/kimi-code/pull/3478) [`052e98e`](https://github.com/MoonshotAI/kimi-code/commit/052e98ec17ac8d931873ef892fb0e1912aa401e0) Thanks [@RealKai42](https://github.com/RealKai42)! - Resuming a subagent by its agent id now works after the session is reopened in a new process; the resumed subagent follows the current permission mode and is matched by its own profile in permission rules.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: selection comment bubbles near the bottom of the page now pop above the selection and grow upward, eliminating double scrollbars.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: fix selection bubbles displayed over the panel header being unclickable and lacking a hover state.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: fix the comment bubble popping up before mouse release when selecting text with a slow drag.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: rework selection comment bubble actions into right-aligned Cancel / Add to chat below the input, with an Enter hint on the confirm button.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: revamp the selection comment bubble — the comment box supports multi-line input and auto-grows, and the confirm button now matches the chat composer send button.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: support selection quoting in the terminal — select text to add a comment or quote it into the chat.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: lengthen the hover delay of quote and mention preview cards so merely passing the mouse over them no longer triggers them.

- [#3461](https://github.com/MoonshotAI/kimi-code/pull/3461) [`8057d30`](https://github.com/MoonshotAI/kimi-code/commit/8057d30afbd2942f7c2e647f33a9dc7401af2b43) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower mode (experimental, `KIMI_CODE_EXPERIMENTAL_TOWER=1`): fix tower mode never starting when enabled through `[experimental] tower = true` in `config.toml` instead of the environment variable. When tower mode cannot be enabled, the error now names the actual blocker — the disabled experiment, a required restart, or the owning session. When another live session owns the workspace tower, the message also names the owning session's title alongside its id. /tower now also works in a directory that is not a git repository — it runs git init and commits what is there (an empty initial commit for empty directories).

- [#3521](https://github.com/MoonshotAI/kimi-code/pull/3521) [`744b718`](https://github.com/MoonshotAI/kimi-code/commit/744b718b672199f407786f3b5f789fb3caf4b2a7) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Remove the /dance Easter egg hint from the TUI tips rotation.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: fix inaccurate added/removed line counts in per-turn file change summaries after the same file is edited or overwritten multiple times.

- [#3549](https://github.com/MoonshotAI/kimi-code/pull/3549) [`29e1875`](https://github.com/MoonshotAI/kimi-code/commit/29e1875919a6b2a734d6ae1c0d8694a98dd80933) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: per-turn file change cards now show only exact line statistics, and the card no longer appears when statistics are unavailable.

## 0.40.1

### Patch Changes

- [#3469](https://github.com/MoonshotAI/kimi-code/pull/3469) [`979baad`](https://github.com/MoonshotAI/kimi-code/commit/979baad8597aa1760917752b3663f1eb4e40eeb0) Thanks [@sailist](https://github.com/sailist)! - Fix the condition for showing the kimi-cli migration prompt.

## 0.40.0

### Minor Changes

- [#3434](https://github.com/MoonshotAI/kimi-code/pull/3434) [`ae7a6dc`](https://github.com/MoonshotAI/kimi-code/commit/ae7a6dc6fb56cde119f0ac1512649a52c19ef7e8) Thanks [@sailist](https://github.com/sailist)! - The `kimi acp` subcommand no longer honors `KIMI_CODE_LEGACY_FLAG`; it always runs on the default agent engine.

- [#3334](https://github.com/MoonshotAI/kimi-code/pull/3334) [`971a8b2`](https://github.com/MoonshotAI/kimi-code/commit/971a8b24c172912f100eaa9a88625387086b327b) Thanks [@7Sageer](https://github.com/7Sageer)! - The subagent model pool (`[secondary_model]`) is enabled by default in every launch mode and remains opt-out via `KIMI_CODE_EXPERIMENTAL_SECONDARY_MODEL=0` or `[experimental] secondary-model = false`.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Added a Plugins panel to Settings for browsing the plugin marketplace and installing, enabling, disabling, and removing plugins.

### Patch Changes

- [#3444](https://github.com/MoonshotAI/kimi-code/pull/3444) [`b4ae7f8`](https://github.com/MoonshotAI/kimi-code/commit/b4ae7f875dddcc40878c8d48d29bce02727dd87c) Thanks [@sailist](https://github.com/sailist)! - Remove the workspace restriction on the Bash tool's cwd parameter.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Added a code wrap toggle to the diff panel and streamlined its header.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed new content not appearing after auto-compaction (stuck at "Requesting…" above the divider); output after the compaction point now renders below the divider.

- [#3392](https://github.com/MoonshotAI/kimi-code/pull/3392) [`616d510`](https://github.com/MoonshotAI/kimi-code/commit/616d51045dbb7c3949c05713d4a0273c74dd07fc) Thanks [@7Sageer](https://github.com/7Sageer)! - Preserve comments, key order, and formatting in config.toml when configuration values are updated.

- [#3348](https://github.com/MoonshotAI/kimi-code/pull/3348) [`9d2304c`](https://github.com/MoonshotAI/kimi-code/commit/9d2304c23ca30c781b1a39540971dcaef085a500) Thanks [@liukx0205](https://github.com/liukx0205)! - Fix models and providers transiently disappearing when config.toml is saved non-atomically by an external editor while the daemon reloads it.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: The connecting splash screen now shows the current loading stage and the reason when the connection fails.

- [#3290](https://github.com/MoonshotAI/kimi-code/pull/3290) [`4b9888b`](https://github.com/MoonshotAI/kimi-code/commit/4b9888b73db5937f86c65d1880c44f5326acd69d) Thanks [@sailist](https://github.com/sailist)! - Block dangerous shell commands such as shutdown, reboot, or rm -rf in Auto mode, and always ask before running them in Manual and YOLO modes; disable the guard with `[permission] dangerous_command_guard = false` or `KIMI_CODE_DANGEROUS_COMMAND_GUARD=false`.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed queued or steered messages being unexpectedly retracted by pressing Esc after they start running.

- [#3421](https://github.com/MoonshotAI/kimi-code/pull/3421) [`9c37feb`](https://github.com/MoonshotAI/kimi-code/commit/9c37feb473cddb0b8bfe2552ad481f83f83fe6d0) Thanks [@sailist](https://github.com/sailist)! - Make session forks much faster.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Show a refresh button in the right-sidebar file preview when the previewed file is edited mid-turn.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed the server-side attachment notice text leaking into your own message bubble after sending a file.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed misaligned content in the composer attachment tooltip.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed messages sent with Ctrl+S while the agent is running disappearing after a page reload.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed sessions occasionally stuck showing "working" after a message is appended mid-turn.

- [#3377](https://github.com/MoonshotAI/kimi-code/pull/3377) [`58b74cf`](https://github.com/MoonshotAI/kimi-code/commit/58b74cfeab157483eef8a9e4ed8f4b683eecb34d) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix duplicate user messages in transcript clients.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed the first pinyin letter being committed as English text in Chinese IMEs after enabling goal or plan mode.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed sessions occasionally stuck showing "working" long after the reply had completed.

- [#3427](https://github.com/MoonshotAI/kimi-code/pull/3427) [`442b563`](https://github.com/MoonshotAI/kimi-code/commit/442b56391bd8f1cdc65bb0bab2b6a57c786ec871) Thanks [@sailist](https://github.com/sailist)! - Honor explicit `[experimental]` config entries over the `KIMI_CODE_EXPERIMENTAL_FLAG` master switch, so a flag set to `false` in `config.toml` stays off; per-feature `KIMI_CODE_EXPERIMENTAL_<NAME>` variables still override both.

- [#3412](https://github.com/MoonshotAI/kimi-code/pull/3412) [`7bc5b20`](https://github.com/MoonshotAI/kimi-code/commit/7bc5b2027cd80e19dcacf43ed92aad749964a9e3) Thanks [@7Sageer](https://github.com/7Sageer)! - Send the forked-subagent context notice as a system reminder.

- [#3415](https://github.com/MoonshotAI/kimi-code/pull/3415) [`82bf0a8`](https://github.com/MoonshotAI/kimi-code/commit/82bf0a8dd283da1c25d3eb83c44e310d2bcbdee1) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Parse `git status --porcelain` with `-z` so non-ASCII paths are no longer mangled into bogus quoted directory segments.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Pressing Tab in the @ file menu completes the highlighted candidate's name into the input while keeping the menu open for further filtering.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Support activating multiple skills from a single message.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Background task notification cards now show a "Sent from background · bash" source line and a single "status: task description" body line.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Background task notification cards now label the sender as "Sent from background (Bash) / (Agent)".

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Superseded @ file searches are now cancelled promptly during fast typing, reducing background load.

- [#3371](https://github.com/MoonshotAI/kimi-code/pull/3371) [`9e88152`](https://github.com/MoonshotAI/kimi-code/commit/9e881528a89945a373002b0b229f91735e8f2c4f) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Fix prompts remaining queued forever after reopening a session.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed manually typed > quote blocks in messages being misrendered as quote annotations; they now render as plain text.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed messages rejected by the server sometimes showing no failure toast.

- [#3425](https://github.com/MoonshotAI/kimi-code/pull/3425) [`ceb5153`](https://github.com/MoonshotAI/kimi-code/commit/ceb51535efa58d9a9eaa176140ec64959d980c53) Thanks [@sailist](https://github.com/sailist)! - Add the `kimi session list` command to list sessions from the command line.

- [#3390](https://github.com/MoonshotAI/kimi-code/pull/3390) [`76c1a7a`](https://github.com/MoonshotAI/kimi-code/commit/76c1a7a347ca0bfae68f85d8d4d69d73671c0403) Thanks [@Grapedge](https://github.com/Grapedge)! - Simplify the built-in system prompt.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Selecting a skill from the slash menu now inserts the same skill pill as the @ menu.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed stale steered-message bubbles lingering after a transcript refresh.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed the file-change summary card appearing too early when a turn is steered while still running.

- [#3436](https://github.com/MoonshotAI/kimi-code/pull/3436) [`0f39b2c`](https://github.com/MoonshotAI/kimi-code/commit/0f39b2cf3aa7b83f7049f922f9babf4b36092ddc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix idle sessions briefly showing a "Working" state when opened in desktop and web clients.

- [#3346](https://github.com/MoonshotAI/kimi-code/pull/3346) [`ece9618`](https://github.com/MoonshotAI/kimi-code/commit/ece96185e93742db4771de83147f709f22ca6130) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower mode (experimental, `KIMI_CODE_EXPERIMENTAL_TOWER=1`): spawned workers now start from the base checkout's uncommitted changes instead of missing them, and TowerMerge refuses to merge while the checkout still holds those changes uncommitted. Also, a new session can now enter tower mode after the previous owning session stopped without exiting, instead of being refused while that session stays open. Tower mode now stays on after tower teardown; turn it off explicitly with /tower off. Tower mode is now mutually exclusive with plan mode and swarm mode: entering any one of them exits the others.

- [#3399](https://github.com/MoonshotAI/kimi-code/pull/3399) [`c3bf6f9`](https://github.com/MoonshotAI/kimi-code/commit/c3bf6f9d2d9d9de53a86052193c038b324eebeca) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Tower mode (experimental, `KIMI_CODE_EXPERIMENTAL_TOWER=1`): the agent can no longer enter tower mode on its own — turn it on with /tower on, or with /tower <base-branch> (also in the web UI) to pin the local branch missions merge back into; a missing base branch is created from the current checkout (uncommitted changes committed onto it as a labeled WIP snapshot) and the workspace is initialized or rebased to it immediately, refusing with guidance while missions are open. Tower agents that die (failed, timed out, killed, or lost) are recorded in the tower protocol — TowerStatus marks them in the roster and warns about missions whose owner died, with a resume hint — and the tower's console instructions now require summarizing every worker's deliverables per mission before teardown.

- [#3454](https://github.com/MoonshotAI/kimi-code/pull/3454) [`913a242`](https://github.com/MoonshotAI/kimi-code/commit/913a24228beaad4bcd0a9c9ee704999b0d617ad4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fixed the context usage ring not refreshing after compaction; session usage now updates live from transcript metadata.

- [#3391](https://github.com/MoonshotAI/kimi-code/pull/3391) [`5f0aa7f`](https://github.com/MoonshotAI/kimi-code/commit/5f0aa7f6d61c1ce5e26f11852375fc7fd94db27b) Thanks [@7Sageer](https://github.com/7Sageer)! - Default the workspace trust prompt selection to "Trust this folder" instead of "Don't trust".

- [#3366](https://github.com/MoonshotAI/kimi-code/pull/3366) [`9619277`](https://github.com/MoonshotAI/kimi-code/commit/961927739ef34819d67d76fa5870cbe4ba7a01ff) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Use the Unicode ellipsis "…" in user-facing TUI and VS Code webview text.

- [#3405](https://github.com/MoonshotAI/kimi-code/pull/3405) [`630a11d`](https://github.com/MoonshotAI/kimi-code/commit/630a11db51ab0ac422cae6a10580b62c1ae8e05f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Download compressed native update artifacts and decompress them while staging.

## 0.39.1

### Patch Changes

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix the command tool row rendering noticeably taller than other tool rows.

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix the first IME (or keyboard) character being silently swallowed after clicking the placeholder text in an empty composer.

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix switching the permission mode in one session changing it for every session; the permission mode is now scoped per session.

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix flickering and broken interactions in the image and video attachment preview popovers.

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix attachments in a newly created session still showing as uploading after the upload has finished.

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Render the rich composer placeholder outside the editor, fixing the first typed/IME character being swallowed.

- [#3307](https://github.com/MoonshotAI/kimi-code/pull/3307) [`0310f22`](https://github.com/MoonshotAI/kimi-code/commit/0310f223daf9596ac403e94c7224ce2f744951c3) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Increase the request timeout for `kimi update`.

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Unify right-side panel headers and give the OpenIn menu a file mode (copy absolute path, editor picker, full-path tooltip).

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix signed-in users without a usable model being wrongly asked to sign in (and getting stuck there on web); the send gate now offers picking or configuring a model instead.

- [#3333](https://github.com/MoonshotAI/kimi-code/pull/3333) [`8f43674`](https://github.com/MoonshotAI/kimi-code/commit/8f43674b902213f876359d82fa3831f485e3e82b) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: Fix startup getting stuck on "Connecting…" for a long time when the account has many workspaces.

- [#3328](https://github.com/MoonshotAI/kimi-code/pull/3328) [`dc6028d`](https://github.com/MoonshotAI/kimi-code/commit/dc6028dc6b5c9464039f16cfe38de6ba90a68b72) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fixed skill instructions injected by the Skill tool showing up as ordinary user messages in the rebuilt transcript.

- [#3292](https://github.com/MoonshotAI/kimi-code/pull/3292) [`23921e9`](https://github.com/MoonshotAI/kimi-code/commit/23921e9f2c5a50f66ad5616554fac8565772919d) Thanks [@7Sageer](https://github.com/7Sageer)! - When a session resumes, the assistant is warned that background tasks from the previous session may still be running.

## 0.39.0

### Minor Changes

- [#3034](https://github.com/MoonshotAI/kimi-code/pull/3034) [`f0a6094`](https://github.com/MoonshotAI/kimi-code/commit/f0a609487fb835371c608cde101a6ff544c3c33e) Thanks [@sailist](https://github.com/sailist)! - Add Remote Control as an experimental feature for accessing a local web session remotely. Enable it with `KIMI_CODE_EXPERIMENTAL_REMOTE_CONTROL=1`, then run `kimi rc`, `kimi web --remote-control`, or `/remote-control` to start it.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the slash-command and @-mention panels failing to open on mobile — both panels and the + menu are now grab-handle bottom sheets on small screens.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Add a flat/by-workspace tab to the mobile session list.

- [#3296](https://github.com/MoonshotAI/kimi-code/pull/3296) [`df9e858`](https://github.com/MoonshotAI/kimi-code/commit/df9e8583882bc0fbc8ff824fc1c627c9bdbc315b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Revamp the right sidebar as a multi-tab panel.

- [#3007](https://github.com/MoonshotAI/kimi-code/pull/3007) [`f6736d7`](https://github.com/MoonshotAI/kimi-code/commit/f6736d7c0de609d44ed1cb761cfe9f195c4d94fb) Thanks [@7Sageer](https://github.com/7Sageer)! - Add an optional `fork` parameter to subagent and swarm tools that starts the subagent with a snapshot of the calling agent's conversation history; set `KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK=1` or `subagent_fork = true` under `[experimental]` in config.toml to enable it.

- [#3296](https://github.com/MoonshotAI/kimi-code/pull/3296) [`df9e858`](https://github.com/MoonshotAI/kimi-code/commit/df9e8583882bc0fbc8ff824fc1c627c9bdbc315b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Allow moving a running foreground Bash command or subagent to the background via the "Move to background" button on the running card.

- [#3099](https://github.com/MoonshotAI/kimi-code/pull/3099) [`0f44537`](https://github.com/MoonshotAI/kimi-code/commit/0f44537c13e7c32b9189e20af7c894c34704be5b) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add experimental tower mode for multi-agent orchestration; set `KIMI_CODE_EXPERIMENTAL_TOWER=1`, then run `/tower on` and `/tower <objective>` to start.

### Patch Changes

- [#3241](https://github.com/MoonshotAI/kimi-code/pull/3241) [`1dc34b4`](https://github.com/MoonshotAI/kimi-code/commit/1dc34b46de62a6aa0e308a71d824ecb7487b1374) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Silence the MaxListenersExceededWarning that could appear during long agent turns with many parallel tool calls.

- [#3166](https://github.com/MoonshotAI/kimi-code/pull/3166) [`d4e0ad4`](https://github.com/MoonshotAI/kimi-code/commit/d4e0ad4b2d04d676b6d139ee320ea162289d3f4b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fix thinking blocks in the subagent detail panel being stuck expanded and not collapsible.

- [#3139](https://github.com/MoonshotAI/kimi-code/pull/3139) [`381142a`](https://github.com/MoonshotAI/kimi-code/commit/381142aff1d165f4bf67327035afec81ab4f656b) Thanks [@sailist](https://github.com/sailist)! - Fix sessions failing to archive when their workspace folder no longer exists.

- [#3034](https://github.com/MoonshotAI/kimi-code/pull/3034) [`f0a6094`](https://github.com/MoonshotAI/kimi-code/commit/f0a609487fb835371c608cde101a6ff544c3c33e) Thanks [@sailist](https://github.com/sailist)! - Fix messages sent from one web client not appearing on other clients connected to the same session.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix pressing Esc to cancel an IME candidate also closing the BTW side chat.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the composer not receiving focus after opening the BTW side chat via the shortcut or /btw.

- [#3212](https://github.com/MoonshotAI/kimi-code/pull/3212) [`a664226`](https://github.com/MoonshotAI/kimi-code/commit/a664226bf2244a232fd778064e2f1edf7691d268) Thanks [@sailist](https://github.com/sailist)! - Preserve the active session and its selected model when logging out of a provider.

- [#3136](https://github.com/MoonshotAI/kimi-code/pull/3136) [`e9a99e5`](https://github.com/MoonshotAI/kimi-code/commit/e9a99e5ec6843b590c44c63c3d604702c24b1bca) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add the Tencent CloudBase plugin to the curated marketplace.

- [#3296](https://github.com/MoonshotAI/kimi-code/pull/3296) [`df9e858`](https://github.com/MoonshotAI/kimi-code/commit/df9e8583882bc0fbc8ff824fc1c627c9bdbc315b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Improve code block interaction and rendering.

- [#3296](https://github.com/MoonshotAI/kimi-code/pull/3296) [`df9e858`](https://github.com/MoonshotAI/kimi-code/commit/df9e8583882bc0fbc8ff824fc1c627c9bdbc315b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Improve composer interaction, including the presentation of file, folder, and media attachments.

- [#3152](https://github.com/MoonshotAI/kimi-code/pull/3152) [`3090c1c`](https://github.com/MoonshotAI/kimi-code/commit/3090c1c4821df5e901c8d92dc9b77341fa16747a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix composer toolbar buttons squeezing and overlapping each other in very narrow windows.

- [#3154](https://github.com/MoonshotAI/kimi-code/pull/3154) [`54bb49e`](https://github.com/MoonshotAI/kimi-code/commit/54bb49e138ad8a2c6e20008b4ea32a3917cc7b1a) Thanks [@Grapedge](https://github.com/Grapedge)! - Fix the latest reply disappearing from the transcript after a scheduled cron reminder fires.

- [#3034](https://github.com/MoonshotAI/kimi-code/pull/3034) [`f0a6094`](https://github.com/MoonshotAI/kimi-code/commit/f0a609487fb835371c608cde101a6ff544c3c33e) Thanks [@sailist](https://github.com/sailist)! - Remove the `--allow-remote-terminals` flag from `kimi web`; PTY terminal routes now stay available on loopback binds only.

- [#3183](https://github.com/MoonshotAI/kimi-code/pull/3183) [`2adc6a1`](https://github.com/MoonshotAI/kimi-code/commit/2adc6a1c6e1adeb696b0edc00a77ef90c54c8218) Thanks [@sailist](https://github.com/sailist)! - Fix ACP session regressions: Bash, Grep, and Glob failing when the editor does not support terminal command execution, session creation failing with stdio MCP servers, and reopening a closed session failing with an internal error.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix memory usage growing steadily after repeatedly switching sessions and toggling the side chat and subagent panels.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix unsent composer attachments such as images being lost after switching sessions on the new-session page.

- [#3296](https://github.com/MoonshotAI/kimi-code/pull/3296) [`df9e858`](https://github.com/MoonshotAI/kimi-code/commit/df9e8583882bc0fbc8ff824fc1c627c9bdbc315b) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix known issues.

- [#3294](https://github.com/MoonshotAI/kimi-code/pull/3294) [`21f7ef6`](https://github.com/MoonshotAI/kimi-code/commit/21f7ef64f0851504227617f4501bf8359031d9a5) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix sign-in briefly showing a device-code-expired error after a successful authorization.

- [#3152](https://github.com/MoonshotAI/kimi-code/pull/3152) [`3090c1c`](https://github.com/MoonshotAI/kimi-code/commit/3090c1c4821df5e901c8d92dc9b77341fa16747a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix long question text in question cards being truncated with an ellipsis instead of wrapping.

- [#3206](https://github.com/MoonshotAI/kimi-code/pull/3206) [`4d5147b`](https://github.com/MoonshotAI/kimi-code/commit/4d5147ba5da6267f52b10416469f275138fa51ce) Thanks [@sailist](https://github.com/sailist)! - Fix repeated server crashes when resuming a session that was interrupted in the middle of a turn.

- [#3159](https://github.com/MoonshotAI/kimi-code/pull/3159) [`ea0626a`](https://github.com/MoonshotAI/kimi-code/commit/ea0626ad48ee318045a22490d52c86be7d086033) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Prevent AskUserQuestion from starting background tasks when task controls are unavailable.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Remove the redundant parenthesized domain from the login entry card titles.

- [#3234](https://github.com/MoonshotAI/kimi-code/pull/3234) [`74d9bd1`](https://github.com/MoonshotAI/kimi-code/commit/74d9bd132e0b056e7d40235070b94bd7d3f4d5f2) Thanks [@xpzouying](https://github.com/xpzouying)! - Send MCP structuredContent to the model only when the tool result has no usable content, avoiding duplicate tool output.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the send and stop button icons rendering too small in the mobile composer.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Present the mobile model picker as a bottom sheet consistent with the other mobile drawers.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the oversized appearance theme cards in the mobile first-run wizard.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Temporarily remove the custom-provider entry from the mobile first-run wizard.

- [#3152](https://github.com/MoonshotAI/kimi-code/pull/3152) [`3090c1c`](https://github.com/MoonshotAI/kimi-code/commit/3090c1c4821df5e901c8d92dc9b77341fa16747a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Improve mobile UI styling.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix tool-call rows alternating heights on mobile by unifying them to the compact row height.

- [#3152](https://github.com/MoonshotAI/kimi-code/pull/3152) [`3090c1c`](https://github.com/MoonshotAI/kimi-code/commit/3090c1c4821df5e901c8d92dc9b77341fa16747a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Collapse the composer model picker to an icon when space is tight; hovering still shows the model and reasoning effort.

- [#3152](https://github.com/MoonshotAI/kimi-code/pull/3152) [`3090c1c`](https://github.com/MoonshotAI/kimi-code/commit/3090c1c4821df5e901c8d92dc9b77341fa16747a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the composer permission mode label being hidden even when there is enough space.

- [#3219](https://github.com/MoonshotAI/kimi-code/pull/3219) [`d1a46db`](https://github.com/MoonshotAI/kimi-code/commit/d1a46db94efe5ed74ad2b665abdb8d697723b81f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Show the /plugins marketplace catalog as soon as it loads, with latest-version lookups running in the background.

- [#3002](https://github.com/MoonshotAI/kimi-code/pull/3002) [`d723cc4`](https://github.com/MoonshotAI/kimi-code/commit/d723cc47ee43e5ca3c3c4ec2473f205d44acede2) Thanks [@7Sageer](https://github.com/7Sageer)! - Respect workspace trust and configuration readiness when managing MCP servers.

- [#3191](https://github.com/MoonshotAI/kimi-code/pull/3191) [`ee53d84`](https://github.com/MoonshotAI/kimi-code/commit/ee53d84fb0d0c1aa023e219b640dfa8faf6c0d38) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix subagents bound to a configured secondary model ignoring its default thinking effort.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix mismatched left and right margins in the sidebar session list, and show the scrollbar only while hovering or scrolling.

- [#3164](https://github.com/MoonshotAI/kimi-code/pull/3164) [`41a75ad`](https://github.com/MoonshotAI/kimi-code/commit/41a75adfc7a56c2006c93c0b6089cf4457bce20d) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix the context usage bar in /usage and the footer showing a stale percentage after the context size or model changes.

- [#3198](https://github.com/MoonshotAI/kimi-code/pull/3198) [`496bb6c`](https://github.com/MoonshotAI/kimi-code/commit/496bb6ce4e555c11304074c31312c01edf4d773a) Thanks [@sailist](https://github.com/sailist)! - Add a dedicated `[swarm] timeout_ms` config option (or the `KIMI_CODE_SWARM_TIMEOUT_MS` env var) for AgentSwarm subagent timeouts, which no longer follow `[subagent] timeout_ms`.

- [#3152](https://github.com/MoonshotAI/kimi-code/pull/3152) [`3090c1c`](https://github.com/MoonshotAI/kimi-code/commit/3090c1c4821df5e901c8d92dc9b77341fa16747a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Restyle background task notifications as a lighter notice that shows the task summary, output files, and output preview directly.

- [#3239](https://github.com/MoonshotAI/kimi-code/pull/3239) [`6595955`](https://github.com/MoonshotAI/kimi-code/commit/6595955b31a6d03fa5ea702141c7e2c0f00ba050) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix foreground subagents being reported as background tasks on the task list.

- [#3227](https://github.com/MoonshotAI/kimi-code/pull/3227) [`4b04492`](https://github.com/MoonshotAI/kimi-code/commit/4b044926e3ca4bc98916128a9fb4ce2b2906cc4f) Thanks [@7Sageer](https://github.com/7Sageer)! - Save oversized tool output within safety limits for later inspection, report omitted MCP content, and retain partial assistant responses when streams fail.

- [#3102](https://github.com/MoonshotAI/kimi-code/pull/3102) [`2f12469`](https://github.com/MoonshotAI/kimi-code/commit/2f124693017b100346ae2a4928e7bf67dc679ddb) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix the cold transcript rebuild splitting a turn at background-task completion notices; they now fold into the current turn like the live stream does.

- [#3271](https://github.com/MoonshotAI/kimi-code/pull/3271) [`75c94c4`](https://github.com/MoonshotAI/kimi-code/commit/75c94c4a0e87be084a14096dee2118dfa420a4af) Thanks [@sailist](https://github.com/sailist)! - Fix attached images disappearing from the user message while the agent is working.

- [#3278](https://github.com/MoonshotAI/kimi-code/pull/3278) [`b17bd61`](https://github.com/MoonshotAI/kimi-code/commit/b17bd61cefba3ea0aef5c61d5cd1085c8cfde065) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Fix the "manually stopped" state lingering after undoing the interrupted turn.

- [#3157](https://github.com/MoonshotAI/kimi-code/pull/3157) [`491ebd0`](https://github.com/MoonshotAI/kimi-code/commit/491ebd050f421de231fc4c91cdb51f7c100db649) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the reset-time hint in the sidebar usage panel being ellipsized even when there is enough room.

- [#2200](https://github.com/MoonshotAI/kimi-code/pull/2200) [`30e7f62`](https://github.com/MoonshotAI/kimi-code/commit/30e7f62d2c2c2fdaef785c544a47d0ade3e9788f) Thanks [@wszqkzqk](https://github.com/wszqkzqk)! - Fix file tools and shell working directories failing to resolve Git Bash paths such as /c/Users or /tmp on Windows.

- [#3281](https://github.com/MoonshotAI/kimi-code/pull/3281) [`7de7b18`](https://github.com/MoonshotAI/kimi-code/commit/7de7b18ee95e65d6627f884194d7dc97d77114a2) Thanks [@sailist](https://github.com/sailist)! - Fix sessions failing to resume when their session journal was truncated or corrupted, for example after a full disk.

## 0.38.0

### Minor Changes

- [#2862](https://github.com/MoonshotAI/kimi-code/pull/2862) [`3d77620`](https://github.com/MoonshotAI/kimi-code/commit/3d7762003a4a35cbeb8571d471c6898a006152e6) Thanks [@liruifengv](https://github.com/liruifengv)! - Support two OAuth login methods — kimi.ai and kimi.com.

- [#3060](https://github.com/MoonshotAI/kimi-code/pull/3060) [`8440801`](https://github.com/MoonshotAI/kimi-code/commit/8440801de47ddae29224430048e1228b80cde370) Thanks [@chengluyu](https://github.com/chengluyu)! - Add the WaitFor tool: the agent can now wait for a background task to finish within the current turn instead of ending the turn and being re-invoked.

### Patch Changes

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Label inline subagent cards in the message stream with their foreground or background mode.

- [#3121](https://github.com/MoonshotAI/kimi-code/pull/3121) [`3899079`](https://github.com/MoonshotAI/kimi-code/commit/3899079a2c851bd0b3f1cbf1d3d2fd9026fc6abb) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix config.toml entries being lost when the file had a syntax error or was edited outside the app.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Add copy buttons next to the server version and server address in settings.

- [#3119](https://github.com/MoonshotAI/kimi-code/pull/3119) [`a34d02a`](https://github.com/MoonshotAI/kimi-code/commit/a34d02a64f9b1526ec84e161d8c377654b413624) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add 13 data sources to the official Kimi Datasource plugin — Chinese government data (NDA/NBS) and standards (GB/HB/DB/TT), eight international organization datasets (WHO, FAO, UNSD, ECB, Eurostat, UNICEF, OECD, FRED), Xinhua Finance, and Caixin. Update the plugin from the Official tab in /plugins.

- [#3096](https://github.com/MoonshotAI/kimi-code/pull/3096) [`67fbcdf`](https://github.com/MoonshotAI/kimi-code/commit/67fbcdf1ba7dceeebb58875b3b7c81b4b30cf0de) Thanks [@sailist](https://github.com/sailist)! - Edit and Write now require reading an existing file before modifying it, and reject the write when the file changed on disk since it was last read.

- [#3101](https://github.com/MoonshotAI/kimi-code/pull/3101) [`d96b4a0`](https://github.com/MoonshotAI/kimi-code/commit/d96b4a0149f3ddf3d4910cc6eb87366dbb130ede) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Stop retrying requests blocked by the provider content filter; the filter notice now shows immediately.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Keep empty workspace groups visible in the legacy sidebar after their last session is archived.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Hide button hover tooltips outside a menu while the menu is open.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Keep the model picker menu on the workspace home within the viewport.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the workspace group title showing untranslated text in the search dialog.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the settings dialog dropdown list being clipped by the scroll area, and lock the content behind it while the list is open.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Keep the slash command and @ mention panels on the workspace home within the viewport.

- [#3052](https://github.com/MoonshotAI/kimi-code/pull/3052) [`6595a69`](https://github.com/MoonshotAI/kimi-code/commit/6595a6989a68163e10a85c8edf1726b30d6d2c2b) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix 422 errors from some OpenAI-compatible providers when a conversation includes tool calls.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Prevent text selection in the sidebar user menu and its plan usage submenu.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix slow session list loading when there are many workspaces.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Auto-open the browser authorization page after choosing a login region, redesign the authorization waiting page, and refresh the login state as soon as the window regains focus instead of waiting for the poll.

- [#3083](https://github.com/MoonshotAI/kimi-code/pull/3083) [`571bcc2`](https://github.com/MoonshotAI/kimi-code/commit/571bcc2f751f02a37b0475b074a1e859c7fc4368) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix the missing OAuth authenticate tool for remote MCP servers that require login.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Upgrade the @ mention menu: file and skill candidates are merged and ranked by match quality, file search is faster, with path-fragment matching and hit highlighting.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Round menu items concentric with their menu frames.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Add a Pin action to the chat header more-menu to pin the current session to the sidebar pinned section.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Allow dragging the divider between the pinned section and the session list to resize both areas, with fade hints at the edges when the pinned section scrolls.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Improve the prompt queue interaction, with per-row steer and send.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Add kimi.com and kimi.ai OAuth login entries, and switch update and help links to the site matching the current login.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Remove sessions archived from another client from the session list immediately, without a manual refresh.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Label the timestamp at the bottom of the session menu as last active and tighten that row's padding.

- [#3054](https://github.com/MoonshotAI/kimi-code/pull/3054) [`cfc3350`](https://github.com/MoonshotAI/kimi-code/commit/cfc335048378d3708666e11959c8d34507a1d659) Thanks [@Grapedge](https://github.com/Grapedge)! - Collapse long `!` shell command output instead of flooding the transcript. Press ctrl+o to expand or collapse it together with tool output.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix misaligned action buttons between the sidebar section headers and the session rows.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Remove the skill-activated card from skill activation messages.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Make skill-activation turns undoable so they can be withdrawn and resent.

- [#3012](https://github.com/MoonshotAI/kimi-code/pull/3012) [`ca87c58`](https://github.com/MoonshotAI/kimi-code/commit/ca87c58e6205ddf0638e5d737a5f8e939e2132b9) Thanks [@sailist](https://github.com/sailist)! - Sub-agents no longer spawn their own sub-agents by default; custom agent profiles can still allow it explicitly.

- [#3005](https://github.com/MoonshotAI/kimi-code/pull/3005) [`be8e017`](https://github.com/MoonshotAI/kimi-code/commit/be8e017597b83142282d7e6640076368bf244eae) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix background agent rows that could not be stopped right after they appeared, and stray rows left behind when an agent failed to start.

- [#3046](https://github.com/MoonshotAI/kimi-code/pull/3046) [`f13f379`](https://github.com/MoonshotAI/kimi-code/commit/f13f3790448f64448c76a415500041443ae754e6) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix the model being directed to unavailable tools when it encounters an image or binary file.

- [#3108](https://github.com/MoonshotAI/kimi-code/pull/3108) [`05f2ad5`](https://github.com/MoonshotAI/kimi-code/commit/05f2ad5ddad1addf10ead6f5274554ca10cde1f4) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: clearing a goal now removes it from the transcript view instead of leaving the stale goal displayed.

- [#3108](https://github.com/MoonshotAI/kimi-code/pull/3108) [`05f2ad5`](https://github.com/MoonshotAI/kimi-code/commit/05f2ad5ddad1addf10ead6f5274554ca10cde1f4) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - web: attachments sent with a prompt now appear in the live transcript immediately instead of only after a reload.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Tighten the row height and spacing of the account menu and its submenus to match the standard menu density.

- [#3135](https://github.com/MoonshotAI/kimi-code/pull/3135) [`2c5415f`](https://github.com/MoonshotAI/kimi-code/commit/2c5415f930db3edef3e79a4e88c4ee74af123600) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Give WaitFor tool calls a dedicated quiet-line display showing completed tasks, wait timeouts, and how many tasks are still running.

## 0.37.2

### Patch Changes

- [#3061](https://github.com/MoonshotAI/kimi-code/pull/3061) [`5c661f4`](https://github.com/MoonshotAI/kimi-code/commit/5c661f4610f36481dbf2f9598aa63f49004e4980) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: the subagent detail panel now keeps the working process fully expanded and drops the end-of-turn timestamp footer.

- [#3061](https://github.com/MoonshotAI/kimi-code/pull/3061) [`5c661f4`](https://github.com/MoonshotAI/kimi-code/commit/5c661f4610f36481dbf2f9598aa63f49004e4980) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Settings gains a Lab tab with a multi-tab sidebar toggle (off by default); when enabled, the sidebar shows the Open / Done / Workspaces tabs.

## 0.37.1

### Patch Changes

- [#3053](https://github.com/MoonshotAI/kimi-code/pull/3053) [`95cede8`](https://github.com/MoonshotAI/kimi-code/commit/95cede82b4d3b6cb1845c66e87896ab2e5fd9ba5) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix pasted images failing to reach the model on first send.

- [#3047](https://github.com/MoonshotAI/kimi-code/pull/3047) [`c9c34ae`](https://github.com/MoonshotAI/kimi-code/commit/c9c34ae5a8626f133bd1b9c34cac0f3270e35b8d) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix pasted videos failing to submit instead of reaching the model.

## 0.37.0

### Minor Changes

- [#2935](https://github.com/MoonshotAI/kimi-code/pull/2935) [`44a6c70`](https://github.com/MoonshotAI/kimi-code/commit/44a6c70e66762ea9e122f8dceae16dc759086a7c) Thanks [@chengluyu](https://github.com/chengluyu)! - Activate multiple skills in a single prompt. Type `/` after whitespace to insert a skill token.

- [#2994](https://github.com/MoonshotAI/kimi-code/pull/2994) [`8c865f4`](https://github.com/MoonshotAI/kimi-code/commit/8c865f48173011439cfc2e140e45586e59b6bfcf) Thanks [@liruifengv](https://github.com/liruifengv)! - The Windows native (single-binary) CLI now supports automatic updates.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: the sidebar gains Open / Done / Workspaces tabs, and sessions can be marked as done (and reopened) to keep the open list focused.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: added a session management page (from the sidebar's list-management menu) for cross-workspace triage — filter by workspace, status, and updated time, and batch mark sessions as done or reopen them.

### Patch Changes

- [#2593](https://github.com/MoonshotAI/kimi-code/pull/2593) [`d833a1a`](https://github.com/MoonshotAI/kimi-code/commit/d833a1a893c4d69d96af542f40557442992085e0) Thanks [@7Sageer](https://github.com/7Sageer)! - Keep pasted image and video attachments available in session history.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: @-mentioned files, folders, and skills in chat messages now render as icon pills.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: renamed the Subagent panel to "Background Agent".

- [#2914](https://github.com/MoonshotAI/kimi-code/pull/2914) [`1cf617d`](https://github.com/MoonshotAI/kimi-code/commit/1cf617d769a887f5d8306ebc16a1e078b5e47049) Thanks [@SeleneXX](https://github.com/SeleneXX)! - Fix Gemini tool-calling sessions failing on follow-up requests.

- [#2972](https://github.com/MoonshotAI/kimi-code/pull/2972) [`04d23e2`](https://github.com/MoonshotAI/kimi-code/commit/04d23e2dab776c480d24cfa033c9500543c75a3b) Thanks [@sailist](https://github.com/sailist)! - Fix text files containing Chinese or emoji being misdetected as binary in the web UI.

- [#2940](https://github.com/MoonshotAI/kimi-code/pull/2940) [`6b72345`](https://github.com/MoonshotAI/kimi-code/commit/6b72345f8bb03487e3bcc05b541e65484818428c) Thanks [@bj456736](https://github.com/bj456736)! - Print and copy the full `kimi --resume` command after `/fork`.

- [#2928](https://github.com/MoonshotAI/kimi-code/pull/2928) [`d96cd03`](https://github.com/MoonshotAI/kimi-code/commit/d96cd037702637305422222e985139e51ff83c8c) Thanks [@chengluyu](https://github.com/chengluyu)! - Warn when a typed `/goal` objective exceeds the 4000-character limit, and keep the input if it is rejected.

- [#2633](https://github.com/MoonshotAI/kimi-code/pull/2633) [`f492cd7`](https://github.com/MoonshotAI/kimi-code/commit/f492cd7c9e03666ecfd10dc47ca9b48c35de2318) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Fix slow startup by loading the global search index on demand.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed YAML frontmatter in messages rendering as a giant heading — it now shows as a small meta block.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed plain text like "(c)", "(tm)", and "--" in messages being rewritten as ©, ™, and dashes — message text now renders verbatim.

- [#2985](https://github.com/MoonshotAI/kimi-code/pull/2985) [`a7dc1ea`](https://github.com/MoonshotAI/kimi-code/commit/a7dc1ea28445555d5944066936fdf6e1b21d27ea) Thanks [@bj456736](https://github.com/bj456736)! - Fix a startup error when a restored session references a model that is no longer configured.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: hovering a mention pill now shows a detail bubble (full path for files and folders, description plus an open button for skills), skill and file mentions in messages are clickable, long file names middle-ellipsize, and deleted files are struck through.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed long task panel titles pushing the status badge, copy, and close buttons out of view — titles now ellipsize and show the full text on hover.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed pasting a copied folder into the composer failing the upload with a connection error — folders are now skipped instead.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: reduced animation power draw — the mascot and home doodle pause while hidden or scrolled offscreen, and looping animations play once and stop when the system's "reduce motion" setting is on.

- [#2969](https://github.com/MoonshotAI/kimi-code/pull/2969) [`ee564e5`](https://github.com/MoonshotAI/kimi-code/commit/ee564e5ec90afd068123b8052928c53f1fd5a27d) Thanks [@sailist](https://github.com/sailist)! - Fix the displayed context size dropping to a smaller estimate after archiving and resuming a session.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: the plan review feedback box now auto-grows with its content, so longer rejection reasons are easier to write.

- [#2633](https://github.com/MoonshotAI/kimi-code/pull/2633) [`f492cd7`](https://github.com/MoonshotAI/kimi-code/commit/f492cd7c9e03666ecfd10dc47ca9b48c35de2318) Thanks [@tpoisonooo](https://github.com/tpoisonooo)! - Queue slash skill commands entered while the agent is busy instead of rejecting them.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: the search dialog now finds workspaces too, and picking a workspace or session result expands the sidebar and scrolls the item into view.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed sent image and video attachments rendering broken in session history after a refresh or reopen.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed empty replies left by manually stopped answers still showing a completion time after reloading the page.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed background agent tasks not being cancellable during their first moments after starting.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed foreground subagents leaking into the Background Agent panel, which broke the count and left finished rows stuck as running and unstoppable.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: merged the task panel's two copy icons into a single button with a dropdown menu (copy command / copy output / copy all), with keyboard and touch-friendly targets.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed cancelled or abnormally ended background tasks showing as completed.

- [#3016](https://github.com/MoonshotAI/kimi-code/pull/3016) [`98ebda8`](https://github.com/MoonshotAI/kimi-code/commit/98ebda840a1e420f57a05ec680cbeca41a2419d7) Thanks [@sailist](https://github.com/sailist)! - Fix /undo not restoring the todo list to its state before the undone turn.

- [#2858](https://github.com/MoonshotAI/kimi-code/pull/2858) [`59dde73`](https://github.com/MoonshotAI/kimi-code/commit/59dde734f37596db5c77794060f81bfb3c1dbeb6) Thanks [@7Sageer](https://github.com/7Sageer)! - On the legacy engine, plugin MCP server changes and OAuth sign-in now take effect in open sessions immediately.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: the browser tab title now shows the current workspace directory name (override with the new `--web-title` flag), making instances on multiple machines easier to tell apart.

- [#3043](https://github.com/MoonshotAI/kimi-code/pull/3043) [`e31b3a3`](https://github.com/MoonshotAI/kimi-code/commit/e31b3a335ed49139c1aa3abb6b45a244fa17356a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: fixed Ctrl+K in the composer opening session search on macOS instead of deleting to end of line — session search now only answers to Cmd+K.

- [#2989](https://github.com/MoonshotAI/kimi-code/pull/2989) [`09976b0`](https://github.com/MoonshotAI/kimi-code/commit/09976b09140c412f81a38cc00191f88bee4a9437) Thanks [@bj456736](https://github.com/bj456736)! - Add `kimi web --web-title <title>` to set a custom browser tab title for the web UI.

## 0.36.1

### Patch Changes

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: The timestamp under assistant replies now shows the message time instead of the work duration.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Restyle the slash command and @ file mention menus: matched fragments are bold-highlighted in the slash menu, and long lists in both menus get a scroll fade and a draggable floating scrollbar.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: The background Bash panel now supports filtering by status, and clicking a task shows its command and output on the right.

- [#2865](https://github.com/MoonshotAI/kimi-code/pull/2865) [`53909d9`](https://github.com/MoonshotAI/kimi-code/commit/53909d91e3ca570d4b565ba1abd00f027ca78d6b) Thanks [@weivwang](https://github.com/weivwang)! - Cache content-hashed Kimi Web assets across reloads while keeping the app entry point revalidated.

- [#2916](https://github.com/MoonshotAI/kimi-code/pull/2916) [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797) Thanks [@Grapedge](https://github.com/Grapedge)! - Cancel an in-flight /init run together with the turn instead of letting it run to completion.

- [#2911](https://github.com/MoonshotAI/kimi-code/pull/2911) [`249d8fa`](https://github.com/MoonshotAI/kimi-code/commit/249d8faa3447427665185a900926d048213d2ac7) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix sessions hanging on the second approval prompt and tool call results being dropped or mixed up in history when using a self-hosted OpenAI-compatible endpoint that renumbers tool call ids on every response.

- [#2917](https://github.com/MoonshotAI/kimi-code/pull/2917) [`6cf315b`](https://github.com/MoonshotAI/kimi-code/commit/6cf315b7bdea8a04cfaeba1bb8931c1730853aec) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix bare URLs in chat output absorbing the CJK characters that follow them, which made the link unclickable or open a broken address.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the slash command panel staying open after switching sessions or when the composer loses focus.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Replace the composer mode menu with mutually exclusive plan/goal pills on the left of the input area (arm via /plan or /goal, exit with ×); Swarm becomes a separate toolbar toggle.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Restyle the work status pills above the composer with a borderless rounded look.

- [#2910](https://github.com/MoonshotAI/kimi-code/pull/2910) [`eb72aeb`](https://github.com/MoonshotAI/kimi-code/commit/eb72aebeeb972b2fcc238d5650dd991a5580f96b) Thanks [@sailist](https://github.com/sailist)! - Remove the 64 MiB limit on web session exports, so large sessions no longer fail with a file-too-large error when downloaded from the web UI.

- [#2884](https://github.com/MoonshotAI/kimi-code/pull/2884) [`1811bd4`](https://github.com/MoonshotAI/kimi-code/commit/1811bd4baf5b75ba076e2a24825f9c4f82c13341) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix startup banner text wrapping on narrow terminals.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix `$` content inside inline code spans being misrendered as inline math.

- [#2899](https://github.com/MoonshotAI/kimi-code/pull/2899) [`102984a`](https://github.com/MoonshotAI/kimi-code/commit/102984aa660d752ba8dd7d1aba155575f32affe2) Thanks [@oocz](https://github.com/oocz)! - Fix MCP OAuth cancellation leaving an in-flight authorization waiting for its callback timeout.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the thinking-effort flyout being unreachable when selecting the last model in the subagent model list.

- [#2876](https://github.com/MoonshotAI/kimi-code/pull/2876) [`5912d4c`](https://github.com/MoonshotAI/kimi-code/commit/5912d4c7d19d68975e85b007976b1bef59edae5c) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix repeated file-watcher errors on Windows when the workspace is a drive root (such as `E:\`) or a UNC network share.

- [#2916](https://github.com/MoonshotAI/kimi-code/pull/2916) [`7475c2e`](https://github.com/MoonshotAI/kimi-code/commit/7475c2e2e3dd86ac0b8a8d51d4f1d233ed7df797) Thanks [@Grapedge](https://github.com/Grapedge)! - Show a clear error when forking a session while its turn is running, instead of copying a partially written turn.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix forking sessions with very long histories always failing with a timeout.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Selecting /goal from the slash menu now immediately arms a removable goal pill in the composer; typing and sending creates the goal without requiring the goal text after the command.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Restyle the goal panel: the goal text and elapsed time move to the header, and actions become icon buttons.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix CJK text immediately after a bare URL being swallowed into the link, which made the link unopenable.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Adjust when plan mode takes effect: enabling it now arms a removable plan pill in the composer and only activates when the message is sent, matching goal mode behavior.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add a plan viewer panel: click a plan entry in the work bar to see the full plan, review results, and feedback.

- [#2863](https://github.com/MoonshotAI/kimi-code/pull/2863) [`245e3d5`](https://github.com/MoonshotAI/kimi-code/commit/245e3d56a6de45e74d55449ef26cd65304a3250a) Thanks [@LouisDM](https://github.com/LouisDM)! - Prevent background task output from disrupting terminal pane borders.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Show a clear top-center confirmation toast after exporting a session, and a clearer error message when the export fails because the session is too large.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the session list PR badge not refreshing after a PR is created from within a session.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Restyle the session list PR badge as a small tag with a background.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Unify session status display in the sidebar and stabilize session list ordering.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Slash commands now support fuzzy search: find commands by description text, pinyin, or pinyin initials.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Rework the subagent panel into a card grid layout with status filtering, showing in-progress and recently finished tasks by default.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix server request timeouts being misreported as "cannot connect to the Kimi server".

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Restyle the todo panel as frosted cards and add a current-progress completion count.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Increase the font size and row height of the user menu and the plan usage flyout.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Rename the user menu's "Upgrade" entry to "Upgrade membership" and label the plan usage percentage as used.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add experimental automatic session title generation, with on-demand regeneration from the session list.

- [#2922](https://github.com/MoonshotAI/kimi-code/pull/2922) [`cd48995`](https://github.com/MoonshotAI/kimi-code/commit/cd489955bb42c4a8055de9545d0b699b93bba98a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add a "sort by recent activity" option to the workspace-grouped sidebar view (switched in the view options menu); newly added workspaces now sort to the top.

## 0.36.0

### Minor Changes

- [#2830](https://github.com/MoonshotAI/kimi-code/pull/2830) [`ec84a6f`](https://github.com/MoonshotAI/kimi-code/commit/ec84a6f9a3eb35e1118f8a327f7a11b3978a899c) Thanks [@liruifengv](https://github.com/liruifengv)! - Add an experimental fullscreen TUI mode. Set the `KIMI_CODE_TUI_FULL_SCREEN=1` environment variable to enable it.

- [#2700](https://github.com/MoonshotAI/kimi-code/pull/2700) [`c9bfe8b`](https://github.com/MoonshotAI/kimi-code/commit/c9bfe8b2c8314ba4ef8806fb3b92ac654c1d1860) Thanks [@7Sageer](https://github.com/7Sageer)! - Add a configurable model pool for spawned subagents behind the `secondary-model` experiment (`KIMI_CODE_EXPERIMENTAL_SECONDARY_MODEL=1`, or the master flag): with the experiment on, the `/secondary-model` command or the `[secondary_model]` section in config.toml sets a default model or a small named pool that the main agent picks from per spawn. A lone legacy `model` key in the same section keeps working as the fallback default.

### Patch Changes

- [#2830](https://github.com/MoonshotAI/kimi-code/pull/2830) [`ec84a6f`](https://github.com/MoonshotAI/kimi-code/commit/ec84a6f9a3eb35e1118f8a327f7a11b3978a899c) Thanks [@liruifengv](https://github.com/liruifengv)! - Render LaTeX math formulas (`$…$` / `$$…$$`) in messages as Unicode formulas.

- [#2855](https://github.com/MoonshotAI/kimi-code/pull/2855) [`30f56a2`](https://github.com/MoonshotAI/kimi-code/commit/30f56a2d2da332cbf0c36a13cbe01aac5d319c7b) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix Ctrl+C being ignored during automatic retries of failed API requests.

- [#2819](https://github.com/MoonshotAI/kimi-code/pull/2819) [`fe3cdae`](https://github.com/MoonshotAI/kimi-code/commit/fe3cdae5f8ab40be71b65eff32319eb94a53c17d) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix sessions failing with a provider 400 error on every follow-up request after a turn is interrupted while the model is still thinking, on strict OpenAI-compatible providers.

- [#2847](https://github.com/MoonshotAI/kimi-code/pull/2847) [`3b0936d`](https://github.com/MoonshotAI/kimi-code/commit/3b0936d8e025c5a944759c40593d5f21bfb3e621) Thanks [@sailist](https://github.com/sailist)! - Fix plain Markdown files (such as CHANGELOG.md) in an installed plugin's root directory being misidentified as skills when the plugin relies on the root SKILL.md fallback.

- [#2843](https://github.com/MoonshotAI/kimi-code/pull/2843) [`c212ae9`](https://github.com/MoonshotAI/kimi-code/commit/c212ae9715371c0d7939c15e664acbe0d7cf7fc3) Thanks [@sailist](https://github.com/sailist)! - Show project MCP launch targets in the workspace trust prompt, default to declining trust, and resolve fd and stty binaries to absolute paths so untrusted workspaces cannot plant bare-name executables before confirmation.

  `@moonshot-ai/kimi-code-sdk` contract change: `WorkspaceTrustInfo.gatedMcpServers` now carries structured `WorkspaceTrustMcpServerInfo` records (`name`, `transport`, and `command`/`args`/`cwd` or `url`) instead of plain strings, so SDK consumers rendering a trust prompt can show the full launch target.

- [#2856](https://github.com/MoonshotAI/kimi-code/pull/2856) [`504e629`](https://github.com/MoonshotAI/kimi-code/commit/504e6292ede448367d1341751f9f98b24cc2994f) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Refresh active MCP connections after OAuth credentials are added or reset.

## 0.35.0

### Minor Changes

- [#2816](https://github.com/MoonshotAI/kimi-code/pull/2816) [`ad12ad8`](https://github.com/MoonshotAI/kimi-code/commit/ad12ad8a140d24051d93ec98a4a6921ab33723ff) Thanks [@liruifengv](https://github.com/liruifengv)! - Show the live work progress of background subagents in the `/tasks` panel.

- [#2840](https://github.com/MoonshotAI/kimi-code/pull/2840) [`68ce3c7`](https://github.com/MoonshotAI/kimi-code/commit/68ce3c7a0ccffe32b51d4fdb57cdeced3931ddcc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Image and video tool results now open in a fullscreen preview on click, with zoom support for images.

### Patch Changes

- [#2731](https://github.com/MoonshotAI/kimi-code/pull/2731) [`437a1b8`](https://github.com/MoonshotAI/kimi-code/commit/437a1b8ba1b7e0f6662bdadc669564fdc58c3f5a) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Detect MCP servers that require OAuth without needing `auth: "oauth"` in the config.

- [#2840](https://github.com/MoonshotAI/kimi-code/pull/2840) [`68ce3c7`](https://github.com/MoonshotAI/kimi-code/commit/68ce3c7a0ccffe32b51d4fdb57cdeced3931ddcc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Reduce UI stutter while AI responses stream in long sessions.

- [#2699](https://github.com/MoonshotAI/kimi-code/pull/2699) [`c0b61c6`](https://github.com/MoonshotAI/kimi-code/commit/c0b61c6e558521fd003de786cad150a3aeb01667) Thanks [@sailist](https://github.com/sailist)! - Fix the token counts reported after compaction reading far below the real context size; they now match the numbers shown while the session runs.

- [#2810](https://github.com/MoonshotAI/kimi-code/pull/2810) [`64abebc`](https://github.com/MoonshotAI/kimi-code/commit/64abebc95a13b066fefc4f96b062824ea5ec996b) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Fix multi-select "Other" options so they can be deselected after being committed.

- [#2701](https://github.com/MoonshotAI/kimi-code/pull/2701) [`7cd6476`](https://github.com/MoonshotAI/kimi-code/commit/7cd64766c8eeff30f3de4bd6467870555d9440db) Thanks [@sailist](https://github.com/sailist)! - Fix multi-second freezes at startup or while idle when a large search index loads, replays, or rebuilds.

- [#2814](https://github.com/MoonshotAI/kimi-code/pull/2814) [`158c81d`](https://github.com/MoonshotAI/kimi-code/commit/158c81d7055587d582ca424f9b913426fca42559) Thanks [@huangzheng2016](https://github.com/huangzheng2016)! - Show a clear error message on Windows when Git for Windows is not installed, instead of exiting silently.

- [#2838](https://github.com/MoonshotAI/kimi-code/pull/2838) [`e5be391`](https://github.com/MoonshotAI/kimi-code/commit/e5be39164b1b47d0b721aad49c41fdf4ec61a7c5) Thanks [@sailist](https://github.com/sailist)! - Close a Windows binary-planting gap in the footer git status: the git and gh commands used for the branch/dirty badge are now resolved to an absolute PATH location, so an executable planted in an untrusted workspace can no longer run before the workspace trust prompt.

- [#2840](https://github.com/MoonshotAI/kimi-code/pull/2840) [`68ce3c7`](https://github.com/MoonshotAI/kimi-code/commit/68ce3c7a0ccffe32b51d4fdb57cdeced3931ddcc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add hover tooltips to icon-only buttons.

- [#2840](https://github.com/MoonshotAI/kimi-code/pull/2840) [`68ce3c7`](https://github.com/MoonshotAI/kimi-code/commit/68ce3c7a0ccffe32b51d4fdb57cdeced3931ddcc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add breathing room around the fullscreen image preview so images no longer touch the screen edges.

- [#2740](https://github.com/MoonshotAI/kimi-code/pull/2740) [`01c74e9`](https://github.com/MoonshotAI/kimi-code/commit/01c74e9372fcbbbe99614e859b53b505ed1664a8) Thanks [@oocz](https://github.com/oocz)! - Fix subagent tool changes in one session leaking into builtin profiles in later sessions.

- [#2840](https://github.com/MoonshotAI/kimi-code/pull/2840) [`68ce3c7`](https://github.com/MoonshotAI/kimi-code/commit/68ce3c7a0ccffe32b51d4fdb57cdeced3931ddcc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Unify the fullscreen image and video previews with a shared circular close button and the same background overlay.

- [#2826](https://github.com/MoonshotAI/kimi-code/pull/2826) [`3c9e3b2`](https://github.com/MoonshotAI/kimi-code/commit/3c9e3b297cf5286c761159c1b4d642c478fd394d) Thanks [@liruifengv](https://github.com/liruifengv)! - Page the /sessions picker list so it opens fast with large session counts.

- [#2840](https://github.com/MoonshotAI/kimi-code/pull/2840) [`68ce3c7`](https://github.com/MoonshotAI/kimi-code/commit/68ce3c7a0ccffe32b51d4fdb57cdeced3931ddcc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Widen the sidebar's minimum draggable width.

- [#2723](https://github.com/MoonshotAI/kimi-code/pull/2723) [`e702817`](https://github.com/MoonshotAI/kimi-code/commit/e7028171244789aff58f93da80d477ce3afc939a) Thanks [@sailist](https://github.com/sailist)! - Fix a spurious "Failed to steer" error when sending a message while a goal run is between turns.

- [#2840](https://github.com/MoonshotAI/kimi-code/pull/2840) [`68ce3c7`](https://github.com/MoonshotAI/kimi-code/commit/68ce3c7a0ccffe32b51d4fdb57cdeced3931ddcc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Reduce memory and CPU usage when the app stays open for a long time.

- [#2825](https://github.com/MoonshotAI/kimi-code/pull/2825) [`df8ce73`](https://github.com/MoonshotAI/kimi-code/commit/df8ce73e45e3c473cb58e69311c1213e327f0c01) Thanks [@liruifengv](https://github.com/liruifengv)! - Show retry progress in the loading indicator when a model request fails and is retried, with the attempt count and a detail line for the provider error.

- [#2840](https://github.com/MoonshotAI/kimi-code/pull/2840) [`68ce3c7`](https://github.com/MoonshotAI/kimi-code/commit/68ce3c7a0ccffe32b51d4fdb57cdeced3931ddcc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Reduce memory usage and stutter during long sessions.

- [#2837](https://github.com/MoonshotAI/kimi-code/pull/2837) [`101c4d1`](https://github.com/MoonshotAI/kimi-code/commit/101c4d199746bf2ed4f26375b65a6fcb6cba2a60) Thanks [@sailist](https://github.com/sailist)! - Remove the Agent and AgentSwarm tools from the built-in coder subagent profile, so coder subagents no longer delegate further by default. Custom profiles that list these tools explicitly can still opt in.

- [#2695](https://github.com/MoonshotAI/kimi-code/pull/2695) [`71ff2a0`](https://github.com/MoonshotAI/kimi-code/commit/71ff2a0fffb2ebf399194436ef2d4b599c9988ad) Thanks [@sailist](https://github.com/sailist)! - Fix a Windows security risk where commands launched before the workspace trust prompt could run a malicious executable placed in the current folder.

- [#2813](https://github.com/MoonshotAI/kimi-code/pull/2813) [`619564d`](https://github.com/MoonshotAI/kimi-code/commit/619564dcf9ee10a3cfbf7ecbc764c6b9b63fc91b) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix the web UI repeatedly losing its realtime connection every ~30 seconds when the server runs behind a reverse proxy or gateway with an idle connection timeout; the server now sends a WebSocket heartbeat and only closes connections that stop responding entirely.

- [#2842](https://github.com/MoonshotAI/kimi-code/pull/2842) [`e476c5a`](https://github.com/MoonshotAI/kimi-code/commit/e476c5a8bbe68fb0b6eb0096aa1efcb893b1a8fc) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add the Modern Web Guidance plugin to the bundled plugin marketplace. Run /plugins and select Modern Web Guidance to install it.

- Thanks [@Leakless](https://github.com/Leakless) and [@winmin](https://github.com/winmin) for reporting the Windows binary-planting issues fixed in this release.

## 0.34.0

### Minor Changes

- [#2646](https://github.com/MoonshotAI/kimi-code/pull/2646) [`3c75a27`](https://github.com/MoonshotAI/kimi-code/commit/3c75a27da66e522ae670ec8ce9093ea71d091d27) Thanks [@liruifengv](https://github.com/liruifengv)! - Show a cache-expiry reminder when resuming a long-idle session or submitting after a long idle stretch.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: When a model request fails and interrupts a conversation, a persistent failure card now stays in the session with one-click resume.

- [#2652](https://github.com/MoonshotAI/kimi-code/pull/2652) [`68ba740`](https://github.com/MoonshotAI/kimi-code/commit/68ba740ebfb3e32ad9abdb8607f48d4387cf6f69) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add Windows support for the built-in Kimi Computer Use capability and show the underlying error when capability setup fails. Install it from `/plugins` on Windows x64.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Add a flat view to the sidebar session list.

### Patch Changes

- [#2648](https://github.com/MoonshotAI/kimi-code/pull/2648) [`d1ded01`](https://github.com/MoonshotAI/kimi-code/commit/d1ded01b7c50c9847440f4645fe13f588becdc66) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Restore how the last turn ended (completed, cancelled, or failed) when a session is resumed after a server restart, so clients can still surface a previously failed turn instead of the session looking silently stopped.

- [#2666](https://github.com/MoonshotAI/kimi-code/pull/2666) [`335588e`](https://github.com/MoonshotAI/kimi-code/commit/335588e2594a61a767ce258b34b4049a32b18fe5) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Session listings keep how the last turn ended (completed, cancelled, or failed) across server restarts, so clients can mark previously failed sessions before they are opened.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the model picker overflowing the screen when many models are available, leaving the bottom options unreachable.

- [#2639](https://github.com/MoonshotAI/kimi-code/pull/2639) [`8588121`](https://github.com/MoonshotAI/kimi-code/commit/858812193a267fcb9382e351137f892646ef79aa) Thanks [@7Sageer](https://github.com/7Sageer)! - /feedback now works for any signed-in user regardless of the active model; signed-out users are shown the sign-up page and GitHub Issues links instead.

- [#2675](https://github.com/MoonshotAI/kimi-code/pull/2675) [`34c4181`](https://github.com/MoonshotAI/kimi-code/commit/34c418143759a9e80cdda97e95e609c5a993916d) Thanks [@sailist](https://github.com/sailist)! - Fix kimi -p exiting right after the main turn instead of waiting for background tasks and subagents to finish.

- [#2694](https://github.com/MoonshotAI/kimi-code/pull/2694) [`02c026d`](https://github.com/MoonshotAI/kimi-code/commit/02c026d4871a14cd5e7b4b0e0ec71ba815f643df) Thanks [@sailist](https://github.com/sailist)! - Keep live sessions stable when an MCP server is removed from the workspace config or uninstalled with its plugin: its tools stay registered in open sessions but calls fail with a removal notice, and the MCP panel shows the removed status. Servers added mid-session — by a plugin install or a config edit — are not registered in open sessions; they take effect in new sessions or after `/new` or `/reload`.

- [#2647](https://github.com/MoonshotAI/kimi-code/pull/2647) [`7bd3fd9`](https://github.com/MoonshotAI/kimi-code/commit/7bd3fd9f6e6c10f88d33b85760631ad6212b5f58) Thanks [@sailist](https://github.com/sailist)! - Read UTF-16 LE/BE text files (with or without a BOM) by transcoding them to UTF-8 instead of refusing them as binary; the web UI file viewer displays them as text as well.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: The sidebar error marker now only appears when the last turn failed; manually cancelled sessions are no longer flagged.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix attachments being silently dropped when sent together with a skill command.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix a manually chosen thinking level being reset to the model default when the first message of a new session is a skill command.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix session renaming during IME composition — Enter no longer submits mid-composition and Esc no longer exits the editor while composing.

- [#2686](https://github.com/MoonshotAI/kimi-code/pull/2686) [`ef61084`](https://github.com/MoonshotAI/kimi-code/commit/ef610840098a57819d62d407f33256e14b512c77) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Use a compatible PowerShell for Windows Kimi Computer Use installation, provide actionable recovery for locked plugin files, and keep its marketplace name consistent after installation.

- [#2679](https://github.com/MoonshotAI/kimi-code/pull/2679) [`7b2784b`](https://github.com/MoonshotAI/kimi-code/commit/7b2784b9b7bf4749058da48923ecbbc8019eb7af) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Subagent tasks now show the model and thinking level they use.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix text selection while renaming a session or workspace — dragging no longer moves the whole list item.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the chevron direction on the "show less" button of the changed-files summary card.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: During automatic retries after a failed model request, the working status now shows retry progress (attempt N of M) instead of looking unresponsive.

- [#2677](https://github.com/MoonshotAI/kimi-code/pull/2677) [`713bf1a`](https://github.com/MoonshotAI/kimi-code/commit/713bf1a5a2b388e4c5f9d3f471a728b8edbf5811) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix resumed sessions rendering background task completion notifications as raw protocol text instead of a task status card.

- [#2692](https://github.com/MoonshotAI/kimi-code/pull/2692) [`03aa66c`](https://github.com/MoonshotAI/kimi-code/commit/03aa66ca0cca5880dc3a4a89e4f46d09acbe47ae) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show browser extension links and activation steps after installing Kimi WebBridge.

- [#2645](https://github.com/MoonshotAI/kimi-code/pull/2645) [`2b89373`](https://github.com/MoonshotAI/kimi-code/commit/2b893733f9853dc0aaeb775d9670d277db8e0381) Thanks [@sailist](https://github.com/sailist)! - Fix the web UI opening the Documents folder instead of the requested file on Windows when the file path contains spaces.

- [#2697](https://github.com/MoonshotAI/kimi-code/pull/2697) [`e6e4ba2`](https://github.com/MoonshotAI/kimi-code/commit/e6e4ba2357cc659ebd0fd44c9492b498adc33d0e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the background-tasks and todos pills being pushed to the top of the window when the plan approval dialog expands.

## 0.33.0

### Minor Changes

- [#2407](https://github.com/MoonshotAI/kimi-code/pull/2407) [`0abcd00`](https://github.com/MoonshotAI/kimi-code/commit/0abcd00f7fd3e3cbf087509ffef1c54a6f8d396d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add Kimi Computer Use and Kimi WebBridge as built-in official marketplace entries in the v2 CLI. Installing from `/plugins` sets up the latest managed runtime and plugin together, reports incomplete manual steps, and supports retrying interrupted setup.

- [#2627](https://github.com/MoonshotAI/kimi-code/pull/2627) [`f881cdd`](https://github.com/MoonshotAI/kimi-code/commit/f881cdd97073475c43272ec5734bbc39290dd399) Thanks [@sailist](https://github.com/sailist)! - Run the CLI surfaces (interactive TUI, `kimi -p`, `kimi acp`, `kimi export`, `kimi provider`) on the agent-core-v2 engine by default. Set `KIMI_CODE_LEGACY_FLAG=1` to fall back to the legacy engine.

- [#2565](https://github.com/MoonshotAI/kimi-code/pull/2565) [`54c04bf`](https://github.com/MoonshotAI/kimi-code/commit/54c04bf03ddbeb46d02b2edb460ea091ae194509) Thanks [@7Sageer](https://github.com/7Sageer)! - `/fork` no longer switches to the forked session: the current session stays active and its background tasks keep running. Find the fork in `/sessions`.

- [#2630](https://github.com/MoonshotAI/kimi-code/pull/2630) [`3bd098b`](https://github.com/MoonshotAI/kimi-code/commit/3bd098b80643c99eabdc602b767dbc53fc47cedd) Thanks [@liruifengv](https://github.com/liruifengv)! - Ask whether to trust the current folder on startup.

- [#2630](https://github.com/MoonshotAI/kimi-code/pull/2630) [`3bd098b`](https://github.com/MoonshotAI/kimi-code/commit/3bd098b80643c99eabdc602b767dbc53fc47cedd) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Add and manage custom providers in settings.

- [#2599](https://github.com/MoonshotAI/kimi-code/pull/2599) [`541ddd2`](https://github.com/MoonshotAI/kimi-code/commit/541ddd2d898c4880a312874b1c539f85888bf0c1) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Overhaul the UI/UX and fix known issues.

### Patch Changes

- [#2601](https://github.com/MoonshotAI/kimi-code/pull/2601) [`75fe068`](https://github.com/MoonshotAI/kimi-code/commit/75fe068a01261ff6b34f176530b338ec6a24918e) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix built-in capability availability and installed status in `/plugins`, preserve legacy WebBridge skills as backups during updates, and prevent Computer Use updates from duplicating or disconnecting MCP servers.

- [#2635](https://github.com/MoonshotAI/kimi-code/pull/2635) [`2b3e9a9`](https://github.com/MoonshotAI/kimi-code/commit/2b3e9a9f7910b0bb8050380068fa122c2c2cee91) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Rename the partner plugin marketplace tab to Curated and clarify that it contains third-party plugins from Kimi partners.

- [#2614](https://github.com/MoonshotAI/kimi-code/pull/2614) [`8db7d42`](https://github.com/MoonshotAI/kimi-code/commit/8db7d42f23472a692eb389a0e0e5a3e18aa1b94d) Thanks [@RealKai42](https://github.com/RealKai42)! - Add /bug as an alias for the /feedback slash command. Type /bug to submit feedback.

- [#2586](https://github.com/MoonshotAI/kimi-code/pull/2586) [`278b6af`](https://github.com/MoonshotAI/kimi-code/commit/278b6af19d8708ec0f3eb2696d62a8d8209d497d) Thanks [@7Sageer](https://github.com/7Sageer)! - Ensure the first request waits for MCP startup to finish while the interface still opens immediately.

- [#2620](https://github.com/MoonshotAI/kimi-code/pull/2620) [`2ee6e43`](https://github.com/MoonshotAI/kimi-code/commit/2ee6e431240a4a31034e0a403011dd6b2bfef9df) Thanks [@xpzouying](https://github.com/xpzouying)! - Fixed MCP OAuth re-authorization always failing with "Invalid redirect URI": the OAuth callback listener binds a random port per flow, but the dynamic client registration recorded the first flow's port, so every later interactive authorization was rejected at the authorization endpoint. A stale registration is now dropped automatically and the flow re-registers with the current callback URI.

- [#2596](https://github.com/MoonshotAI/kimi-code/pull/2596) [`c32e661`](https://github.com/MoonshotAI/kimi-code/commit/c32e661faa931df9fdc72e63230f3ebebc00dce5) Thanks [@xpzouying](https://github.com/xpzouying)! - MCP tool results now surface the spec-defined `structuredContent` field and `_meta` server metadata to the model as a serialized `<mcp-structured-result>` block, instead of silently dropping them. Servers that return their machine-readable contract in these fields work the same as on other MCP hosts.

- [#2612](https://github.com/MoonshotAI/kimi-code/pull/2612) [`e357028`](https://github.com/MoonshotAI/kimi-code/commit/e3570280bde775a153ee04388393506da7ac4cc1) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix all tool calls failing with spawn EBADF on macOS when a skill folder contains a very large file tree.

- [#2630](https://github.com/MoonshotAI/kimi-code/pull/2630) [`3bd098b`](https://github.com/MoonshotAI/kimi-code/commit/3bd098b80643c99eabdc602b767dbc53fc47cedd) Thanks [@liruifengv](https://github.com/liruifengv)! - Start the interactive TUI without creating a session.

- [#2630](https://github.com/MoonshotAI/kimi-code/pull/2630) [`3bd098b`](https://github.com/MoonshotAI/kimi-code/commit/3bd098b80643c99eabdc602b767dbc53fc47cedd) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Show the signed-in account and plan usage.

- [#2630](https://github.com/MoonshotAI/kimi-code/pull/2630) [`3bd098b`](https://github.com/MoonshotAI/kimi-code/commit/3bd098b80643c99eabdc602b767dbc53fc47cedd) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Set an emoji for the session title.

- [#2630](https://github.com/MoonshotAI/kimi-code/pull/2630) [`3bd098b`](https://github.com/MoonshotAI/kimi-code/commit/3bd098b80643c99eabdc602b767dbc53fc47cedd) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Pin sessions to the top of the sidebar.

## 0.32.0

### Minor Changes

- [#2558](https://github.com/MoonshotAI/kimi-code/pull/2558) [`75395f6`](https://github.com/MoonshotAI/kimi-code/commit/75395f6abb17f83f30d16b51f4e060a639f43622) Thanks [@sailist](https://github.com/sailist)! - Add the TurnStarted, UserPromptQueued, TaskStarted, and SessionHeartbeat hook events, enrich hook payloads with the session title and client type, include the model and profile in SessionStart, and report SessionEnd as archive when a session is archived instead of exited. Configure the new events under [[hooks]] in config.toml.

### Patch Changes

- [#2416](https://github.com/MoonshotAI/kimi-code/pull/2416) [`eaab2b6`](https://github.com/MoonshotAI/kimi-code/commit/eaab2b6f28c0b958edf8ab5ae5e78a4c0426af26) Thanks [@mangeshraut712](https://github.com/mangeshraut712)! - Fall back to the built-in models.dev catalog snapshot when the public catalog is unreachable, so Known third-party provider import still works offline or in blocked networks.

- [#2083](https://github.com/MoonshotAI/kimi-code/pull/2083) [`bfa0080`](https://github.com/MoonshotAI/kimi-code/commit/bfa00807c975fdc5b84dda32d47b16b09e8d42c1) Thanks [@StaR4y](https://github.com/StaR4y)! - web: Fix dark-mode monochrome controls and align the chat composer corner radius with the design system.

- [#2559](https://github.com/MoonshotAI/kimi-code/pull/2559) [`dfc55a5`](https://github.com/MoonshotAI/kimi-code/commit/dfc55a5c977dbff657e1da74ff5c2b9d488807be) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Render the "/login" already-logged-in confirmation in the success color instead of dim text, so the "Already logged in. Model configuration refreshed." message is clearly visible.

- [#2572](https://github.com/MoonshotAI/kimi-code/pull/2572) [`6ba75a1`](https://github.com/MoonshotAI/kimi-code/commit/6ba75a173b595904bc70d0d7161de2f9b964c961) Thanks [@sailist](https://github.com/sailist)! - Rename the `[loop_control] max_retries_per_step` config key to `max_attempts_per_step` and `max_steps_per_run` to `max_steps_per_turn`: on the v2 engine the old keys no longer take effect and a startup warning prompts the rename in `config.toml`. The `KIMI_LOOP_MAX_RETRIES_PER_STEP` env var is likewise deprecated in favor of `KIMI_LOOP_MAX_ATTEMPTS_PER_STEP` but keeps working with a warning.

- [#2585](https://github.com/MoonshotAI/kimi-code/pull/2585) [`c396873`](https://github.com/MoonshotAI/kimi-code/commit/c39687318c64bf8a305a10bf9ca86ef6ef2c6656) Thanks [@sailist](https://github.com/sailist)! - Fix submitting answers to interactive question prompts being rejected when the model provider returns tool call IDs containing colons (some OpenAI-compatible gateways).

- [#2562](https://github.com/MoonshotAI/kimi-code/pull/2562) [`071b6a5`](https://github.com/MoonshotAI/kimi-code/commit/071b6a50d9c2ce9c4b45dc4d58dac1101b8c4f52) Thanks [@sailist](https://github.com/sailist)! - Serve v1 message history from the server layer and drop the engine-side legacy message adapter; the /api/v1 message contract is unchanged.

- [#2562](https://github.com/MoonshotAI/kimi-code/pull/2562) [`071b6a5`](https://github.com/MoonshotAI/kimi-code/commit/071b6a50d9c2ce9c4b45dc4d58dac1101b8c4f52) Thanks [@sailist](https://github.com/sailist)! - Assemble the session snapshot endpoint from the engine's services for both cold and live sessions, and remove the KIMI_SNAPSHOT_READER, KIMI_SNAPSHOT_TIMEOUT_MS, and KIMI_SNAPSHOT_CACHE_LIMIT environment knobs.

- [#2563](https://github.com/MoonshotAI/kimi-code/pull/2563) [`2118544`](https://github.com/MoonshotAI/kimi-code/commit/21185447fe0f04dbe342bebb6c6d0b364fd43daa) Thanks [@sailist](https://github.com/sailist)! - Fix the context window limit showing as 0 in session status updates when no model is bound yet or the configured model no longer resolves; the limit now falls back to the default model or is omitted when unknown.

- [#2563](https://github.com/MoonshotAI/kimi-code/pull/2563) [`2118544`](https://github.com/MoonshotAI/kimi-code/commit/21185447fe0f04dbe342bebb6c6d0b364fd43daa) Thanks [@sailist](https://github.com/sailist)! - The `[token_counting]` strategy now only selects the reported context size: `estimated` keeps provider-reported usage out of the context-size display, and `measured` no longer gets stuck retrying an oversized compaction request until it fails.

- [#2563](https://github.com/MoonshotAI/kimi-code/pull/2563) [`2118544`](https://github.com/MoonshotAI/kimi-code/commit/21185447fe0f04dbe342bebb6c6d0b364fd43daa) Thanks [@sailist](https://github.com/sailist)! - Add a `[token_counting]` config section to choose how context token counts are derived: `measured+estimated` (default), `measured` (provider usage only), or `estimated` (heuristic only, for providers without usage reporting). Set `strategy` under `[token_counting]` in config.toml (or `KIMI_TOKEN_COUNTING_STRATEGY`) to switch.

## 0.31.1

### Patch Changes

- [#2410](https://github.com/MoonshotAI/kimi-code/pull/2410) [`f1a3475`](https://github.com/MoonshotAI/kimi-code/commit/f1a3475ad5d6540447496701aa75fd4b035ecb28) Thanks [@sailist](https://github.com/sailist)! - Fix sporadic "model is not configured" errors when starting kimi web, caused by the background provider-model refresh transiently clearing the model catalog while the first session was being created.

- [#2400](https://github.com/MoonshotAI/kimi-code/pull/2400) [`1f3f5da`](https://github.com/MoonshotAI/kimi-code/commit/1f3f5dadaaa4a1d705cc98aee1dbbef13680502c) Thanks [@7Sageer](https://github.com/7Sageer)! - Preserve the assistant's partial output when a turn is interrupted with Esc, and remind the model that the previous turn was deliberately interrupted.

- [#2415](https://github.com/MoonshotAI/kimi-code/pull/2415) [`5c0ec29`](https://github.com/MoonshotAI/kimi-code/commit/5c0ec2938ac3a01624b6503e5e5df80c9b08f46a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Enable Monaco-based highlighting for code blocks, and fix line numbers overlapping or drifting out of alignment in fallback-rendered code blocks.

- [#2442](https://github.com/MoonshotAI/kimi-code/pull/2442) [`bb2919e`](https://github.com/MoonshotAI/kimi-code/commit/bb2919eb818a6cb51c71cbabf1bac9020131bce7) Thanks [@liruifengv](https://github.com/liruifengv)! - Reduce frequent full-screen redraws in the TUI.

- [#2125](https://github.com/MoonshotAI/kimi-code/pull/2125) [`e111c87`](https://github.com/MoonshotAI/kimi-code/commit/e111c878fd5cd07994e125b9e4e07e4069f01be1) Thanks [@bowenliang123](https://github.com/bowenliang123)! - web: Order permission modes from safest to most permissive across settings surfaces, and fix the swapped yolo/auto risk colors in the status panel and mobile settings.

- [#2459](https://github.com/MoonshotAI/kimi-code/pull/2459) [`326e1fb`](https://github.com/MoonshotAI/kimi-code/commit/326e1fb6ce59fbf2d6c7646e6d587759565814fd) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix chat code blocks rendering in the proportional UI font at the wrong size after the markdown renderer upgrade, and align the loading fallback with the highlighted block so the upgrade no longer shifts layout.

- [#2437](https://github.com/MoonshotAI/kimi-code/pull/2437) [`ed7a4cc`](https://github.com/MoonshotAI/kimi-code/commit/ed7a4cc095e1619e4dbb6c2c77c89a52e312b085) Thanks [@sailist](https://github.com/sailist)! - web: Make the @ file mention work in a new-session draft, before the first prompt creates the session.

- [#2437](https://github.com/MoonshotAI/kimi-code/pull/2437) [`ed7a4cc`](https://github.com/MoonshotAI/kimi-code/commit/ed7a4cc095e1619e4dbb6c2c77c89a52e312b085) Thanks [@sailist](https://github.com/sailist)! - web: Fix new sessions showing the thinking level (e.g. Max) while the first message actually ran with thinking off.

## 0.31.0

### Minor Changes

- [#2365](https://github.com/MoonshotAI/kimi-code/pull/2365) [`fa2c5ce`](https://github.com/MoonshotAI/kimi-code/commit/fa2c5ce18b70577fa3ada4eb8bdd4993891994ce) Thanks [@7Sageer](https://github.com/7Sageer)! - Add support for plugin-contributed custom agents, discovered automatically and available for sub-agent delegation. Ship an `agents/` directory in the plugin (or declare `agents` paths in the plugin manifest) to provide them.

- [#2314](https://github.com/MoonshotAI/kimi-code/pull/2314) [`02d77b2`](https://github.com/MoonshotAI/kimi-code/commit/02d77b20d941873563f14890e049ffe40cec76e4) Thanks [@7Sageer](https://github.com/7Sageer)! - Allow enabled plugins to contribute agent system-prompt instructions through `systemPrompt` or `systemPromptPath` in `kimi.plugin.json`, effective on both agent engines (the TUI, `kimi -p`, and `kimi web`).

- [#2232](https://github.com/MoonshotAI/kimi-code/pull/2232) [`efac96c`](https://github.com/MoonshotAI/kimi-code/commit/efac96c8a95a3c3ca4e1ae9bce38082498a02b2e) Thanks [@7Sageer](https://github.com/7Sageer)! - Support Markdown-defined custom agents on agent-core.

- [#2232](https://github.com/MoonshotAI/kimi-code/pull/2232) [`efac96c`](https://github.com/MoonshotAI/kimi-code/commit/efac96c8a95a3c3ca4e1ae9bce38082498a02b2e) Thanks [@7Sageer](https://github.com/7Sageer)! - Add the /secondary_model slash command to configure the secondary model used by subagents.

### Patch Changes

- [#2382](https://github.com/MoonshotAI/kimi-code/pull/2382) [`40172c7`](https://github.com/MoonshotAI/kimi-code/commit/40172c7ca96ca981b043b793588dd32e898979fa) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix request headers not being passed correctly on some requests.

- [#2379](https://github.com/MoonshotAI/kimi-code/pull/2379) [`691ec46`](https://github.com/MoonshotAI/kimi-code/commit/691ec4679ea19d6be8ac18f359088384ed3e446d) Thanks [@RealKai42](https://github.com/RealKai42)! - Remove the blocking `block`/`timeout` wait from the TaskOutput tool so checking a background task can no longer stall the conversation; it now always returns an immediate snapshot, and completion still arrives via automatic notification.

- [#2395](https://github.com/MoonshotAI/kimi-code/pull/2395) [`d10b1c1`](https://github.com/MoonshotAI/kimi-code/commit/d10b1c130813dbd6ee8c8599a6a98feb36aea67f) Thanks [@sailist](https://github.com/sailist)! - Fix sessions missing from the session picker when their cached metadata predates the archived flag.

## 0.30.0

### Minor Changes

- [#2255](https://github.com/MoonshotAI/kimi-code/pull/2255) [`67dd031`](https://github.com/MoonshotAI/kimi-code/commit/67dd03149f36be91a0c081e70d8a2d721b0f1c64) Thanks [@he-yufeng](https://github.com/he-yufeng)! - Add a customizable footer status line, configured via `[status_line]` in `tui.toml`.

### Patch Changes

- [#2313](https://github.com/MoonshotAI/kimi-code/pull/2313) [`de0ba9d`](https://github.com/MoonshotAI/kimi-code/commit/de0ba9d0654273ff6b028a7a561983ebee4e723e) Thanks [@starquakee](https://github.com/starquakee)! - Stop the turn after repeated invalid tool calls instead of retrying indefinitely.

- [#2147](https://github.com/MoonshotAI/kimi-code/pull/2147) [`29783e4`](https://github.com/MoonshotAI/kimi-code/commit/29783e471afcf7975852e496907646458264d2e6) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show a quota note after installing official plugins that bill against plan quota (such as Kimi Datasource).

- [#2147](https://github.com/MoonshotAI/kimi-code/pull/2147) [`29783e4`](https://github.com/MoonshotAI/kimi-code/commit/29783e471afcf7975852e496907646458264d2e6) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show a notice when an official plugin used in the session has an update available. Run /plugins to install it.

- [#1857](https://github.com/MoonshotAI/kimi-code/pull/1857) [`cdbd33c`](https://github.com/MoonshotAI/kimi-code/commit/cdbd33c13c7f5cd4c49ec112ee4313b3938a7752) Thanks [@vinlee19](https://github.com/vinlee19)! - Fail fast when account quota or balance is exhausted instead of silently retrying for ~3 minutes.

- [#2294](https://github.com/MoonshotAI/kimi-code/pull/2294) [`425cfdf`](https://github.com/MoonshotAI/kimi-code/commit/425cfdf53f0fd3b01527f5fba87acff68f49f368) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix garbled line numbers in code blocks.

- [#2312](https://github.com/MoonshotAI/kimi-code/pull/2312) [`d03a488`](https://github.com/MoonshotAI/kimi-code/commit/d03a4886fdf7c35014c10079a3d417aeb0447d9a) Thanks [@sailist](https://github.com/sailist)! - Remove the 50 MB size limit on file uploads to the built-in server.

## 0.29.2

### Patch Changes

- [#2192](https://github.com/MoonshotAI/kimi-code/pull/2192) [`7799bd7`](https://github.com/MoonshotAI/kimi-code/commit/7799bd7346aaee11ec2b6d6883e1e4fe5ab10717) Thanks [@sailist](https://github.com/sailist)! - Hold per-agent runtime state of the experimental engine in the agent-scope state container, so it is observable in one place and disposed with the agent; state snapshots collapse class instances to name markers so resource graphs cannot exhaust memory during export.

- [#2119](https://github.com/MoonshotAI/kimi-code/pull/2119) [`f06eb5c`](https://github.com/MoonshotAI/kimi-code/commit/f06eb5c60e0a4e51162d1854dda1db41892b457c) Thanks [@pvzheroes125](https://github.com/pvzheroes125)! - Allow hosts to defer registered user-tool schemas until needed. Set `disclosure: "deferred"` when registering a tool.

- [#2192](https://github.com/MoonshotAI/kimi-code/pull/2192) [`7799bd7`](https://github.com/MoonshotAI/kimi-code/commit/7799bd7346aaee11ec2b6d6883e1e4fe5ab10717) Thanks [@sailist](https://github.com/sailist)! - Instantiate every registered service eagerly at scope creation on the experimental engine, following the dependency graph automatically, and drop the hand-maintained lists that resolved side-effect services one by one at startup.

- [#2120](https://github.com/MoonshotAI/kimi-code/pull/2120) [`0d00a07`](https://github.com/MoonshotAI/kimi-code/commit/0d00a07c02e334ca904077b2ea8c56cf58b44586) Thanks [@yicun](https://github.com/yicun)! - web: Fix copying selected chat text over plain HTTP from replacing the clipboard with an event placeholder.

- [#2210](https://github.com/MoonshotAI/kimi-code/pull/2210) [`0cef160`](https://github.com/MoonshotAI/kimi-code/commit/0cef160c4b900a3d78212cd5da4b80d335ea0b6f) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix goal pursuit being interrupted when a goal turn reaches the per-turn step limit (`loop_control.max_steps_per_turn`); the limit now splits goal work into more continuation turns instead of pausing the goal.

- [#2153](https://github.com/MoonshotAI/kimi-code/pull/2153) [`c497af6`](https://github.com/MoonshotAI/kimi-code/commit/c497af60e6cd20aab05e590f98a28fb15dd3491d) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix messages sent while a goal is running being rejected with a "Cannot launch a new turn while another turn is active" error; they are now steered into the active goal turn instead of being dropped.

- [#2192](https://github.com/MoonshotAI/kimi-code/pull/2192) [`7799bd7`](https://github.com/MoonshotAI/kimi-code/commit/7799bd7346aaee11ec2b6d6883e1e4fe5ab10717) Thanks [@sailist](https://github.com/sailist)! - Hold per-session runtime state of the experimental engine in the session-scope state container, so it is observable in one place and disposed with the session.

- [#2055](https://github.com/MoonshotAI/kimi-code/pull/2055) [`d40d0d3`](https://github.com/MoonshotAI/kimi-code/commit/d40d0d305d2866cb5ab8696e559e0813b5f92201) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix /undo to restore conversation history, todo lists, plan mode, and task notifications consistently.

## 0.29.1

### Patch Changes

- [#2065](https://github.com/MoonshotAI/kimi-code/pull/2065) [`527d485`](https://github.com/MoonshotAI/kimi-code/commit/527d485d9296fe20f473a4a578d9e6a499c20cd9) Thanks [@7Sageer](https://github.com/7Sageer)! - Add global default MCP server timeouts in `config.toml` and env vars.

- [#2104](https://github.com/MoonshotAI/kimi-code/pull/2104) [`66f611a`](https://github.com/MoonshotAI/kimi-code/commit/66f611aae99887ad2076aa3482a0df5e415d3511) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix loss of thinking content with OpenAI-compatible endpoints that return reasoning under a different field name (e.g. newer vLLM); the reasoning field is now detected per endpoint and echoed back on follow-up requests.

- [#2089](https://github.com/MoonshotAI/kimi-code/pull/2089) [`ca38b7e`](https://github.com/MoonshotAI/kimi-code/commit/ca38b7ed864ad5fa2b2e3c8b96d8a7b10a734445) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove the toolbar tip that suggested trying the "superpowers" plugin.

- [#2064](https://github.com/MoonshotAI/kimi-code/pull/2064) [`7b62ed5`](https://github.com/MoonshotAI/kimi-code/commit/7b62ed5b2c2709719f360c01a2f513dee34ae179) Thanks [@7Sageer](https://github.com/7Sageer)! - Add experimental secondary-model bindings for newly spawned subagents, including per-agent model preferences and subagent-only model overrides.

- [#2096](https://github.com/MoonshotAI/kimi-code/pull/2096) [`5fdbdb4`](https://github.com/MoonshotAI/kimi-code/commit/5fdbdb4a22b86ae6f7ba7c775741689aaaf215f0) Thanks [@7Sageer](https://github.com/7Sageer)! - Add environment variables to configure the web search and web fetch services without OAuth login.

## 0.29.0

### Minor Changes

- [#1992](https://github.com/MoonshotAI/kimi-code/pull/1992) [`a8f1ca3`](https://github.com/MoonshotAI/kimi-code/commit/a8f1ca3f1016a3e84986f297367e833bc731ac39) Thanks [@RealKai42](https://github.com/RealKai42)! - Support selecting a thinking effort level from ACP clients: the thinking picker now lists the current model's declared levels (for example off / low / medium / high) instead of only an on/off toggle. Use the thinking selector in your ACP client (e.g. Zed) to pick a level; the legacy on/off values keep working.

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Let custom agent files restrict which sub-agent types they may delegate to (v2 engine only).

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Support custom agents defined as Markdown files with frontmatter, usable as the main agent or a sub-agent (v2 engine only).

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Add global tool gating to constrain which tools agents may use, with a per-session override (v2 engine only).

- [#2012](https://github.com/MoonshotAI/kimi-code/pull/2012) [`d67a200`](https://github.com/MoonshotAI/kimi-code/commit/d67a2003abf2d8d802dcf24f806e0a811724b83e) Thanks [@sailist](https://github.com/sailist)! - Add a GET /api/v1/fs:content server endpoint that serves any file on the host by absolute path as raw content with Content-Type, ETag, and Range support.

- [#1999](https://github.com/MoonshotAI/kimi-code/pull/1999) [`4c763f6`](https://github.com/MoonshotAI/kimi-code/commit/4c763f6763acb67a73d133f7450d092e71d63692) Thanks [@RealKai42](https://github.com/RealKai42)! - Videos attached to a prompt — pasted in the TUI or uploaded in the web UI — now reach the model together with the prompt, with no extra tool round trip, and stay playable in the chat after a reload.

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Support overriding the default main-agent system prompt with a user-level file for every session (v2 engine only).

### Patch Changes

- [#1997](https://github.com/MoonshotAI/kimi-code/pull/1997) [`74da87a`](https://github.com/MoonshotAI/kimi-code/commit/74da87a457c2964694a844dd22a4925f5113b167) Thanks [@sailist](https://github.com/sailist)! - Add agent.created and agent.disposed events to the server session event stream, and expose each agent's disposal time in the transcript API.

- [#2030](https://github.com/MoonshotAI/kimi-code/pull/2030) [`ec88d35`](https://github.com/MoonshotAI/kimi-code/commit/ec88d352e8f4dc5e8ffd1212f016138458f69893) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix catalog-imported Claude models being wrongly locked into always-on thinking, and stop offering a misleading thinking Off option for models that cannot truly disable reasoning (such as Gemini 3). Also normalizes configured thinking effort values and unifies context-usage reporting.

- [#2015](https://github.com/MoonshotAI/kimi-code/pull/2015) [`b5efba7`](https://github.com/MoonshotAI/kimi-code/commit/b5efba7abcaf4041f81ec520097a61e6546e8c50) Thanks [@RealKai42](https://github.com/RealKai42)! - Import many more providers from the models.dev catalog: vendor SDKs like xai and openrouter now import instead of being refused (with a "guessed" note), deprecated and alpha models are filtered out, per-model gateway protocol and endpoint overrides are honored, and context limits are correct (input limit for compaction, total window for completion). Imports lacking a usable endpoint now ask for one via `--base-url` or a prompt.

- [#1993](https://github.com/MoonshotAI/kimi-code/pull/1993) [`37eda4e`](https://github.com/MoonshotAI/kimi-code/commit/37eda4e59aebc8ecafa91be3f43f971ed63963a3) Thanks [@RealKai42](https://github.com/RealKai42)! - Add environment variable overrides for agent loop and background task limits. Set KIMI_LOOP_MAX_STEPS_PER_TURN, KIMI_LOOP_MAX_RETRIES_PER_STEP, or KIMI_CODE_BACKGROUND_MAX_RUNNING_TASKS to take priority over the [loop_control] and [background] config.

- [#1993](https://github.com/MoonshotAI/kimi-code/pull/1993) [`37eda4e`](https://github.com/MoonshotAI/kimi-code/commit/37eda4e59aebc8ecafa91be3f43f971ed63963a3) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix config environment overrides (such as KIMI_IMAGE_MAX_EDGE_PX or KIMI_SUBAGENT_TIMEOUT_MS) being persisted into config.toml by config API writes while the env var is set, and keeping the old value after the env var is changed to an invalid value or removed.

- [#2050](https://github.com/MoonshotAI/kimi-code/pull/2050) [`8250e59`](https://github.com/MoonshotAI/kimi-code/commit/8250e590f3ed5990c233ef5a2c7666468f0bcb05) Thanks [@sailist](https://github.com/sailist)! - Remove references to the non-existent `kimi resume` command from the scheduled-task tool descriptions.

- [#1970](https://github.com/MoonshotAI/kimi-code/pull/1970) [`6dd4fd3`](https://github.com/MoonshotAI/kimi-code/commit/6dd4fd33688b37904d5302436fc2daaf09d66c7d) Thanks [@sailist](https://github.com/sailist)! - Fix cancelled model requests being wrapped as retryable provider errors, so interrupting a request no longer triggers silent retries.

- [#1970](https://github.com/MoonshotAI/kimi-code/pull/1970) [`6dd4fd3`](https://github.com/MoonshotAI/kimi-code/commit/6dd4fd33688b37904d5302436fc2daaf09d66c7d) Thanks [@sailist](https://github.com/sailist)! - Send the session prompt cache key to OpenAI and OpenAI Responses providers, restoring provider-side prompt cache affinity that previously only reached Kimi and Anthropic.

- [#1999](https://github.com/MoonshotAI/kimi-code/pull/1999) [`4c763f6`](https://github.com/MoonshotAI/kimi-code/commit/4c763f6763acb67a73d133f7450d092e71d63692) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix ReadMediaFile failing on videos when the provider has no file upload channel — such videos now fall back to inline delivery.

- [#1968](https://github.com/MoonshotAI/kimi-code/pull/1968) [`71bcfba`](https://github.com/MoonshotAI/kimi-code/commit/71bcfba54a6836f4b6d4e26babde67576b293a64) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix sessions getting stuck on every turn with a provider "message must not be empty" error after a content-filtered response.

- [#2022](https://github.com/MoonshotAI/kimi-code/pull/2022) [`154e082`](https://github.com/MoonshotAI/kimi-code/commit/154e0824880c8573433e4ec7ada083744dbfe9f9) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Show transparent images over a checkerboard canvas so white and black content stays visible in both light and dark themes.

- [#1990](https://github.com/MoonshotAI/kimi-code/pull/1990) [`115b096`](https://github.com/MoonshotAI/kimi-code/commit/115b0968cefede7fac1494c6f0154ea5545a89da) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix goal mode continuation prompts leaking into the transcript when resuming a session.

- [#1970](https://github.com/MoonshotAI/kimi-code/pull/1970) [`6dd4fd3`](https://github.com/MoonshotAI/kimi-code/commit/6dd4fd33688b37904d5302436fc2daaf09d66c7d) Thanks [@sailist](https://github.com/sailist)! - Rework the model wire layer in the experimental v2 engine into a small set of protocol bases plus declarative provider trait definitions, so adding a provider no longer means copying adapter code, and per-turn request intent (cache key, thinking effort, sampling) flows as request parameters instead of cloned model objects. The never-functional `[platforms]` config section and the `provider.platformId` field are removed; credential resolution is now a two-layer model → provider lookup.

- [#1976](https://github.com/MoonshotAI/kimi-code/pull/1976) [`e458323`](https://github.com/MoonshotAI/kimi-code/commit/e45832398d0d9cad98dbad1cbf1e5b103a20aace) Thanks [@liruifengv](https://github.com/liruifengv)! - Improve TUI performance and resume speed for long-running sessions.

- [#1991](https://github.com/MoonshotAI/kimi-code/pull/1991) [`92576e4`](https://github.com/MoonshotAI/kimi-code/commit/92576e4d850ada51a24e72fe76a83cc512df922a) Thanks [@7Sageer](https://github.com/7Sageer)! - Reconnect a dropped MCP server connection automatically when one of its tools is called, and retry the call once.

- [#1970](https://github.com/MoonshotAI/kimi-code/pull/1970) [`6dd4fd3`](https://github.com/MoonshotAI/kimi-code/commit/6dd4fd33688b37904d5302436fc2daaf09d66c7d) Thanks [@sailist](https://github.com/sailist)! - Add read-only model resolution inspection and a live connectivity probe to the server's RPC surface, reporting per-field value provenance (config, override, builtin, env, synthesized) for internal debugging tools.

- [#2015](https://github.com/MoonshotAI/kimi-code/pull/2015) [`b5efba7`](https://github.com/MoonshotAI/kimi-code/commit/b5efba7abcaf4041f81ec520097a61e6546e8c50) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix thinking levels being offered for models that do not support them (e.g. phantom levels on Kimi K3): levels now come from each model's declared capabilities. Models that cannot disable reasoning (e.g. gpt-5) no longer offer an Off option, and turning thinking Off on models that support it (e.g. xai grok) now truly disables reasoning.

- [#1735](https://github.com/MoonshotAI/kimi-code/pull/1735) [`ce0e3ce`](https://github.com/MoonshotAI/kimi-code/commit/ce0e3ceb04223bdaad8e8931bad46eff561055b6) Thanks [@7Sageer](https://github.com/7Sageer)! - Warn when a tool allow/deny list entry can never match any tool, for example a misspelled name (v2 engine only).

- [#2005](https://github.com/MoonshotAI/kimi-code/pull/2005) [`a3699dd`](https://github.com/MoonshotAI/kimi-code/commit/a3699dd6aa7b41efd3129a117007d195282379fd) Thanks [@7Sageer](https://github.com/7Sageer)! - Add an `active` flag to each tool in the server's tool listing API.

- [#1995](https://github.com/MoonshotAI/kimi-code/pull/1995) [`73eb5f8`](https://github.com/MoonshotAI/kimi-code/commit/73eb5f89e06fb15d42c7585a147eb1c5caef0725) Thanks [@liruifengv](https://github.com/liruifengv)! - Remove red coloring from syntax highlighting in code previews and markdown code blocks.

- [#2014](https://github.com/MoonshotAI/kimi-code/pull/2014) [`576d650`](https://github.com/MoonshotAI/kimi-code/commit/576d65038035570bea90b58d5824bcd60ca11258) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a reminder for third-party install sources to use the official installer in the update prompt.

## 0.28.1

### Patch Changes

- [#934](https://github.com/MoonshotAI/kimi-code/pull/934) [`c5b6103`](https://github.com/MoonshotAI/kimi-code/commit/c5b6103bb9b0a163d48cbce0034c3fc7dea7c344) Thanks [@tt-a1i](https://github.com/tt-a1i)! - Allow ACP sessions to start with configured non-OAuth model credentials instead of requiring terminal login.

- [#1967](https://github.com/MoonshotAI/kimi-code/pull/1967) [`ad8cc85`](https://github.com/MoonshotAI/kimi-code/commit/ad8cc8525198a08bc1181cee9a15bbb4521cd9bc) Thanks [@sailist](https://github.com/sailist)! - Run web servers foreground-only end to end: the /web slash command now always starts a new server, and the `kimi web kill` / `kimi web ps` subcommands are removed — foreground servers stop with Ctrl+C. `kimi server kill` remains as a deprecated fallback that only stops servers started by a version before 0.28.0.

- [#1948](https://github.com/MoonshotAI/kimi-code/pull/1948) [`f6f4192`](https://github.com/MoonshotAI/kimi-code/commit/f6f4192957ace3f0cceb734a04b3b26b1d2f88be) Thanks [@sailist](https://github.com/sailist)! - Fix running subagents not observing permission mode switches made after they started.

## 0.28.0

### Minor Changes

- [#1826](https://github.com/MoonshotAI/kimi-code/pull/1826) [`a41a09c`](https://github.com/MoonshotAI/kimi-code/commit/a41a09c33c8e432fbc306f5882692c967ed5ea17) Thanks [@sailist](https://github.com/sailist)! - Replace the `kimi server` command tree with `kimi web`: the server runs in the foreground (the background daemon and OS-service lifecycle commands are removed), and multiple servers can now share one home directory, each taking the next free port. Manage instances with `kimi web kill [server-id|all]`, `kimi web ps`, and `kimi web rotate-token`; any `kimi server …` invocation prints a deprecation notice and exits 1.

- [#1933](https://github.com/MoonshotAI/kimi-code/pull/1933) [`11c1683`](https://github.com/MoonshotAI/kimi-code/commit/11c1683a1cd2adab276562419d2d353629063d80) Thanks [@liruifengv](https://github.com/liruifengv)! - Thinking effort persists only levels below the model's top tier (max).

### Patch Changes

- [#1867](https://github.com/MoonshotAI/kimi-code/pull/1867) [`3086e47`](https://github.com/MoonshotAI/kimi-code/commit/3086e4703992fbbe7a41379405ee243713ad9ced) Thanks [@RealKai42](https://github.com/RealKai42)! - Rename the stale "afk" reference to "auto" in the built-in MCP config skill guidance.

- [#1867](https://github.com/MoonshotAI/kimi-code/pull/1867) [`3086e47`](https://github.com/MoonshotAI/kimi-code/commit/3086e4703992fbbe7a41379405ee243713ad9ced) Thanks [@RealKai42](https://github.com/RealKai42)! - Correct the YOLO and Auto permission mode descriptions in CLI --help output and in the ACP session mode selector shown by IDE clients.

- [#1867](https://github.com/MoonshotAI/kimi-code/pull/1867) [`3086e47`](https://github.com/MoonshotAI/kimi-code/commit/3086e4703992fbbe7a41379405ee243713ad9ced) Thanks [@RealKai42](https://github.com/RealKai42)! - web: Correct the YOLO and Auto permission mode descriptions in the slash command list and the mobile permission sheet.

- [#1867](https://github.com/MoonshotAI/kimi-code/pull/1867) [`3086e47`](https://github.com/MoonshotAI/kimi-code/commit/3086e4703992fbbe7a41379405ee243713ad9ced) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the YOLO and Auto permission mode descriptions to match their actual behavior: YOLO auto-approves tool actions but the agent may still ask questions, while Auto is fully autonomous and never asks.

- [#1867](https://github.com/MoonshotAI/kimi-code/pull/1867) [`3086e47`](https://github.com/MoonshotAI/kimi-code/commit/3086e4703992fbbe7a41379405ee243713ad9ced) Thanks [@RealKai42](https://github.com/RealKai42)! - Correct the YOLO mode notice shown when replaying a session: tool actions are auto-approved, but the agent may still ask questions.

- [#1843](https://github.com/MoonshotAI/kimi-code/pull/1843) [`a3e773f`](https://github.com/MoonshotAI/kimi-code/commit/a3e773f90ce66abe6db229607440c20769537c93) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix the web backend ignoring symbolic links when loading AGENTS.md files and reading files.

- [#1940](https://github.com/MoonshotAI/kimi-code/pull/1940) [`d71bf9e`](https://github.com/MoonshotAI/kimi-code/commit/d71bf9e5a56b5978316e715f7c131c784967d562) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add a note in the model switcher that switching models or thinking effort invalidates the existing prompt cache.

## 0.27.0

### Minor Changes

- [#1822](https://github.com/MoonshotAI/kimi-code/pull/1822) [`a5c568d`](https://github.com/MoonshotAI/kimi-code/commit/a5c568dc7a84962bae70a16858709c453fc90a07) Thanks [@liruifengv](https://github.com/liruifengv)! - Add the /copy slash command to copy the last assistant message to the clipboard.

- [#1824](https://github.com/MoonshotAI/kimi-code/pull/1824) [`bfecd01`](https://github.com/MoonshotAI/kimi-code/commit/bfecd0128fe7d88971a84095e24ef8a56ba34e71) Thanks [@liruifengv](https://github.com/liruifengv)! - Using an API key for Kimi coding models now also fetches the latest model list automatically.

### Patch Changes

- [#1811](https://github.com/MoonshotAI/kimi-code/pull/1811) [`cec15e2`](https://github.com/MoonshotAI/kimi-code/commit/cec15e2188b24e0f904e5ca660a2e72c06364647) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix Esc and Ctrl+C cancelling compaction instead of closing an open /btw panel.

- [#1806](https://github.com/MoonshotAI/kimi-code/pull/1806) [`9b49694`](https://github.com/MoonshotAI/kimi-code/commit/9b496946dcb3c7fa9507e6d5c251c1941e44a316) Thanks [@sailist](https://github.com/sailist)! - Mount the dev-only /api/v1/debug RPC surface behind the --debug-endpoints flag, exposing every scoped service for local debugging on loopback binds. Pass --debug-endpoints to kimi server run to enable it.

- [#1788](https://github.com/MoonshotAI/kimi-code/pull/1788) [`365ba00`](https://github.com/MoonshotAI/kimi-code/commit/365ba0001de206863ff1de8e106c85d7f187c192) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix `/export-debug-zip` and `kimi export` overwriting the previous ZIP archive when run repeatedly on the same session; the default export filename now includes a timestamp.

- [#1840](https://github.com/MoonshotAI/kimi-code/pull/1840) [`fa7e4ba`](https://github.com/MoonshotAI/kimi-code/commit/fa7e4ba4218703bb1ef3112ab2493496983b0539) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix AGENTS.md files installed as symbolic links being ignored by the web backend.

- [#1829](https://github.com/MoonshotAI/kimi-code/pull/1829) [`1b907b0`](https://github.com/MoonshotAI/kimi-code/commit/1b907b07cdcc0e9cba5203fe40dacae85a4b768d) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix whitespace-only thinking content rendering as a blank bullet line in the transcript, both while streaming and when replaying session history.

- [#1809](https://github.com/MoonshotAI/kimi-code/pull/1809) [`56a321d`](https://github.com/MoonshotAI/kimi-code/commit/56a321d4d127c0b4cf7a3e15e2959ebf3eded192) Thanks [@sailist](https://github.com/sailist)! - web: Fix duplicate workspace groups on Windows when the same folder is opened with different path spellings, such as a different drive-letter casing; all of the folder's sessions now list under the single merged group.

- [#1847](https://github.com/MoonshotAI/kimi-code/pull/1847) [`56ba8e0`](https://github.com/MoonshotAI/kimi-code/commit/56ba8e0196a3053ad1115a7e8f8b8c4c0cd1b320) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix LaTeX formulas rendering as garbled overlapping text when the web UI is accessed over the network; the server's content security policy now allows the inline styles that math and code highlighting rely on, while scripts remain strictly restricted.

- [#1816](https://github.com/MoonshotAI/kimi-code/pull/1816) [`44f3341`](https://github.com/MoonshotAI/kimi-code/commit/44f334191989183d21920f6867c405581347c748) Thanks [@sailist](https://github.com/sailist)! - Harden the embedded key-value engine's durability: WAL compaction now always terminates under sustained write storms instead of chasing the tail forever, a committed write can no longer slip through a compaction rotation undetected, torn WAL tails no longer misplace later disk-mode value pointers, read-only opens never create or modify database files or compact under a live writer, corrupt index-definition files no longer force a full rebuild, stale compaction temp files are cleaned on open, and the process lock can no longer be taken over by several processes at once.

- [#1816](https://github.com/MoonshotAI/kimi-code/pull/1816) [`44f3341`](https://github.com/MoonshotAI/kimi-code/commit/44f334191989183d21920f6867c405581347c748) Thanks [@sailist](https://github.com/sailist)! - Speed up the embedded key-value engine under stress: queries with skip/limit now stream candidates instead of decoding every match first, LRU eviction picks victims in O(1) instead of scanning every key, bursts of simultaneously expired TTL keys are drained within seconds, existence checks and size counting no longer read values when they only need metadata, and one oversized token can no longer poison the full-text index.

- [#1816](https://github.com/MoonshotAI/kimi-code/pull/1816) [`44f3341`](https://github.com/MoonshotAI/kimi-code/commit/44f334191989183d21920f6867c405581347c748) Thanks [@sailist](https://github.com/sailist)! - Cluster readers of the embedded key-value engine now catch up incrementally by replaying only newly appended WAL frames after another process writes, instead of fully reopening the shard on every read; cross-process read latency drops by orders of magnitude at larger shard sizes, and readers still fall back to a full reopen after WAL rotation or truncation.

- [#1816](https://github.com/MoonshotAI/kimi-code/pull/1816) [`44f3341`](https://github.com/MoonshotAI/kimi-code/commit/44f334191989183d21920f6867c405581347c748) Thanks [@sailist](https://github.com/sailist)! - Keep the embedded key-value engine writable when a WAL compaction rotation fails mid-way instead of wedging it until reopen, stop a rolled-back write from erasing a concurrently committed value for the same key, let the RESP server survive aborted connections, recover after oversized requests, and answer each pipelined command independently, and keep the previous full-text index intact when a postings rebuild fails.

- [#1808](https://github.com/MoonshotAI/kimi-code/pull/1808) [`b53e00d`](https://github.com/MoonshotAI/kimi-code/commit/b53e00db91872efc602743d07d2283f7938eaea2) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Include the underlying network cause (DNS failure, refused connection, TLS or timeout errors) in OAuth connection error messages instead of a bare "fetch failed".

- [#1790](https://github.com/MoonshotAI/kimi-code/pull/1790) [`373abb0`](https://github.com/MoonshotAI/kimi-code/commit/373abb02f03ef817e2e1937e1cdc4423ef0cd149) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix repeated request rejections after an interrupted model response by recording tool calls that never ran and closing them with an interrupted result.

- [#1791](https://github.com/MoonshotAI/kimi-code/pull/1791) [`3144972`](https://github.com/MoonshotAI/kimi-code/commit/31449728b72df94e22bcb2de350a1e7624895e30) Thanks [@sailist](https://github.com/sailist)! - Fix the built-in URL fetch tool's network safeguards: crafted domains and redirect chains can no longer reach loopback or internal network services.

- [#1787](https://github.com/MoonshotAI/kimi-code/pull/1787) [`319001a`](https://github.com/MoonshotAI/kimi-code/commit/319001ae5cde6df383579214a126564b9ed2b114) Thanks [@sailist](https://github.com/sailist)! - web: Remove per-workspace git repo badges and branch labels; branch, PR, and diff status remain shown for the active session.

- [#1838](https://github.com/MoonshotAI/kimi-code/pull/1838) [`9e12484`](https://github.com/MoonshotAI/kimi-code/commit/9e1248416faa22d9f0b777b91ad092bbf1e19182) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Remember the thinking level per model, fixing an empty and unresponsive thinking picker when the active model does not support a previously stored level.

- [#1833](https://github.com/MoonshotAI/kimi-code/pull/1833) [`03021b6`](https://github.com/MoonshotAI/kimi-code/commit/03021b6db7166c750dd34043edaa85c423d3202f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix queued messages silently re-sending previously uploaded files when a session is reopened.

## 0.26.0

### Minor Changes

- [#1776](https://github.com/MoonshotAI/kimi-code/pull/1776) [`ffaf0b9`](https://github.com/MoonshotAI/kimi-code/commit/ffaf0b98ca76bb90ba9c989256441dceb468d85f) Thanks [@sailist](https://github.com/sailist)! - Expand the coder subagent tool set to include background tasks, todo lists, plan mode, skill invocation, and nested agents, mirroring the main agent's capabilities; a subagent run also waits for its background tasks to settle before reporting completion. Applies automatically to coder subagents launched through the Agent tool.

### Patch Changes

- [#1771](https://github.com/MoonshotAI/kimi-code/pull/1771) [`b513975`](https://github.com/MoonshotAI/kimi-code/commit/b5139757e2df1b5b8723d4bab5137266f5eb0f01) Thanks [@liruifengv](https://github.com/liruifengv)! - Optimize the unit formatting of the context usage display.

- [#1765](https://github.com/MoonshotAI/kimi-code/pull/1765) [`d531398`](https://github.com/MoonshotAI/kimi-code/commit/d531398d0143cd3b0a2f4a099ff537894c9245e9) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Kimi-provider models routed through the Anthropic protocol incorrectly showing reasoning effort options. Effort choices now come only from the model's declared metadata, and the inferred fallback profile applies solely to non-Kimi Anthropic-compatible providers.

- [#1774](https://github.com/MoonshotAI/kimi-code/pull/1774) [`3d5d630`](https://github.com/MoonshotAI/kimi-code/commit/3d5d630c12ea71fb7066e8018dfa2cb6d42da3e8) Thanks [@RealKai42](https://github.com/RealKai42)! - Honor an explicit thinking "off" on OpenAI-compatible (chat completions) providers: it used to be indistinguishable from "never configured", so the history-based auto `reasoning_effort` injection kept the model reasoning (and could leak the field to models that reject it). The provider now also reports the actual current thinking effort ("on"/"off") instead of recording "off" for both.

- [#1766](https://github.com/MoonshotAI/kimi-code/pull/1766) [`7042af3`](https://github.com/MoonshotAI/kimi-code/commit/7042af3571dbfbf5600535a56692434b84afb4ce) Thanks [@kermanx](https://github.com/kermanx)! - web: Fix the sidebar resize handle being covered by the chat composer background.

- [#1769](https://github.com/MoonshotAI/kimi-code/pull/1769) [`d1ca65e`](https://github.com/MoonshotAI/kimi-code/commit/d1ca65e1de189617e9edbc54010e62d472a1de3d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Keep legacy migrations idempotent across multiple Kimi homes and report damaged or unmapped sessions instead of silently skipping them.

- [#1763](https://github.com/MoonshotAI/kimi-code/pull/1763) [`81414b6`](https://github.com/MoonshotAI/kimi-code/commit/81414b6ad5eddb64bbd959a8754ffb6c20b4f6fe) Thanks [@liruifengv](https://github.com/liruifengv)! - Warn in the /model and /effort pickers that switching invalidates the existing prompt cache, and hint to use /new to avoid extra token costs.

- [#1773](https://github.com/MoonshotAI/kimi-code/pull/1773) [`1169a6d`](https://github.com/MoonshotAI/kimi-code/commit/1169a6d5fdafca4c1455c3ac4889586ef42f4435) Thanks [@RealKai42](https://github.com/RealKai42)! - Replay empty thinking content verbatim instead of substituting a placeholder space on Anthropic-compatible and Kimi preserved-thinking endpoints.

- [#1781](https://github.com/MoonshotAI/kimi-code/pull/1781) [`09e8554`](https://github.com/MoonshotAI/kimi-code/commit/09e855401be62431b967dcb3b7caf1bcc9705df5) Thanks [@kermanx](https://github.com/kermanx)! - Report when users stop tasks and preserve other stop reasons in model context.

- [#1784](https://github.com/MoonshotAI/kimi-code/pull/1784) [`d465591`](https://github.com/MoonshotAI/kimi-code/commit/d465591eb3fdb30c0c0348d6edb6f4d3d2f72698) Thanks [@sailist](https://github.com/sailist)! - Fix a resumed session being marked as just updated and jumping to the top of the session list without any new activity.

- [#1759](https://github.com/MoonshotAI/kimi-code/pull/1759) [`9e3e670`](https://github.com/MoonshotAI/kimi-code/commit/9e3e6700f9276f4ab60219897b297fc96be2355a) Thanks [@sailist](https://github.com/sailist)! - Fix a race where resuming a background subagent right after it was manually stopped could fail with an "already running" error.

- [#1782](https://github.com/MoonshotAI/kimi-code/pull/1782) [`072eed4`](https://github.com/MoonshotAI/kimi-code/commit/072eed476b5fe7599d994783649a21083320df58) Thanks [@sailist](https://github.com/sailist)! - Fix the context size indicator under-reporting the model's actual context usage.

- [#1769](https://github.com/MoonshotAI/kimi-code/pull/1769) [`d1ca65e`](https://github.com/MoonshotAI/kimi-code/commit/d1ca65e1de189617e9edbc54010e62d472a1de3d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Support in-process editor hosts with session lifecycle, context, MCP configuration, and cross-platform session storage APIs.

- [#1772](https://github.com/MoonshotAI/kimi-code/pull/1772) [`78967e2`](https://github.com/MoonshotAI/kimi-code/commit/78967e283d28238337e6437b4824f67b2c3cea7d) Thanks [@sailist](https://github.com/sailist)! - web: Refresh the model catalog for all providers when opening the model picker, so newly available models always show up.

## 0.25.0

### Minor Changes

- [#1731](https://github.com/MoonshotAI/kimi-code/pull/1731) [`0b790cd`](https://github.com/MoonshotAI/kimi-code/commit/0b790cdc056475593abd572f657d010504caf752) Thanks [@sailist](https://github.com/sailist)! - web: Allow attaching any file type in chat; files the model cannot consume inline (documents, SVG images, archives, …) are uploaded to the server and given to the model as a file path it can read on demand.

### Patch Changes

- [#1746](https://github.com/MoonshotAI/kimi-code/pull/1746) [`918c135`](https://github.com/MoonshotAI/kimi-code/commit/918c1354d9ff4a7dc66a02ede3a504d19e1f53d1) Thanks [@RealKai42](https://github.com/RealKai42)! - Honor adaptive_thinking = false on Anthropic-compatible models by limiting thinking efforts to the legacy budget set and omitting the effort parameter from requests.

- [#1746](https://github.com/MoonshotAI/kimi-code/pull/1746) [`918c135`](https://github.com/MoonshotAI/kimi-code/commit/918c1354d9ff4a7dc66a02ede3a504d19e1f53d1) Thanks [@RealKai42](https://github.com/RealKai42)! - Apply official Anthropic effort profiles and a 128k output fallback for unknown models. Preserve compatible-provider thinking history across session resumes and model switches, normalize incomplete stream events, and warn on unlisted efforts.

- [#1746](https://github.com/MoonshotAI/kimi-code/pull/1746) [`918c135`](https://github.com/MoonshotAI/kimi-code/commit/918c1354d9ff4a7dc66a02ede3a504d19e1f53d1) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix custom-named models on Anthropic-compatible providers starting new sessions with thinking effort off instead of the model default, and not showing the thinking control in ACP clients.

- [#1757](https://github.com/MoonshotAI/kimi-code/pull/1757) [`f0c8a10`](https://github.com/MoonshotAI/kimi-code/commit/f0c8a103c620b4a66761c0f34c1a8cc7ece9b86c) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the diagnostic log missing the actual error when the CLI exits unexpectedly.

- [#1731](https://github.com/MoonshotAI/kimi-code/pull/1731) [`0b790cd`](https://github.com/MoonshotAI/kimi-code/commit/0b790cdc056475593abd572f657d010504caf752) Thanks [@sailist](https://github.com/sailist)! - Fix the Content-Security-Policy on non-loopback server binds blocking the web UI's theme bootstrap script and bundled fonts, and tighten the policy with explicit form-action, base-uri, and frame-ancestors directives.

- [#1758](https://github.com/MoonshotAI/kimi-code/pull/1758) [`1d7c205`](https://github.com/MoonshotAI/kimi-code/commit/1d7c205e8397983d3d79e59704db3f67a0c72937) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix the CLI exiting unexpectedly when reading an image from the clipboard fails; it now falls back to pasting text.

- [#1753](https://github.com/MoonshotAI/kimi-code/pull/1753) [`d8ddabb`](https://github.com/MoonshotAI/kimi-code/commit/d8ddabb605c1f6fdcfa9fade8cc09b5f8c93651f) Thanks [@sailist](https://github.com/sailist)! - Fix the web server bearer-token check being bypassed by percent-encoded API paths (e.g. `/%61pi/v1/…`), which allowed unauthenticated access to every API route.

- [#1758](https://github.com/MoonshotAI/kimi-code/pull/1758) [`1d7c205`](https://github.com/MoonshotAI/kimi-code/commit/1d7c205e8397983d3d79e59704db3f67a0c72937) Thanks [@RealKai42](https://github.com/RealKai42)! - Report crash telemetry for unhandled promise rejections, so exits they cause are no longer invisible.

- [#1753](https://github.com/MoonshotAI/kimi-code/pull/1753) [`d8ddabb`](https://github.com/MoonshotAI/kimi-code/commit/d8ddabb605c1f6fdcfa9fade8cc09b5f8c93651f) Thanks [@sailist](https://github.com/sailist)! - Fix the session filesystem API following symlinks that point outside the workspace, which allowed reading, listing, creating, and downloading host files beyond the session directory through a planted symlink.

- [#1753](https://github.com/MoonshotAI/kimi-code/pull/1753) [`d8ddabb`](https://github.com/MoonshotAI/kimi-code/commit/d8ddabb605c1f6fdcfa9fade8cc09b5f8c93651f) Thanks [@sailist](https://github.com/sailist)! - Fix sessions failing to be created when the workspace directory is given through a symlink, which the v2 engine rejected as "not a directory".

- [#1754](https://github.com/MoonshotAI/kimi-code/pull/1754) [`1186686`](https://github.com/MoonshotAI/kimi-code/commit/11866865544b8ec88330372b8582e97a35113308) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix completed background subagents losing their final output after a session reload, and retry the output backfill when a transient fetch failure occurs.

- [#1755](https://github.com/MoonshotAI/kimi-code/pull/1755) [`4f99114`](https://github.com/MoonshotAI/kimi-code/commit/4f99114342da11ebf7a403e3af6e0cf2c8cca431) Thanks [@kermanx](https://github.com/kermanx)! - Move the server's v1 wire schema definitions into the engine domains and the server package, removing the shared schema package from the v2 server stack with no behavior change.

- [#1731](https://github.com/MoonshotAI/kimi-code/pull/1731) [`0b790cd`](https://github.com/MoonshotAI/kimi-code/commit/0b790cdc056475593abd572f657d010504caf752) Thanks [@sailist](https://github.com/sailist)! - web: Show every attachment a user sends — files, images, and videos — as chips in the message bubble, and let files be attached by dropping them anywhere in the window.

- [#1744](https://github.com/MoonshotAI/kimi-code/pull/1744) [`b89d385`](https://github.com/MoonshotAI/kimi-code/commit/b89d385fa56915f067d656160086bc3c3126f8a3) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix Enter not confirming modal confirmation dialogs in dev builds, and keep the dialog open with a loading state until the confirmed action (such as archiving a session) completes.

- [#1756](https://github.com/MoonshotAI/kimi-code/pull/1756) [`e885aec`](https://github.com/MoonshotAI/kimi-code/commit/e885aec7ffa9ee62d122908b68837c5e010d5d04) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Show full diagnostics for model request failures — a semantic title, the provider's raw message, and expandable details (error code, HTTP status, request ID) with copy support — instead of a bare "Connection error" toast.

- [#1751](https://github.com/MoonshotAI/kimi-code/pull/1751) [`df75a0f`](https://github.com/MoonshotAI/kimi-code/commit/df75a0f5c2f2e2dd3291c8adaba96a832ee1f179) Thanks [@kermanx](https://github.com/kermanx)! - web: Keep session activity indicators in sync with agent work, prevent duplicate streamed content after session activation races or LLM retries, and flush durable session events promptly.

- [#1754](https://github.com/MoonshotAI/kimi-code/pull/1754) [`1186686`](https://github.com/MoonshotAI/kimi-code/commit/11866865544b8ec88330372b8582e97a35113308) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix a background subagent showing up as two identical rows in the agents dock panel during streaming.

## 0.24.2

### Patch Changes

- [#1704](https://github.com/MoonshotAI/kimi-code/pull/1704) [`38a2363`](https://github.com/MoonshotAI/kimi-code/commit/38a2363a006d8ed32ff6100ccff2dc7d1a70b2b0) Thanks [@sailist](https://github.com/sailist)! - Align the print-mode run lifecycle across engines: `print_background_mode` and `print_max_turns` now take effect for `kimi -p` on the experimental engine, with the same exit / drain / steer semantics and defaults as the default engine, and `kimi -p "/goal ..."` now stays alive until the goal reaches a terminal state instead of exiting after the first turn.

- [#1704](https://github.com/MoonshotAI/kimi-code/pull/1704) [`38a2363`](https://github.com/MoonshotAI/kimi-code/commit/38a2363a006d8ed32ff6100ccff2dc7d1a70b2b0) Thanks [@sailist](https://github.com/sailist)! - Align the subagent timeout across engines: a fixed 2-hour default, overridable with `[subagent] timeout_ms` in config.toml or the KIMI_SUBAGENT_TIMEOUT_MS environment variable.

- [#1727](https://github.com/MoonshotAI/kimi-code/pull/1727) [`286d3e7`](https://github.com/MoonshotAI/kimi-code/commit/286d3e7aca40a778cc4136eb377e14f14c70141c) Thanks [@liruifengv](https://github.com/liruifengv)! - Add a builtin `check-kimi-code-docs` skill that answers Kimi Code product questions (CLI usage, configuration, membership, error codes) against the official documentation with source links. It triggers automatically on product questions, or run `/check-kimi-code-docs`.

- [#1707](https://github.com/MoonshotAI/kimi-code/pull/1707) [`8490c3e`](https://github.com/MoonshotAI/kimi-code/commit/8490c3e36b6a6cc3ba5c0f15d93b87347ce23878) Thanks [@sailist](https://github.com/sailist)! - Add the number of messages dropped during compaction retries to the session wire log's LLM request traces.

- [#1740](https://github.com/MoonshotAI/kimi-code/pull/1740) [`a74ab44`](https://github.com/MoonshotAI/kimi-code/commit/a74ab44ac7d5656e2dd9cf93b8e484936b05a0c8) Thanks [@sailist](https://github.com/sailist)! - Increase the default per-step LLM retry budget from 3 to 10 attempts, so transient provider failures (429 / overload) are retried with exponential backoff for a few minutes before the turn fails. Tune with `loop_control.max_retries_per_step` in config.toml.

- [#1707](https://github.com/MoonshotAI/kimi-code/pull/1707) [`8490c3e`](https://github.com/MoonshotAI/kimi-code/commit/8490c3e36b6a6cc3ba5c0f15d93b87347ce23878) Thanks [@sailist](https://github.com/sailist)! - Rename the dynamic tool loading model capability from `select_tools` to `dynamically_loaded_tools`, matching the model catalog vocabulary; the `select_tools` tool and the `tool-select` flag are unchanged.

- [#1698](https://github.com/MoonshotAI/kimi-code/pull/1698) [`722694a`](https://github.com/MoonshotAI/kimi-code/commit/722694adf99c53dc608d417ea6d8c90a5712c33f) Thanks [@chengluyu](https://github.com/chengluyu)! - Enforce goal wall-clock budgets while model or tool work is still running.

- [#1730](https://github.com/MoonshotAI/kimi-code/pull/1730) [`72f425e`](https://github.com/MoonshotAI/kimi-code/commit/72f425e18d0264010e1442af67ee8d9acf5f0659) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix tool call id collisions across turns for Gemini-protocol models, which merged separate swarm runs into a single card in the web UI.

- [#1695](https://github.com/MoonshotAI/kimi-code/pull/1695) [`5c0f17c`](https://github.com/MoonshotAI/kimi-code/commit/5c0f17cfcf99c27eb697be11ae9b61243d993e4a) Thanks [@chengluyu](https://github.com/chengluyu)! - Preserve active goal elapsed time across crash recovery.

- [#1743](https://github.com/MoonshotAI/kimi-code/pull/1743) [`481b28b`](https://github.com/MoonshotAI/kimi-code/commit/481b28b8f4d527c43c640c4d742c52aa006c3bb0) Thanks [@chengluyu](https://github.com/chengluyu)! - Correct the guidance text shown when a goal cannot be paused or resumed.

- [#1692](https://github.com/MoonshotAI/kimi-code/pull/1692) [`e53cd79`](https://github.com/MoonshotAI/kimi-code/commit/e53cd799572db6b2c73f6938703d586b83013cec) Thanks [@chengluyu](https://github.com/chengluyu)! - Allow goals to use every configured turn before the turn budget stops further work.

- [#1719](https://github.com/MoonshotAI/kimi-code/pull/1719) [`b24a347`](https://github.com/MoonshotAI/kimi-code/commit/b24a347e20a3efa7bba948316784a76439ed7cf5) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Restore the AgentSwarm member list after a page refresh on the v2 backend.

- [#1704](https://github.com/MoonshotAI/kimi-code/pull/1704) [`38a2363`](https://github.com/MoonshotAI/kimi-code/commit/38a2363a006d8ed32ff6100ccff2dc7d1a70b2b0) Thanks [@sailist](https://github.com/sailist)! - Fix sessions created by newer builds failing to open in older CLI builds on the same machine; new sessions are written in a compatible layout, and existing sessions are healed on first open.

- [#1708](https://github.com/MoonshotAI/kimi-code/pull/1708) [`ddfdfb0`](https://github.com/MoonshotAI/kimi-code/commit/ddfdfb0b09b59d95888eca7e9ddb7bb63be5e204) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix sub-agent completions being signaled as session turn completions, which fired premature completion notifications, sounds, and unread markers while the main turn was still running.

- [#1714](https://github.com/MoonshotAI/kimi-code/pull/1714) [`20b6972`](https://github.com/MoonshotAI/kimi-code/commit/20b69724aafc8fb0b56a414988eb762a8b8a3ed1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix code block copy buttons when the web UI is served over plain HTTP.

- [#1643](https://github.com/MoonshotAI/kimi-code/pull/1643) [`d8d4e8c`](https://github.com/MoonshotAI/kimi-code/commit/d8d4e8ceb55d7a5cae7ce9b579996c9ff5601914) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Prevent long streaming responses from stalling after a tab is backgrounded.

- [#1715](https://github.com/MoonshotAI/kimi-code/pull/1715) [`de493ae`](https://github.com/MoonshotAI/kimi-code/commit/de493aeec973623bc0e258d6598f6d9215693a5f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Use an upward chevron for the expand button on minimized plan review and question cards so the icon matches the direction the cards open.

- [#1641](https://github.com/MoonshotAI/kimi-code/pull/1641) [`b6ae0a1`](https://github.com/MoonshotAI/kimi-code/commit/b6ae0a1054635fc71efde61dafa03da8a8b0c4c8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Show session list loading failures without discarding sessions that are still available.

- [#1719](https://github.com/MoonshotAI/kimi-code/pull/1719) [`b24a347`](https://github.com/MoonshotAI/kimi-code/commit/b24a347e20a3efa7bba948316784a76439ed7cf5) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Expand the AgentSwarm card by default while its subagents are still running.

- [#1693](https://github.com/MoonshotAI/kimi-code/pull/1693) [`7de218a`](https://github.com/MoonshotAI/kimi-code/commit/7de218a909d8f3e676ea3c160834090c9f19ca54) Thanks [@chengluyu](https://github.com/chengluyu)! - web: Resume paused goals when you select Resume.

- [#1700](https://github.com/MoonshotAI/kimi-code/pull/1700) [`3107f96`](https://github.com/MoonshotAI/kimi-code/commit/3107f963a532de88d0affd0a08c60749455c5013) Thanks [@chengluyu](https://github.com/chengluyu)! - Prevent late activity from replaced goals from changing or consuming the budget of replacement goals.

- [#1459](https://github.com/MoonshotAI/kimi-code/pull/1459) [`6eb8e13`](https://github.com/MoonshotAI/kimi-code/commit/6eb8e13417f28a553b4183f113e5b96eb31e4211) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix mobile safe-area handling, including the composer floating above the on-screen keyboard on iOS, doubled landscape insets, the PWA top bar under the notch, and toasts overlapping the composer as it grows.

- [#1696](https://github.com/MoonshotAI/kimi-code/pull/1696) [`b781e8c`](https://github.com/MoonshotAI/kimi-code/commit/b781e8cbcfac2cd0e73e3b1b79fa3386c632fa5b) Thanks [@chengluyu](https://github.com/chengluyu)! - Preserve final status messages when automatic goal continuations reach a budget or report a blocker.

- [#1722](https://github.com/MoonshotAI/kimi-code/pull/1722) [`3703d03`](https://github.com/MoonshotAI/kimi-code/commit/3703d0346e79e42f18b5097f5606e6ef7b0ff2dd) Thanks [@sailist](https://github.com/sailist)! - In print mode (`kimi -p`), keep the run alive by default while background tasks are pending and feed each completion back to the main agent as a new turn, with an effectively unbounded wait ceiling and turn cap and a 72-hour subagent timeout. Set `print_background_mode = "exit"` (or `"drain"`) to restore the previous exit-after-one-turn behavior.

- [#1737](https://github.com/MoonshotAI/kimi-code/pull/1737) [`5d6ff02`](https://github.com/MoonshotAI/kimi-code/commit/5d6ff022b1a3732cf0b12d1a87497870def52c0c) Thanks [@sailist](https://github.com/sailist)! - In print mode (`kimi -p`), background Bash tasks and subagents no longer have a timeout by default — they run until they finish or the model stops them, and a foreground Bash command that times out is moved to the background without a new deadline. Interactive defaults are unchanged; tune per mode with `bash_task_timeout_s` under `[background]` or `timeout_ms` under `[subagent]` (`0` = no timeout).

- [#1697](https://github.com/MoonshotAI/kimi-code/pull/1697) [`2bf009f`](https://github.com/MoonshotAI/kimi-code/commit/2bf009fe27d1b0259e90f285e94264a8bf6b5832) Thanks [@chengluyu](https://github.com/chengluyu)! - Reject subagent goal requests consistently instead of starting goals they cannot finish.

- [#1711](https://github.com/MoonshotAI/kimi-code/pull/1711) [`9eff230`](https://github.com/MoonshotAI/kimi-code/commit/9eff230f976c6bd8cc757678293276d8dec013d8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Log failed requests, WebSocket auth rejections, shutdowns, and key operations (abort, cancel, approvals, config changes) in the web UI server so daemon problems can be diagnosed from its logs.

- [#1704](https://github.com/MoonshotAI/kimi-code/pull/1704) [`38a2363`](https://github.com/MoonshotAI/kimi-code/commit/38a2363a006d8ed32ff6100ccff2dc7d1a70b2b0) Thanks [@sailist](https://github.com/sailist)! - Fix `kimi server` reporting the internal server package version instead of the CLI version in its metadata; the web UI settings now show the CLI version.

- [#1741](https://github.com/MoonshotAI/kimi-code/pull/1741) [`8a3f1ff`](https://github.com/MoonshotAI/kimi-code/commit/8a3f1ffa6fbd7855fd0b10d96587afc6b690ebe3) Thanks [@chengluyu](https://github.com/chengluyu)! - web: Fix the session title not being generated when the first message is a skill slash command.

- [#1694](https://github.com/MoonshotAI/kimi-code/pull/1694) [`513f374`](https://github.com/MoonshotAI/kimi-code/commit/513f374aa08bd86b428f62697c1ca12594d533e9) Thanks [@chengluyu](https://github.com/chengluyu)! - Reject malformed persisted goal records during session recovery.

- [#1704](https://github.com/MoonshotAI/kimi-code/pull/1704) [`38a2363`](https://github.com/MoonshotAI/kimi-code/commit/38a2363a006d8ed32ff6100ccff2dc7d1a70b2b0) Thanks [@sailist](https://github.com/sailist)! - web: Show each message's actual send time in chat history after reloading a session, instead of the session creation time.

- [#1711](https://github.com/MoonshotAI/kimi-code/pull/1711) [`9eff230`](https://github.com/MoonshotAI/kimi-code/commit/9eff230f976c6bd8cc757678293276d8dec013d8) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Surface server error details when actions such as stopping a session, archiving, or toggling modes fail, instead of failing silently, and log every operation failure to the console and the exported web log.

- [#1701](https://github.com/MoonshotAI/kimi-code/pull/1701) [`07c3632`](https://github.com/MoonshotAI/kimi-code/commit/07c3632415fa77972c49c39d7171ee5a4790bd01) Thanks [@sailist](https://github.com/sailist)! - Keep the workspace catalog complete and durable: creating a session registers its directory as a workspace, the server backfills missing workspaces from session history at startup, and a removed workspace no longer reappears after a restart.

## 0.24.1

### Patch Changes

- [#1678](https://github.com/MoonshotAI/kimi-code/pull/1678) [`ec1c974`](https://github.com/MoonshotAI/kimi-code/commit/ec1c9748c816d152bf06af2456e82ac35786bba9) Thanks [@chengluyu](https://github.com/chengluyu)! - Preserve goal completion summaries and show untyped LLM errors without an internal error-code prefix in step interruption events.

- [#1688](https://github.com/MoonshotAI/kimi-code/pull/1688) [`94c0ef8`](https://github.com/MoonshotAI/kimi-code/commit/94c0ef89d29ea8532be02828201328fa1281273c) Thanks [@sailist](https://github.com/sailist)! - Fix built-in tools being unavailable when the model provider becomes ready after the session starts.

- [#1684](https://github.com/MoonshotAI/kimi-code/pull/1684) [`e417ee7`](https://github.com/MoonshotAI/kimi-code/commit/e417ee7c2c282f00113dc0e4f4514ca5018b76c9) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Kimi sessions getting stuck when preserved-thinking history contains an empty reasoning step.

- [#1673](https://github.com/MoonshotAI/kimi-code/pull/1673) [`0f64b4d`](https://github.com/MoonshotAI/kimi-code/commit/0f64b4dcc4f2d295d0039b176d96d8003cb49991) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Align thinking-level handling with the CLI: submit the selected level verbatim instead of silently downgrading it, pin the model's catalog default when nothing was chosen, pre-select the target model's default on model switches, and persist explicit picks as the daemon-wide default so new sessions inherit them.

- [#1689](https://github.com/MoonshotAI/kimi-code/pull/1689) [`ab22a2a`](https://github.com/MoonshotAI/kimi-code/commit/ab22a2adf0ca17cbb94f1abdab334ebc58814e8d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Show just the level name (e.g. Max) in the model pill instead of "thinking: max".

- [#1625](https://github.com/MoonshotAI/kimi-code/pull/1625) [`d158e0a`](https://github.com/MoonshotAI/kimi-code/commit/d158e0a7ac4e432046d56787263dd2dbac40285e) Thanks [@RealKai42](https://github.com/RealKai42)! - Fix Thinking effort routing so non-Kimi providers preserve configured values for upstream validation, while Kimi models validate runtime selections, fall back safely during model resolution, and synchronize the effective effort back to clients.

## 0.24.0

### Minor Changes

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Add v2 session export support for packaging diagnostic zip archives.

- [#1591](https://github.com/MoonshotAI/kimi-code/pull/1591) [`83e1753`](https://github.com/MoonshotAI/kimi-code/commit/83e175399f4dc3dfc3bb478543ff5897a24dfa3d) Thanks [@liruifengv](https://github.com/liruifengv)! - Move foreground Bash commands that hit their timeout to the background instead of killing them, so long-running commands survive the timeout and report back on completion. Set `bash_auto_background_on_timeout = false` under `[background]` in config.toml to restore the kill-on-timeout behavior.

- [#1617](https://github.com/MoonshotAI/kimi-code/pull/1617) [`4ec2e7f`](https://github.com/MoonshotAI/kimi-code/commit/4ec2e7fab14ab89cddf77821082c3ff4911f737b) Thanks [@sailist](https://github.com/sailist)! - Run the local server (`kimi server run` / `kimi web`) on the agent-core-v2 engine by default — the `KIMI_CODE_EXPERIMENTAL_FLAG` opt-in is no longer needed, and the legacy v1 server package has been removed.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Port progressive tool disclosure to the new agent engine: MCP tool schemas stay out of the top-level tool list, and the model loads them by name on demand through the announcements plus the select_tools tool, keeping the prompt cache stable. Off by default; set KIMI_CODE_EXPERIMENTAL_TOOL_SELECT=1 to enable.

- [#1646](https://github.com/MoonshotAI/kimi-code/pull/1646) [`5eb6217`](https://github.com/MoonshotAI/kimi-code/commit/5eb62178b3b67d8659788bdf91132469f6588653) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add session diagnostic export to download a session and bounded metadata-only troubleshooting logs as a ZIP. Run `/export` or pick Export session from a session's more menu. Web downloads are limited to 64 MiB.

### Patch Changes

- [#1638](https://github.com/MoonshotAI/kimi-code/pull/1638) [`7c889f3`](https://github.com/MoonshotAI/kimi-code/commit/7c889f3a960482cc9382203bda55d972b6fb6acd) Thanks [@RealKai42](https://github.com/RealKai42)! - In auto permission mode, plan exits are now marked as auto-approved (not user-reviewed) in both the tool result and the transcript, so the agent no longer treats automatic plan approval as a user signal to start executing.

- [#1598](https://github.com/MoonshotAI/kimi-code/pull/1598) [`4feca6b`](https://github.com/MoonshotAI/kimi-code/commit/4feca6b0738ee0120ab8bea04604b8f467a72e48) Thanks [@kermanx](https://github.com/kermanx)! - web: Recover transient subagent rate limits without surfacing them as session errors.

- [#1635](https://github.com/MoonshotAI/kimi-code/pull/1635) [`e49b3b8`](https://github.com/MoonshotAI/kimi-code/commit/e49b3b877750ba5ca0ea80e154549d5b53455575) Thanks [@sailist](https://github.com/sailist)! - Request task-owned work to stop on session close, honoring `background.keep_alive_on_exit` for independent processes and `background.kill_grace_period_ms` before attempting force-stop.

- [#1629](https://github.com/MoonshotAI/kimi-code/pull/1629) [`0527ca2`](https://github.com/MoonshotAI/kimi-code/commit/0527ca2267f8cf355d0c158953f3dbfc0c9692ac) Thanks [@sailist](https://github.com/sailist)! - Fix session fork losing everything except the conversation log: forked sessions now carry over media attachments, plan files, background task output, and cron tasks, and a failed fork no longer leaves a broken half-copy behind.

- [#1627](https://github.com/MoonshotAI/kimi-code/pull/1627) [`28e9dd4`](https://github.com/MoonshotAI/kimi-code/commit/28e9dd4d627f01143b715976cb071e7d16cd2001) Thanks [@chengluyu](https://github.com/chengluyu)! - web: Continue blocked goals after the user resumes them from the goal controls.

- [#1631](https://github.com/MoonshotAI/kimi-code/pull/1631) [`2d874fb`](https://github.com/MoonshotAI/kimi-code/commit/2d874fbd73eb511e4ef4c8d4c88bd47e429580b2) Thanks [@sailist](https://github.com/sailist)! - Fix a race where a heartbeat write in flight during server shutdown could recreate the instance file right after it was removed.

- [#1663](https://github.com/MoonshotAI/kimi-code/pull/1663) [`1294a0e`](https://github.com/MoonshotAI/kimi-code/commit/1294a0e1ad739151573163505f9c58afb2d543e4) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix OAuth login hanging after browser authorization when the provider configuration changes during sign-in.

- [#1657](https://github.com/MoonshotAI/kimi-code/pull/1657) [`32a89c3`](https://github.com/MoonshotAI/kimi-code/commit/32a89c36432f9aea452a697734102a7956e42e92) Thanks [@RealKai42](https://github.com/RealKai42)! - Prevent oversized image reads from poisoning sessions and recover existing request-too-large failures by removing unsafe media from provider requests.

- [#1635](https://github.com/MoonshotAI/kimi-code/pull/1635) [`e49b3b8`](https://github.com/MoonshotAI/kimi-code/commit/e49b3b877750ba5ca0ea80e154549d5b53455575) Thanks [@sailist](https://github.com/sailist)! - Store background task records per agent again, so tasks written by older versions are found on resume and one agent's restore no longer marks another agent's tasks as lost.

- [#1632](https://github.com/MoonshotAI/kimi-code/pull/1632) [`a4aae87`](https://github.com/MoonshotAI/kimi-code/commit/a4aae87cd9a240d3567601ed1a9aefaab540b075) Thanks [@sailist](https://github.com/sailist)! - Fix providers without a configured base_url being rejected: anthropic/openai and other protocol providers now fall back to their official default endpoints again, as before.

- [#1588](https://github.com/MoonshotAI/kimi-code/pull/1588) [`2061590`](https://github.com/MoonshotAI/kimi-code/commit/20615902c2c3776d17c6c334cedec1c8723222b1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix pasted media being dropped from /skill and plugin command arguments.

- [#1588](https://github.com/MoonshotAI/kimi-code/pull/1588) [`2061590`](https://github.com/MoonshotAI/kimi-code/commit/20615902c2c3776d17c6c334cedec1c8723222b1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix pasted images being dropped when steering with Ctrl-S.

- [#1629](https://github.com/MoonshotAI/kimi-code/pull/1629) [`0527ca2`](https://github.com/MoonshotAI/kimi-code/commit/0527ca2267f8cf355d0c158953f3dbfc0c9692ac) Thanks [@sailist](https://github.com/sailist)! - Fix the v2 engine never activating tool-call deduplication: identical tool calls issued in the same step no longer execute multiple times, and repeated identical calls across steps receive escalating reminders again.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix a race in the experimental v2 config service that could drop a just-written setting from the config response.

- [#1614](https://github.com/MoonshotAI/kimi-code/pull/1614) [`3c0e368`](https://github.com/MoonshotAI/kimi-code/commit/3c0e368cbdfebff9632cffca3b18365615a146b8) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix a server crash when the first goal-mode prompt is submitted while the v2 agent is still starting.

- [#1631](https://github.com/MoonshotAI/kimi-code/pull/1631) [`2d874fb`](https://github.com/MoonshotAI/kimi-code/commit/2d874fbd73eb511e4ef4c8d4c88bd47e429580b2) Thanks [@sailist](https://github.com/sailist)! - Surface the provider's actual rejection message instead of a misleading re-login prompt when an OAuth-managed model keeps returning 401 after a token refresh.

- [#1631](https://github.com/MoonshotAI/kimi-code/pull/1631) [`2d874fb`](https://github.com/MoonshotAI/kimi-code/commit/2d874fbd73eb511e4ef4c8d4c88bd47e429580b2) Thanks [@sailist](https://github.com/sailist)! - Rewrite repeated-tool-call reminders to redirect the agent toward a different action instead of prohibiting the call, and treat a dismissed question prompt as no answer rather than the recommended option.

- [#1636](https://github.com/MoonshotAI/kimi-code/pull/1636) [`8027fe2`](https://github.com/MoonshotAI/kimi-code/commit/8027fe291b03fbfce6dc60aa06f8699ad0976ec5) Thanks [@sailist](https://github.com/sailist)! - Make file tools able to reach skill directories outside the working directory in the v2 engine (experimental), and honor --skillsDir in v2 print mode and the server's skillDirs option.

- [#1630](https://github.com/MoonshotAI/kimi-code/pull/1630) [`0303b82`](https://github.com/MoonshotAI/kimi-code/commit/0303b82c3e691836163ecf906febfb6324c81d74) Thanks [@sailist](https://github.com/sailist)! - Fix ReadMediaFile results losing their image rendering after a session reload or resume on the v2 server backend.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix a storage race in the experimental v2 engine that could fail value reads when writes overlap with compaction.

- [#1601](https://github.com/MoonshotAI/kimi-code/pull/1601) [`dc309a7`](https://github.com/MoonshotAI/kimi-code/commit/dc309a7dfb38b6ef885b8ae80be51b49f8486207) Thanks [@kermanx](https://github.com/kermanx)! - web: Fix the context usage indicator dropping to 0 when a session is reopened or the session list reloads (e.g. after a sidebar search) — the cached live usage is now kept instead of the session record's all-zero placeholder.

- [#1620](https://github.com/MoonshotAI/kimi-code/pull/1620) [`e91a616`](https://github.com/MoonshotAI/kimi-code/commit/e91a616f2196ab9ffc69b3fcc0f2015398d86bd4) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix duplicate user message bubbles after a session snapshot resync.

- [#1672](https://github.com/MoonshotAI/kimi-code/pull/1672) [`88629ba`](https://github.com/MoonshotAI/kimi-code/commit/88629bac3add2a8a17ae8288ee4edbdc9313d55a) Thanks [@yicun](https://github.com/yicun)! - web: Fix uploaded and persisted images failing to display on non-loopback server connections.

- [#1609](https://github.com/MoonshotAI/kimi-code/pull/1609) [`e223549`](https://github.com/MoonshotAI/kimi-code/commit/e223549a79c80e442850947c0cf60d58b2d18667) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix a running multi-step turn rendering a duplicated wall of text after the page reconnects or refreshes mid-turn.

- [#1611](https://github.com/MoonshotAI/kimi-code/pull/1611) [`32cbd0c`](https://github.com/MoonshotAI/kimi-code/commit/32cbd0cf6109f4f3f124e6e4ee7c4c87fa344247) Thanks [@chengluyu](https://github.com/chengluyu)! - web: Fix the workspace picker menu sizing too narrowly for its content.

- [#1635](https://github.com/MoonshotAI/kimi-code/pull/1635) [`e49b3b8`](https://github.com/MoonshotAI/kimi-code/commit/e49b3b877750ba5ca0ea80e154549d5b53455575) Thanks [@sailist](https://github.com/sailist)! - Fix possible record loss when resuming sessions whose wire log needs migration, and reject session logs missing the version envelope instead of silently misreading them.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix MCP tools being unavailable on the first turn after session startup.

- [#1580](https://github.com/MoonshotAI/kimi-code/pull/1580) [`83370f1`](https://github.com/MoonshotAI/kimi-code/commit/83370f17ef38770561a421e3b3a15f6244219aa5) Thanks [@wszqkzqk](https://github.com/wszqkzqk)! - Fix bash auto-detection on Windows failing when git comes from a native MSYS2 toolchain (ucrt64/clang64/clangarm64).

- [#1676](https://github.com/MoonshotAI/kimi-code/pull/1676) [`d1820ff`](https://github.com/MoonshotAI/kimi-code/commit/d1820ff0f853689e84b3e9d4c482532c481eb9bd) Thanks [@RealKai42](https://github.com/RealKai42)! - Preserve empty model reasoning blocks across providers so multi-step tool calls can continue.

- [#1669](https://github.com/MoonshotAI/kimi-code/pull/1669) [`490303d`](https://github.com/MoonshotAI/kimi-code/commit/490303db16ed374eae20572e4c6f9880db911547) Thanks [@chengluyu](https://github.com/chengluyu)! - web: Refine goal mode controls with animated strip interactions, budget-aware progress, and design-system cancellation confirmation.

- [#1597](https://github.com/MoonshotAI/kimi-code/pull/1597) [`d601847`](https://github.com/MoonshotAI/kimi-code/commit/d601847f22366b041d949d7c9f7857471be8970c) Thanks [@7Sageer](https://github.com/7Sageer)! - Send the kimi-code-cli User-Agent on provider registry (api.json) and model catalog fetches, so registries can identify the client version.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Fix approval and question prompts not appearing in real time for web clients connected to the v2 server; they previously only showed up after a page refresh.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Log a warning when a skill fails to parse instead of silently dropping it, and fix the skill catalog so scanned skill roots and policy-skipped skills are actually reported.

- [#1589](https://github.com/MoonshotAI/kimi-code/pull/1589) [`f338fcd`](https://github.com/MoonshotAI/kimi-code/commit/f338fcdac4fa8d4235c44310953e5d512f6549fb) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the AgentSwarm member list disappearing after a page refresh while subagents are still running.

- [#1591](https://github.com/MoonshotAI/kimi-code/pull/1591) [`83e1753`](https://github.com/MoonshotAI/kimi-code/commit/83e175399f4dc3dfc3bb478543ff5897a24dfa3d) Thanks [@liruifengv](https://github.com/liruifengv)! - Optimize the TaskOutput tool prompts to discourage blocking waits on background tasks.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Enforce a typed registry for v2 engine telemetry events and redact URLs, tokens, and file paths from outgoing telemetry properties.

- [#1624](https://github.com/MoonshotAI/kimi-code/pull/1624) [`3215129`](https://github.com/MoonshotAI/kimi-code/commit/321512986099037acb4b2677d4455db316d27b50) Thanks [@kermanx](https://github.com/kermanx)! - Fix the experimental v2 engine crashing when the first prompt is sent right after a new conversation is created (for example sending /goal on the web's new-conversation page): agent creation now joins the in-flight bootstrap instead of failing, and the v2 agent lifecycle is split into focused existence, sub-agent, and session MCP domains.

- [#1637](https://github.com/MoonshotAI/kimi-code/pull/1637) [`0e0a6e9`](https://github.com/MoonshotAI/kimi-code/commit/0e0a6e9a5170c28c5e6809c1b2cf6d6f8904de73) Thanks [@sailist](https://github.com/sailist)! - Support caller-supplied MCP server configs on session create in the v2 engine (experimental), merged over the file config and under plugin servers.

- [#1626](https://github.com/MoonshotAI/kimi-code/pull/1626) [`1c85f94`](https://github.com/MoonshotAI/kimi-code/commit/1c85f94472ead2746ad6860ec0e09f4384dd95ec) Thanks [@sailist](https://github.com/sailist)! - v2 engine: expose the prompt scheduler over /api/v2 for native clients, and add an experimental fault-injection service (KIMI_CODE_EXPERIMENTAL_FAULT_INJECTION) that arms a one-shot provider failure so the media-degraded / media-stripped recovery resends can be exercised end-to-end.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Introduce a graded error taxonomy for the v2 engine's filesystem, storage, and wire layers, translating raw OS and parse failures into specific error codes instead of generic internal errors.

- [#1626](https://github.com/MoonshotAI/kimi-code/pull/1626) [`1c85f94`](https://github.com/MoonshotAI/kimi-code/commit/1c85f94472ead2746ad6860ec0e09f4384dd95ec) Thanks [@sailist](https://github.com/sailist)! - v2 engine: block unsupported image formats (AVIF, HEIC, BMP, TIFF, ICO) at every ingestion point so they can no longer poison session history, and auto-recover provider image-format rejections with a media-stripped resend.

- [#1626](https://github.com/MoonshotAI/kimi-code/pull/1626) [`1c85f94`](https://github.com/MoonshotAI/kimi-code/commit/1c85f94472ead2746ad6860ec0e09f4384dd95ec) Thanks [@sailist](https://github.com/sailist)! - v2 engine: recover image-heavy sessions from provider request-size rejections (HTTP 413) by resending with older media degraded to text markers, re-encode oversized WebP images instead of passing them through, and keep downscaled PNGs readable by switching to JPEG below 1000px.

- [#1613](https://github.com/MoonshotAI/kimi-code/pull/1613) [`b2daa40`](https://github.com/MoonshotAI/kimi-code/commit/b2daa405f075cb6847c0a313809b1bcac750b611) Thanks [@7Sageer](https://github.com/7Sageer)! - Support the `services.moonshot_search` api-key config for WebSearch in the v2 engine, matching v1: the tool is now available without an OAuth login, and explicit config takes precedence over the OAuth-derived provider.

- [#1590](https://github.com/MoonshotAI/kimi-code/pull/1590) [`8a4ee05`](https://github.com/MoonshotAI/kimi-code/commit/8a4ee05951ebe4f804fd1fb0989aaf44b3b7a3ed) Thanks [@sailist](https://github.com/sailist)! - Fix bash auto-detection on Windows in the experimental v2 engine when git comes from a native MSYS2 toolchain (ucrt64/clang64/clangarm64).

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Send the CLI identity headers (User-Agent and device identity) with outbound requests from the experimental v2 server, matching direct CLI runs.

- [#1593](https://github.com/MoonshotAI/kimi-code/pull/1593) [`2185237`](https://github.com/MoonshotAI/kimi-code/commit/2185237c2f5c5fb3cc6b44c01ac158c6e2b81fe6) Thanks [@kermanx](https://github.com/kermanx)! - Declare v2 engine wire op payloads with required zod schemas and derive their types from the schemas, with ops declared on their models and every op type registered for replay classification.

- [#1441](https://github.com/MoonshotAI/kimi-code/pull/1441) [`ceb158d`](https://github.com/MoonshotAI/kimi-code/commit/ceb158dc54586f254819edbc83c27e21dca1ecf6) Thanks [@sailist](https://github.com/sailist)! - Keep sessions from the new agent engine compatible with existing transcript replay.

- [#1592](https://github.com/MoonshotAI/kimi-code/pull/1592) [`924d5c9`](https://github.com/MoonshotAI/kimi-code/commit/924d5c914143d178020c2dddc56906ce15088680) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Show the connected backend engine (v1 / v2) in Settings, and add a dev-mode backend pill next to the sidebar brand that can switch the dev proxy between the two engines at runtime.

- [#1606](https://github.com/MoonshotAI/kimi-code/pull/1606) [`2da45fc`](https://github.com/MoonshotAI/kimi-code/commit/2da45fc419cf5285a9353df8690bba444037ffe4) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix the goal card disappearing after a page refresh while a session goal is active.

- [#1587](https://github.com/MoonshotAI/kimi-code/pull/1587) [`49a8c84`](https://github.com/MoonshotAI/kimi-code/commit/49a8c84a493610c2b2cc2c7da0a8ec0261d876db) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Let wide Markdown tables in the desktop chat grow up to 1040px with each column capped at 700px so long cell content wraps, temporarily hiding the conversation outline while a table passes under it; anything wider still scrolls inside the table.

## 0.23.6

### Patch Changes

- [#1550](https://github.com/MoonshotAI/kimi-code/pull/1550) [`f17a6ec`](https://github.com/MoonshotAI/kimi-code/commit/f17a6ecb52907ffabf67a26de65df89572ac515a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Treat a dismissed question prompt as the user choosing not to answer, instead of implicitly selecting the recommended option.

- [#1488](https://github.com/MoonshotAI/kimi-code/pull/1488) [`7bd29ab`](https://github.com/MoonshotAI/kimi-code/commit/7bd29ab0117a1c15691404f411fd67f511bbb897) Thanks [@starquakee](https://github.com/starquakee)! - Rename the dynamic tool loading model capability from `select_tools` to `dynamically_loaded_tools`.

- [#1497](https://github.com/MoonshotAI/kimi-code/pull/1497) [`c6e02da`](https://github.com/MoonshotAI/kimi-code/commit/c6e02daf421b47e8451e60ed4d7b3847a895d00b) Thanks [@sailist](https://github.com/sailist)! - Add a print-mode background policy that lets `kimi -p` stay alive across background-task completions so the main agent can be steered into follow-up turns. Set `[background].print_background_mode = "steer"` to enable it.

- [#1555](https://github.com/MoonshotAI/kimi-code/pull/1555) [`2f97917`](https://github.com/MoonshotAI/kimi-code/commit/2f97917bb5edc8bdb9837724e57a88f5c0e1f2bd) Thanks [@sailist](https://github.com/sailist)! - Keep `kimi -p` runs alive after a turn ends while a goal is still active or a cron task is pending, so goal continuations and cron fires run their turns instead of being cut off when the main turn finishes.

- [#1564](https://github.com/MoonshotAI/kimi-code/pull/1564) [`cc03816`](https://github.com/MoonshotAI/kimi-code/commit/cc03816ee0a89b272c1ab87ca43ed246833f0453) Thanks [@sailist](https://github.com/sailist)! - Recognize the support_efforts and default_effort fields when importing a custom registry, so thinking effort levels are available for those models.

- [#1562](https://github.com/MoonshotAI/kimi-code/pull/1562) [`faefad0`](https://github.com/MoonshotAI/kimi-code/commit/faefad0e290ceacb89851baa42043c8685b08dc9) Thanks [@sailist](https://github.com/sailist)! - Add a `subagent.timeout_ms` config option to control how long a single subagent may run before timing out, and raise the default from 30 minutes to 2 hours. Set `[subagent] timeout_ms` in config.toml (or the `KIMI_SUBAGENT_TIMEOUT_MS` env var) to adjust it.

- [#1572](https://github.com/MoonshotAI/kimi-code/pull/1572) [`3a7aad6`](https://github.com/MoonshotAI/kimi-code/commit/3a7aad653f1226ce4e2c7103318471f65154c406) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix sessions getting stuck in a sending state after a reconnect, so the working spinner stops and the next message sends normally once a turn finishes while the connection is down.

- [#1574](https://github.com/MoonshotAI/kimi-code/pull/1574) [`b1942bd`](https://github.com/MoonshotAI/kimi-code/commit/b1942bd5718c46991ba5021b4ae96dbf2458617c) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the first visit after starting or updating the web UI bouncing to the login page when the initial auth check fails; the connecting screen now stays up, shows the connection error, and retries until the server answers.

- [#1553](https://github.com/MoonshotAI/kimi-code/pull/1553) [`264525e`](https://github.com/MoonshotAI/kimi-code/commit/264525eb51f87409a8961bcf3f5f0271ab767c49) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the chat view jumping downward while scrolling through conversation history.

- [#1565](https://github.com/MoonshotAI/kimi-code/pull/1565) [`1d3dba5`](https://github.com/MoonshotAI/kimi-code/commit/1d3dba56832b69628f3bb22ce240f38a08f0af3a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the model dropdown showing checkmarks on same-named models from other providers; the current model is now matched by its unique model id.

- [#1567](https://github.com/MoonshotAI/kimi-code/pull/1567) [`f901b9e`](https://github.com/MoonshotAI/kimi-code/commit/f901b9e1da9a9575b5d47dba40babe2ccd035180) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Keep the server access token for up to 7 days across tab close and browser restarts, instead of asking for it again with every new tab.

- [#1552](https://github.com/MoonshotAI/kimi-code/pull/1552) [`37bb4b8`](https://github.com/MoonshotAI/kimi-code/commit/37bb4b870edf6a5458dda755a5b4a432c32df2a7) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix ReadMediaFile results rendering as plain tool cards instead of images after resuming or reloading a session.

- [#1563](https://github.com/MoonshotAI/kimi-code/pull/1563) [`c982386`](https://github.com/MoonshotAI/kimi-code/commit/c98238699c1ae51a2237969b43282373fc0c0e89) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix sidebar lag with many sessions by removing repeated session list scans during rendering.

- [#1475](https://github.com/MoonshotAI/kimi-code/pull/1475) [`5a208cb`](https://github.com/MoonshotAI/kimi-code/commit/5a208cb041530e320f343a46e231bf3c109e30c9) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Auto-enable the default thinking effort when switching to a model that supports effort levels in the web UI.

- [#1577](https://github.com/MoonshotAI/kimi-code/pull/1577) [`6fc1deb`](https://github.com/MoonshotAI/kimi-code/commit/6fc1deb45312574a9e97ffaf6d7ced530d38910d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Let wide Markdown tables in the desktop chat grow beyond the reading column up to 1040px, temporarily hiding the conversation outline while a table passes under it; anything wider still scrolls inside the table.

- [#1575](https://github.com/MoonshotAI/kimi-code/pull/1575) [`9d96b53`](https://github.com/MoonshotAI/kimi-code/commit/9d96b538bf4311fdf07aa262a1b4141f7bdd83ed) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Let wide Markdown tables scroll horizontally inside the table instead of being squeezed into the reading column.

- [#1556](https://github.com/MoonshotAI/kimi-code/pull/1556) [`d2c2c33`](https://github.com/MoonshotAI/kimi-code/commit/d2c2c33f3e89c7c9ed06aa7c2376b88b6107e41d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add workspaces by typing an absolute path directly in the workspace picker's search box, with live validation and completion suggestions.

- [#1547](https://github.com/MoonshotAI/kimi-code/pull/1547) [`19c5aa6`](https://github.com/MoonshotAI/kimi-code/commit/19c5aa64ebef86925ad58074ebcac6a5a7a8ff8d) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Update the WebBridge install page link opened from the /plugins panel.

## 0.23.5

### Patch Changes

- [#1542](https://github.com/MoonshotAI/kimi-code/pull/1542) [`f80b2ea`](https://github.com/MoonshotAI/kimi-code/commit/f80b2eaf04925ce920f693fc8d4d81cb00e825d7) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the "Turn finished" desktop notification and completion sound firing twice per turn.

- [#1535](https://github.com/MoonshotAI/kimi-code/pull/1535) [`04041eb`](https://github.com/MoonshotAI/kimi-code/commit/04041eb998b6798898fa5df97f7587b3aa119b27) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Hide the internal image-compression note so it no longer renders as user message text.

- [#1536](https://github.com/MoonshotAI/kimi-code/pull/1536) [`db61c9e`](https://github.com/MoonshotAI/kimi-code/commit/db61c9e2dddcb6c35b019ef7f374385248ece881) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop unsupported image formats (AVIF, BMP, TIFF, ICO, …) from breaking sessions at every entry point — including remote image URLs and images mislabeled by a tool — and recover an already-stuck session by dropping the offending image and retrying, so one such image can no longer make every later request fail.

- [#1530](https://github.com/MoonshotAI/kimi-code/pull/1530) [`9f66ec4`](https://github.com/MoonshotAI/kimi-code/commit/9f66ec416cc658842dc1414b79b6447d1b4cc7f9) Thanks [@sailist](https://github.com/sailist)! - Retry provider 429, overload, and other transient errors more reliably, honoring the server Retry-After delay, and surface retries in `-p --output-format stream-json`.

## 0.23.4

### Patch Changes

- [#1501](https://github.com/MoonshotAI/kimi-code/pull/1501) [`b91099e`](https://github.com/MoonshotAI/kimi-code/commit/b91099ed7a2590d1afa4d6e3675671da52b7661c) Thanks [@liruifengv](https://github.com/liruifengv)! - Display Extra Usage (fuel pack) balance in `/usage` and `/status` commands.

- [#1517](https://github.com/MoonshotAI/kimi-code/pull/1517) [`173bdfd`](https://github.com/MoonshotAI/kimi-code/commit/173bdfdab1f484ed79927aeaac7dc8116d3fd346) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix resuming sessions whose original working directory no longer exists.

- [#1516](https://github.com/MoonshotAI/kimi-code/pull/1516) [`9fb1915`](https://github.com/MoonshotAI/kimi-code/commit/9fb19154accf6b6f7abfbf7a9820ccda517bc87e) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix prompt-mode goals so they run until completion and report invalid goal commands before sending prompts.

- [#1508](https://github.com/MoonshotAI/kimi-code/pull/1508) [`1bf2c9a`](https://github.com/MoonshotAI/kimi-code/commit/1bf2c9afee4643fbf6755f0b92fd60aa14240501) Thanks [@RealKai42](https://github.com/RealKai42)! - Keep image-heavy sessions within provider request-size limits: model-read images now honor a 256 KB per-image budget and a 2000px downscale cap (configurable via `[image]` in config.toml or `KIMI_IMAGE_*` env vars), oversized WebP is compressed as well, HEIC/HEIF reads are refused with a platform-matched conversion command instead of poisoning the session, and a request-too-large rejection (HTTP 413) now recovers automatically — the request and /compact both retry with older media replaced by text markers instead of failing the session.

- [#1519](https://github.com/MoonshotAI/kimi-code/pull/1519) [`170ae44`](https://github.com/MoonshotAI/kimi-code/commit/170ae4420526b6592d696cd597d1693dbd1a660b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Polish the session sidebar layout, colors, icons, and typography.

- [#1521](https://github.com/MoonshotAI/kimi-code/pull/1521) [`046b6c4`](https://github.com/MoonshotAI/kimi-code/commit/046b6c417581792933732c7ffe154e120c96171d) Thanks [@RealKai42](https://github.com/RealKai42)! - The `[image]` limits in config.toml now also apply to pasted images (CLI paste and ACP prompts), and each core now uses its own settings, so reloading one client's config no longer changes another client's image compression.

- [#1494](https://github.com/MoonshotAI/kimi-code/pull/1494) [`a354803`](https://github.com/MoonshotAI/kimi-code/commit/a3548035a8b6d25df9a11daab37a21daee1ef73f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add a Kimi WebBridge entry to the Official tab of the /plugins panel that opens the WebBridge install page in your browser.

- [#1479](https://github.com/MoonshotAI/kimi-code/pull/1479) [`735922c`](https://github.com/MoonshotAI/kimi-code/commit/735922c291ec3d32d60da6af053f75e1c6179f92) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Add notifications when a tool needs approval, and improve notification reliability.

- [#1522](https://github.com/MoonshotAI/kimi-code/pull/1522) [`ec8dc34`](https://github.com/MoonshotAI/kimi-code/commit/ec8dc3456c1696a5eba6c37b6e26ef99837c35e2) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix an occasional "another turn is active" error when sending the first message of a new conversation, and show a starting state while it is being sent.

- [#1502](https://github.com/MoonshotAI/kimi-code/pull/1502) [`ad30a1c`](https://github.com/MoonshotAI/kimi-code/commit/ad30a1c6328327729221f9f5fc700b621dfef779) Thanks [@chengluyu](https://github.com/chengluyu)! - web: Polish the chat UI with Inter typography, localized labels, and tighter sidebar, composer, and menu styling.

## 0.23.3

### Patch Changes

- [#1506](https://github.com/MoonshotAI/kimi-code/pull/1506) [`e83511a`](https://github.com/MoonshotAI/kimi-code/commit/e83511a7118652a67676bbcfd41148907ad7b8de) Thanks [@7Sageer](https://github.com/7Sageer)! - Fix a misleading "OAuth login expired" message shown when a model is not available for the current account.

## 0.23.2

### Patch Changes

- [#1489](https://github.com/MoonshotAI/kimi-code/pull/1489) [`2206d21`](https://github.com/MoonshotAI/kimi-code/commit/2206d21327129aa2331b6b159cfce61110b7f94f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Add the Vercel plugin to the bundled plugin marketplace. Run /plugins and select Vercel Plugin to install it.

- [#1477](https://github.com/MoonshotAI/kimi-code/pull/1477) [`150206a`](https://github.com/MoonshotAI/kimi-code/commit/150206a6f7027879df954e26736b4baa5d336235) Thanks [@chengluyu](https://github.com/chengluyu)! - Count the turn that starts an autonomous goal toward its goal turn usage.

- [#1483](https://github.com/MoonshotAI/kimi-code/pull/1483) [`f30781b`](https://github.com/MoonshotAI/kimi-code/commit/f30781bb273321f3e3bbb548a9d0724ab6299fc6) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Fix `kimi -p` runs exiting with code 0 when a turn fails.

- [#1466](https://github.com/MoonshotAI/kimi-code/pull/1466) [`063bce2`](https://github.com/MoonshotAI/kimi-code/commit/063bce2a2f52601abaa0d13173ab88371cbbe9ae) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix console windows flashing on Windows each time a hook runs.

- [#1474](https://github.com/MoonshotAI/kimi-code/pull/1474) [`11c6a37`](https://github.com/MoonshotAI/kimi-code/commit/11c6a37ce030f8e64de5c810da07ec7fab3b0615) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the connection error toast lingering after the WebSocket reconnects when returning from the background.

- [#1476](https://github.com/MoonshotAI/kimi-code/pull/1476) [`d1a964f`](https://github.com/MoonshotAI/kimi-code/commit/d1a964fba9b3dca902ea6f81bacaccc839955c03) Thanks [@chengluyu](https://github.com/chengluyu)! - Prevent autonomous goals from being paused by model-reported status updates.

- [#1481](https://github.com/MoonshotAI/kimi-code/pull/1481) [`1317000`](https://github.com/MoonshotAI/kimi-code/commit/131700097a732b97b3d17c5e2efa1c5a44b013ef) Thanks [@chengluyu](https://github.com/chengluyu)! - Tighten goal-mode guidance for blocked and complete status updates.

- [#1460](https://github.com/MoonshotAI/kimi-code/pull/1460) [`474ce28`](https://github.com/MoonshotAI/kimi-code/commit/474ce289dd39aa42d1a77a9a2e15531aee49aa15) Thanks [@RealKai42](https://github.com/RealKai42)! - Raise the image downscale cap from 2000px to 3000px, and fix swapped width/height for EXIF-rotated (portrait) photos in compression captions and media read notes so region readback coordinates map correctly.

- [#1467](https://github.com/MoonshotAI/kimi-code/pull/1467) [`ee38545`](https://github.com/MoonshotAI/kimi-code/commit/ee385456d0eda380fec067db92c025462db13f5a) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Compile icons at build time so the bundled web UI only carries the icons it renders.

- [#1471](https://github.com/MoonshotAI/kimi-code/pull/1471) [`9b76e5b`](https://github.com/MoonshotAI/kimi-code/commit/9b76e5bff631cceaeecb2b0cbc096533c5fdc8cc) Thanks [@starquakee](https://github.com/starquakee)! - Progressive tool disclosure (`select_tools`, experimental): compaction now discards the loaded tool schemas instead of re-injecting them. After a compaction the boundary announcement re-lists every loadable tool name and the model re-selects what it still needs; a from-memory call to a no-longer-loaded tool is rejected with guidance to select it first. This keeps the post-compaction context at its minimal users+summary floor and removes the schema-rebuild budget heuristics. No effect unless the `tool-select` experimental flag and a `select_tools`-capable model are active.

- [#1491](https://github.com/MoonshotAI/kimi-code/pull/1491) [`0cc9831`](https://github.com/MoonshotAI/kimi-code/commit/0cc9831a2f79d93903259bd3353e746abac01b67) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: The composer model switcher switches the active session's model as before and additionally bumps the global default model, so new sessions inherit the choice.

- [#1490](https://github.com/MoonshotAI/kimi-code/pull/1490) [`b30a45e`](https://github.com/MoonshotAI/kimi-code/commit/b30a45efecfa5ece4f4f10f2c5403ba097e7690b) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Press Enter to confirm in archive and other confirmation dialogs.

- [#1480](https://github.com/MoonshotAI/kimi-code/pull/1480) [`2ad0120`](https://github.com/MoonshotAI/kimi-code/commit/2ad0120c2a5c8383892e4da1ee7c6853926ed365) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Redesign the scheduled reminder UI.

- [#1492](https://github.com/MoonshotAI/kimi-code/pull/1492) [`b0809dd`](https://github.com/MoonshotAI/kimi-code/commit/b0809ddac833d8d920d95187f7ef64f97bafdbc6) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Show session skills in the slash menu as `/skill:<name>` so they are distinguishable from built-in commands; typing the bare skill name still works.

## 0.23.1

### Patch Changes

- [#1432](https://github.com/MoonshotAI/kimi-code/pull/1432) [`25a655c`](https://github.com/MoonshotAI/kimi-code/commit/25a655cf88b2f5861f9c0b7ea95ba9308f48d23a) Thanks [@RealKai42](https://github.com/RealKai42)! - Preserve prior turns' thinking by default on the Anthropic provider (Claude and Kimi's Anthropic-compatible mode), matching the Kimi default. Disable with `[thinking] keep = "off"` or `KIMI_MODEL_THINKING_KEEP=off`.

- [#1451](https://github.com/MoonshotAI/kimi-code/pull/1451) [`16dc940`](https://github.com/MoonshotAI/kimi-code/commit/16dc940834d9cc693b1f0022c4c70ef0004a6102) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Recover chat streaming after a stale background-tab WebSocket instead of requiring a page refresh.

- [#1456](https://github.com/MoonshotAI/kimi-code/pull/1456) [`e9ef939`](https://github.com/MoonshotAI/kimi-code/commit/e9ef9399d075461c7753d1f0467bd742a81cdbf6) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix goal completion and blocked updates to produce one final user-facing outcome summary from the tool result.

- [#1456](https://github.com/MoonshotAI/kimi-code/pull/1456) [`e9ef939`](https://github.com/MoonshotAI/kimi-code/commit/e9ef9399d075461c7753d1f0467bd742a81cdbf6) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix goal startup and queue handling so failed starts restore permission mode and queued goals wait behind new user messages.

- [#1456](https://github.com/MoonshotAI/kimi-code/pull/1456) [`e9ef939`](https://github.com/MoonshotAI/kimi-code/commit/e9ef9399d075461c7753d1f0467bd742a81cdbf6) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix goal token budgets to count model completion tokens and stop without extra continuation steps when the budget is exhausted.

- [#1452](https://github.com/MoonshotAI/kimi-code/pull/1452) [`244ec07`](https://github.com/MoonshotAI/kimi-code/commit/244ec077f98c2b498cee1d0002978b6963ccfd4d) Thanks [@sailist](https://github.com/sailist)! - Fix kimi -p abandoning background subagents that start late or run long, so their results reach the main agent.

- [#1457](https://github.com/MoonshotAI/kimi-code/pull/1457) [`260a807`](https://github.com/MoonshotAI/kimi-code/commit/260a80793a95d7796950a00bdc89cf99f8b196ad) Thanks [@liruifengv](https://github.com/liruifengv)! - Respect the --skills-dir flag in interactive mode.

- [#1445](https://github.com/MoonshotAI/kimi-code/pull/1445) [`809a88c`](https://github.com/MoonshotAI/kimi-code/commit/809a88cb34d2d5d02e43f030530bb1cd320b4a6a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix `/btw [<question>]` opening an empty side chat on the new-session screen.

- [#1445](https://github.com/MoonshotAI/kimi-code/pull/1445) [`809a88c`](https://github.com/MoonshotAI/kimi-code/commit/809a88cb34d2d5d02e43f030530bb1cd320b4a6a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix `/goal <objective>` silently doing nothing on the new-session screen.

- [#1445](https://github.com/MoonshotAI/kimi-code/pull/1445) [`809a88c`](https://github.com/MoonshotAI/kimi-code/commit/809a88cb34d2d5d02e43f030530bb1cd320b4a6a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix slash skill activations (for example `/pre-changelog`) silently doing nothing on the new-session screen.

- [#1437](https://github.com/MoonshotAI/kimi-code/pull/1437) [`743f66e`](https://github.com/MoonshotAI/kimi-code/commit/743f66e547279916d5e37454e78b11eb4b54dca3) Thanks [@RealKai42](https://github.com/RealKai42)! - Stop showing tool-produced `<system>` metadata in tool outputs; failed tools now show their own error text.

- [#1465](https://github.com/MoonshotAI/kimi-code/pull/1465) [`bfdbce5`](https://github.com/MoonshotAI/kimi-code/commit/bfdbce593f1dd667530cbfb5b10b5659b1968e48) Thanks [@liruifengv](https://github.com/liruifengv)! - Honor explicit Anthropic `max_output_size` settings instead of clamping them to built-in ceilings.

- [#1456](https://github.com/MoonshotAI/kimi-code/pull/1456) [`e9ef939`](https://github.com/MoonshotAI/kimi-code/commit/e9ef9399d075461c7753d1f0467bd742a81cdbf6) Thanks [@chengluyu](https://github.com/chengluyu)! - Keep goal tools available to the main agent and return clear messages for invalid goal-control calls.

- [#1463](https://github.com/MoonshotAI/kimi-code/pull/1463) [`03e78ae`](https://github.com/MoonshotAI/kimi-code/commit/03e78ae19063b38119f27b1bc89097a09614c0ce) Thanks [@chengluyu](https://github.com/chengluyu)! - Fix newer Claude minor versions (e.g. Opus 4.8) defaulting to the family-baseline max output tokens; an uncatalogued minor now reuses the nearest earlier known version's limit.

- [#1456](https://github.com/MoonshotAI/kimi-code/pull/1456) [`e9ef939`](https://github.com/MoonshotAI/kimi-code/commit/e9ef9399d075461c7753d1f0467bd742a81cdbf6) Thanks [@chengluyu](https://github.com/chengluyu)! - Show long-running goal wall-clock budget reminders in hours.

- [#1456](https://github.com/MoonshotAI/kimi-code/pull/1456) [`e9ef939`](https://github.com/MoonshotAI/kimi-code/commit/e9ef9399d075461c7753d1f0467bd742a81cdbf6) Thanks [@chengluyu](https://github.com/chengluyu)! - Tighten goal-mode guidance so agents continue reasonable work across turns instead of ending goals prematurely.

- [#1450](https://github.com/MoonshotAI/kimi-code/pull/1450) [`7a65e0d`](https://github.com/MoonshotAI/kimi-code/commit/7a65e0d1c0da515dbd69f1266ba7e75713e0108e) Thanks [@liruifengv](https://github.com/liruifengv)! - Clarify the permission mode descriptions shown by `/permission`, `/auto`, and `/yolo`, and reorder `/auto` and `/yolo` in the command list.

- [#1448](https://github.com/MoonshotAI/kimi-code/pull/1448) [`65d3017`](https://github.com/MoonshotAI/kimi-code/commit/65d30177adc11a56bdbbe9fbc3c4b92f96efd6bb) Thanks [@RealKai42](https://github.com/RealKai42)! - Record a per-request trace in the session wire log, so model requests can be reconstructed for debugging. Not a user-facing feature.

## 0.23.0

### Minor Changes

- [#1417](https://github.com/MoonshotAI/kimi-code/pull/1417) [`79b360c`](https://github.com/MoonshotAI/kimi-code/commit/79b360c96ad5d0af6a8c1d3a8df73adc65254d7c) Thanks [@RealKai42](https://github.com/RealKai42)! - Enable Preserved Thinking by default for Kimi models when Thinking is on, keeping prior reasoning across turns. Set `[thinking] keep = "off"` in config.toml (or `KIMI_MODEL_THINKING_KEEP=off`) to disable it.

- [#1073](https://github.com/MoonshotAI/kimi-code/pull/1073) [`6c0ce09`](https://github.com/MoonshotAI/kimi-code/commit/6c0ce09414bbfd42d8991c88c89b82c088ff2099) Thanks [@sailist](https://github.com/sailist)! - Add server APIs to restore archived sessions and list only archived sessions.

- [#1369](https://github.com/MoonshotAI/kimi-code/pull/1369) [`f0896a5`](https://github.com/MoonshotAI/kimi-code/commit/f0896a53b01f7e5b9bf5b8f93d2cd7387d765f07) Thanks [@starquakee](https://github.com/starquakee)! - Add experimental progressive tool disclosure (`select_tools`). When the `tool-select` experimental flag is on and the active model declares the `select_tools` capability, MCP tool schemas stay out of the request's top-level `tools[]` (preserving the provider prompt cache); the model loads tools on demand by exact name via the new built-in `select_tools` tool, guided by `<tools_added>/<tools_removed>` announcements. Off by default and inert on models without the capability — behavior is unchanged until a supporting model is catalogued. The SDK additionally maps the `select_tools` capability when building model aliases from a catalog and reports the new flag through `getExperimentalFeatures()`.

- [#1073](https://github.com/MoonshotAI/kimi-code/pull/1073) [`6c0ce09`](https://github.com/MoonshotAI/kimi-code/commit/6c0ce09414bbfd42d8991c88c89b82c088ff2099) Thanks [@sailist](https://github.com/sailist)! - web: Add an Archived sessions page in Settings to browse and restore archived sessions. Open Settings → Archived to find it.

- [#1425](https://github.com/MoonshotAI/kimi-code/pull/1425) [`c5e3e80`](https://github.com/MoonshotAI/kimi-code/commit/c5e3e80041a763143934c271d2524ac555d48d2a) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Replace the swarm footer with a single inline tool card that shows live subagent progress and the aggregated result, and keep swarm badges stable after refresh.

### Patch Changes

- [#1414](https://github.com/MoonshotAI/kimi-code/pull/1414) [`c12f309`](https://github.com/MoonshotAI/kimi-code/commit/c12f30951f2c278bebb42d0f61d67946c42b9577) Thanks [@RealKai42](https://github.com/RealKai42)! - AskUserQuestion now feeds answers back to the model as question text and option labels (e.g. `{"answers":{"Which database?":"Postgres"}}`) instead of synthesized ids like `q_0`/`opt_0_1`, so the model no longer has to map positional ids back to the original options — the wire protocol is unchanged, clients still answer with option ids. Question texts must now be unique per call and option labels unique per question; the web transcript card resolves both the new label form and legacy id transcripts.

- [#1408](https://github.com/MoonshotAI/kimi-code/pull/1408) [`fc259ab`](https://github.com/MoonshotAI/kimi-code/commit/fc259abdb415fe9ac10132a142bdb5ce507ccda2) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix `@` file completion missing deeply nested files in large projects after adding extra workspace directories.

- [#1346](https://github.com/MoonshotAI/kimi-code/pull/1346) [`b9258ee`](https://github.com/MoonshotAI/kimi-code/commit/b9258ee07d32ff63afe9a2eb40fce6d136548fb2) Thanks [@liruifengv](https://github.com/liruifengv)! - Show compaction summaries in the TUI after compaction. Press Ctrl-O to show or hide the summary.

- [#1419](https://github.com/MoonshotAI/kimi-code/pull/1419) [`5ea3ec4`](https://github.com/MoonshotAI/kimi-code/commit/5ea3ec489e0a7d66b844c39ee65162fd6a8ed8b1) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the Bash tool card collapsing in height when a multi-line command finishes with short output, and visually separate the command from its output.

- [#1410](https://github.com/MoonshotAI/kimi-code/pull/1410) [`1c817df`](https://github.com/MoonshotAI/kimi-code/commit/1c817df1e522f438d4392568b64fc039dc867031) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the edit approval preview shown by ctrl+e to include surrounding context lines, matching the summary panel.

- [#1421](https://github.com/MoonshotAI/kimi-code/pull/1421) [`1de0286`](https://github.com/MoonshotAI/kimi-code/commit/1de028612c80c38cd6fbe4483c123ded57a0a678) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the Edit tool card jumping in height and flickering while its result streams in.

- [#1389](https://github.com/MoonshotAI/kimi-code/pull/1389) [`ebdffc7`](https://github.com/MoonshotAI/kimi-code/commit/ebdffc7df7b89dcafcf62f5705eafb50bfbaf5ab) Thanks [@sailist](https://github.com/sailist)! - Fix tool calling with Google Gemini models, including Gemini 3 thinking-signature round-trips across turns.

- [#1393](https://github.com/MoonshotAI/kimi-code/pull/1393) [`4c43935`](https://github.com/MoonshotAI/kimi-code/commit/4c43935e31170140699a54cba631792872628655) Thanks [@justjavac](https://github.com/justjavac)! - web: Show the correct session search shortcut on Windows.

- [#1406](https://github.com/MoonshotAI/kimi-code/pull/1406) [`ce41f4b`](https://github.com/MoonshotAI/kimi-code/commit/ce41f4b58d128ae47b0312eab24a845bbc0d08a3) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the collapsed sidebar not hiding and squeezing the conversation layout.

- [#1413](https://github.com/MoonshotAI/kimi-code/pull/1413) [`913d042`](https://github.com/MoonshotAI/kimi-code/commit/913d042208b4bfe45dc13144c4797dba1cac5d05) Thanks [@liruifengv](https://github.com/liruifengv)! - Fix the input box shifting upward after the slash command menu closes.

- [#1433](https://github.com/MoonshotAI/kimi-code/pull/1433) [`ac5b5e4`](https://github.com/MoonshotAI/kimi-code/commit/ac5b5e4cbfdb050817c9fce7e08dd3bdd8ea354e) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix tool components jumping the conversation when expanded or collapsed.

- [#1394](https://github.com/MoonshotAI/kimi-code/pull/1394) [`e95fc83`](https://github.com/MoonshotAI/kimi-code/commit/e95fc83cc295dccf3e4c748fba087530dba614b6) Thanks [@justjavac](https://github.com/justjavac)! - web: Fix the font size setting so chat text, composer text, and sidebar text follow the selected size.

- [#1411](https://github.com/MoonshotAI/kimi-code/pull/1411) [`e6e6dd5`](https://github.com/MoonshotAI/kimi-code/commit/e6e6dd53ce9106f47684534a91acb1a803d1ab07) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Stop the chat history from replaying its entrance animation every time a session is opened.

- [#1409](https://github.com/MoonshotAI/kimi-code/pull/1409) [`578f7d3`](https://github.com/MoonshotAI/kimi-code/commit/578f7d334c7919e5987229c157060b1daae30139) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix the end of a reply staying missing after reopening a session.

- [#1390](https://github.com/MoonshotAI/kimi-code/pull/1390) [`083d0ca`](https://github.com/MoonshotAI/kimi-code/commit/083d0caf0524ed9cc7978007cd0f342f6bd2917e) Thanks [@sailist](https://github.com/sailist)! - Fix sessions that exist on disk but were missing from the session list or returned 404 on direct access, by rebuilding the session index at server startup and keeping it consistent.

- [#1357](https://github.com/MoonshotAI/kimi-code/pull/1357) [`be7c991`](https://github.com/MoonshotAI/kimi-code/commit/be7c9916b019b19e057301c39bc7944fcac09414) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Fix queued media messages not loading back into the composer and keep attachments when undoing a message.

- [#1428](https://github.com/MoonshotAI/kimi-code/pull/1428) [`903e8ed`](https://github.com/MoonshotAI/kimi-code/commit/903e8ed93afc5b35d0fa1d33c86da2b3fae9ba9f) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Add an Archived sessions entry to the mobile settings sheet and clarify the archive confirmation to mention restoring from Settings.

- [#1391](https://github.com/MoonshotAI/kimi-code/pull/1391) [`c5c6282`](https://github.com/MoonshotAI/kimi-code/commit/c5c6282f447dba202c79cf0e3b7524712d2c2748) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Render AskUserQuestion answers as a readable option list with the chosen option(s) highlighted, instead of raw JSON.

- [#1423](https://github.com/MoonshotAI/kimi-code/pull/1423) [`fa6d198`](https://github.com/MoonshotAI/kimi-code/commit/fa6d198b0174ad76aa4ca3c0ea2ed45e099e521b) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Fix an almost-invisible composer input caret and a washed-out strikethrough on completed todos.

- [#1436](https://github.com/MoonshotAI/kimi-code/pull/1436) [`a5fbcb7`](https://github.com/MoonshotAI/kimi-code/commit/a5fbcb75b4b3ab937536a7a2f621c0374812c753) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Keep the composer toolbar from clipping its controls on narrow windows and phones, with the context ring staying visible at every width.

- [#1426](https://github.com/MoonshotAI/kimi-code/pull/1426) [`2374bc4`](https://github.com/MoonshotAI/kimi-code/commit/2374bc41c35adc1d2e2b5116559946c8de1b98a8) Thanks [@liruifengv](https://github.com/liruifengv)! - web: Show scheduled-reminder (cron) fires as notice cards in the chat instead of hiding them.

- [#1391](https://github.com/MoonshotAI/kimi-code/pull/1391) [`c5c6282`](https://github.com/MoonshotAI/kimi-code/commit/c5c6282f447dba202c79cf0e3b7524712d2c2748) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Align the markdown diff code block with the design system: code text keeps the normal ink colour while the sign and a soft row background carry the change, matching the ~/diff panel.

- [#1434](https://github.com/MoonshotAI/kimi-code/pull/1434) [`4aacddc`](https://github.com/MoonshotAI/kimi-code/commit/4aacddc43222d0a44f202360462617788ca75660) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Show the Kimi icon and clearer titles in web desktop notifications.

- [#1392](https://github.com/MoonshotAI/kimi-code/pull/1392) [`4963c90`](https://github.com/MoonshotAI/kimi-code/commit/4963c9016fa19d1e01f8dc938c8d250afec87965) Thanks [@sailist](https://github.com/sailist)! - web: Show available skills in the composer before a session is created.

- [#1438](https://github.com/MoonshotAI/kimi-code/pull/1438) [`d86fa38`](https://github.com/MoonshotAI/kimi-code/commit/d86fa38e119c5834fff13a67194efe8d62c117e1) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Prevent chat text from hyphenating at line breaks and render code without font ligatures.

- [#1391](https://github.com/MoonshotAI/kimi-code/pull/1391) [`c5c6282`](https://github.com/MoonshotAI/kimi-code/commit/c5c6282f447dba202c79cf0e3b7524712d2c2748) Thanks [@wbxl2000](https://github.com/wbxl2000)! - web: Drop the stray left indent in the tool-call card body so expanded content aligns with the header.

## 0.22.3

### Patch Changes

- [#1367](https://github.com/MoonshotAI/kimi-code/pull/1367) [`23daf0f`](https://github.com/MoonshotAI/kimi-code/commit/23daf0f3c199b4aaa9bd9388a2903d7827f98d32) - Revert the recent TUI transcript rendering changes to the original upstream behavior and fix related rendering issues.

- [#1343](https://github.com/MoonshotAI/kimi-code/pull/1343) [`ec758c7`](https://github.com/MoonshotAI/kimi-code/commit/ec758c747a95555847b8a0275ed0809010c7d5e7) - Add click-to-enlarge for images uploaded in the web chat. Click an image in a message to open it.

- [#1343](https://github.com/MoonshotAI/kimi-code/pull/1343) [`ec758c7`](https://github.com/MoonshotAI/kimi-code/commit/ec758c747a95555847b8a0275ed0809010c7d5e7) - Fix uploaded videos failing to play in the web chat.

- [#1371](https://github.com/MoonshotAI/kimi-code/pull/1371) [`5394fea`](https://github.com/MoonshotAI/kimi-code/commit/5394feaabb5d373fab046b3986b10a1180b4991d) - Wait for background subagents to finish and respond to their results before exiting in `kimi -p`, instead of ending the turn early.

- [#1373](https://github.com/MoonshotAI/kimi-code/pull/1373) [`e715b16`](https://github.com/MoonshotAI/kimi-code/commit/e715b1648c57bd0863edf859cb67db0327b7bb94) - Add `--dangerous-bypass-auth` and `--keep-alive` flags to `kimi server run`, so the server can run without a token on trusted networks and stay alive past the idle timeout.

- [#1344](https://github.com/MoonshotAI/kimi-code/pull/1344) [`26b9022`](https://github.com/MoonshotAI/kimi-code/commit/26b90225d21bd18f4f7e3b775f3f7f49034afad9) - Add a segmented thinking-level control in the web model picker for models that support multiple reasoning efforts. Open the composer model menu to choose a level.

## 0.22.2

### Patch Changes

- [#1353](https://github.com/MoonshotAI/kimi-code/pull/1353) [`68ad686`](https://github.com/MoonshotAI/kimi-code/commit/68ad686211760eb1c3e6b5c23eb28ace9009c17f) - Fix duplicated transcript content appearing in scrollback during streaming.

- [#1340](https://github.com/MoonshotAI/kimi-code/pull/1340) [`e2fe62a`](https://github.com/MoonshotAI/kimi-code/commit/e2fe62a5eff124b816a0f656355fc5bea85e3893) - Fix sessions silently dropping later user messages after a turn was interrupted between a tool call and its result.

- [#1342](https://github.com/MoonshotAI/kimi-code/pull/1342) [`84d8d5b`](https://github.com/MoonshotAI/kimi-code/commit/84d8d5b06399d29a9d8caba701835061c30a4817) - Have context-compaction notes capture a forward plan for the remaining work — upcoming steps, settled decisions, and foreseeable obstacles — instead of only the immediate next step, so the agent continues more coherently after auto-compaction.

- [#1340](https://github.com/MoonshotAI/kimi-code/pull/1340) [`e2fe62a`](https://github.com/MoonshotAI/kimi-code/commit/e2fe62a5eff124b816a0f656355fc5bea85e3893) - Fix requests being rejected by strict providers when the model emits duplicate tool call ids.

- [#1339](https://github.com/MoonshotAI/kimi-code/pull/1339) [`021786f`](https://github.com/MoonshotAI/kimi-code/commit/021786f5a201df5466a963d4d1ac915b3977582b) - Enrich PATH from the user's login shell at startup, so shell commands find user-installed tools (e.g. Homebrew's `gh`) even when kimi-code was launched without the full profile PATH.

- [#1336](https://github.com/MoonshotAI/kimi-code/pull/1336) [`4c1d0a1`](https://github.com/MoonshotAI/kimi-code/commit/4c1d0a1633c98ae5703addbf86ffe50b81545c08) - Keep automatic background updates from flashing a console window on Windows.

- [#1332](https://github.com/MoonshotAI/kimi-code/pull/1332) [`93f16c3`](https://github.com/MoonshotAI/kimi-code/commit/93f16c32d71d974f30c3ea3b1134691936ac5f53) - Fix `kimi upgrade` failing on Windows with a spawn error when installing the new version.

- [#1348](https://github.com/MoonshotAI/kimi-code/pull/1348) [`175b95f`](https://github.com/MoonshotAI/kimi-code/commit/175b95f3af684f7c5447967b9fe7c8a58b6ffe1b) - Fix compressed-image prompts leaking an internal `<system>` compression note into the visible message and the session title.

- [#1338](https://github.com/MoonshotAI/kimi-code/pull/1338) [`276407d`](https://github.com/MoonshotAI/kimi-code/commit/276407d2a46b03ce32cce02b73c5d485b1b02b17) - Promote the language-matching rule to a dedicated section in the system prompt, so replies and reasoning consistently follow the user's language through long English tool output, while repository artifacts keep project conventions.

- [#1347](https://github.com/MoonshotAI/kimi-code/pull/1347) [`02da587`](https://github.com/MoonshotAI/kimi-code/commit/02da5877953ce082826ba5ab1a1abd914d82b24a) - In `kimi -p` runs, wait for background subagents to finish before exiting when `background.keep_alive_on_exit` is enabled. Set `keep_alive_on_exit = true` to let concurrent background subagents complete.

- [#1349](https://github.com/MoonshotAI/kimi-code/pull/1349) [`e9db9ca`](https://github.com/MoonshotAI/kimi-code/commit/e9db9cafcf7a0d26122b2cac247d866d7724fd7a) - Record model response ids in session wire logs to make individual model requests easier to trace.

- [#1345](https://github.com/MoonshotAI/kimi-code/pull/1345) [`3ed22e3`](https://github.com/MoonshotAI/kimi-code/commit/3ed22e35a4ee09ce353e699406c6c994423ff39f) - Keep subagent cards at a stable height and show a live status spinner with a compact two-row activity window.

- [#1305](https://github.com/MoonshotAI/kimi-code/pull/1305) [`9091627`](https://github.com/MoonshotAI/kimi-code/commit/909162725770700efd3051f4cfa68156d9b84fa8) - Add a TUI preference to keep rapid multi-line pastes from submitting line by line when bracketed paste is unavailable. Set `disable_paste_burst = true` in `tui.toml` to turn it off.

- [#1328](https://github.com/MoonshotAI/kimi-code/pull/1328) [`01b65bd`](https://github.com/MoonshotAI/kimi-code/commit/01b65bdddc28c7c492096000103687f6a507e353) - Rebuild the web design-system easter egg as an in-app overlay that uses the app's real design tokens, so it stays in sync instead of drifting as a separate copy.

## 0.22.1

### Patch Changes

- [#1304](https://github.com/MoonshotAI/kimi-code/pull/1304) [`0fc0ae3`](https://github.com/MoonshotAI/kimi-code/commit/0fc0ae380b09aa96aad0eff1ae66f239e061d01a) - When large images are compressed, tell the model the original and delivered image details. Keep the original image available, and support cropped or full-resolution reads for fine details.

- [#1315](https://github.com/MoonshotAI/kimi-code/pull/1315) [`b40bb71`](https://github.com/MoonshotAI/kimi-code/commit/b40bb7139939eb2ba734ce5dd4871b894d7033e8) - Fix TUI rendering bugs that caused the screen to go blank and the input box to disappear.

- [#1303](https://github.com/MoonshotAI/kimi-code/pull/1303) [`2639786`](https://github.com/MoonshotAI/kimi-code/commit/2639786ce578f15c020a2c11c344797dae18de61) - Fix the TUI crashing when the terminal is resized to a very narrow width while the input contains CJK or emoji text.

- [#1315](https://github.com/MoonshotAI/kimi-code/pull/1315) [`b40bb71`](https://github.com/MoonshotAI/kimi-code/commit/b40bb7139939eb2ba734ce5dd4871b894d7033e8) - Clear the screen fully when starting a new session via /new, /clear, or a session switch.

- [#1301](https://github.com/MoonshotAI/kimi-code/pull/1301) [`c3653a1`](https://github.com/MoonshotAI/kimi-code/commit/c3653a1c50ffa3856484599e132980628eb9fca4) - Show an up arrow on the web composer send button.

- [#1290](https://github.com/MoonshotAI/kimi-code/pull/1290) [`3ea84a5`](https://github.com/MoonshotAI/kimi-code/commit/3ea84a56e4dfdeaddd58add5b269be0342f3f986) - Fix the session search dialog showing a horizontal scrollbar for long session titles or snippets.

- [#1316](https://github.com/MoonshotAI/kimi-code/pull/1316) [`5322c63`](https://github.com/MoonshotAI/kimi-code/commit/5322c638895a934c1ce220fefed54f5077d2a49e) - Fix web tooltips that could get stuck on screen when their trigger element is removed while open.

- [#1319](https://github.com/MoonshotAI/kimi-code/pull/1319) [`e8ab7ca`](https://github.com/MoonshotAI/kimi-code/commit/e8ab7ca78661de7f00a8196444be1db93e7c14b4) - Fix the sidebar session row shifting its title and status badges when hovered.

- [#1293](https://github.com/MoonshotAI/kimi-code/pull/1293) [`6a469b3`](https://github.com/MoonshotAI/kimi-code/commit/6a469b3e07022e56b29b1fd8a7c58df36b2111fe) - Refresh the web UI icon set and unify the message copy and undo button hover states and tooltips.

- [#1311](https://github.com/MoonshotAI/kimi-code/pull/1311) [`b40649b`](https://github.com/MoonshotAI/kimi-code/commit/b40649b2ae7a4b6a0aea04e32eba200555393064) - Remove duplicate newline-shortcut handling from the prompt editor.

- [#1317](https://github.com/MoonshotAI/kimi-code/pull/1317) [`78a058a`](https://github.com/MoonshotAI/kimi-code/commit/78a058acd2fc91de5cca0c1d66d415ee35884889) - Remove the experimental micro compaction feature and its toggle from the experiments panel.

- [#1283](https://github.com/MoonshotAI/kimi-code/pull/1283) [`ea55911`](https://github.com/MoonshotAI/kimi-code/commit/ea55911062eefcb0414cfddb84c8a4494c45f363) - Improve compaction handoff summaries for more reliable resumed sessions. They now keep the latest intent, key tool results, decisions, open questions, and context to re-check.

- [#1295](https://github.com/MoonshotAI/kimi-code/pull/1295) [`77eb3a9`](https://github.com/MoonshotAI/kimi-code/commit/77eb3a9fe40c93fa32e335f07160b8128355bab6) - Save shell commands to input history and recall them in bash mode. Press Up on an empty `!` prompt to browse previous shell commands.

- [#1316](https://github.com/MoonshotAI/kimi-code/pull/1316) [`5322c63`](https://github.com/MoonshotAI/kimi-code/commit/5322c638895a934c1ce220fefed54f5077d2a49e) - Trim redundant and incorrect tooltips in the web UI.

- [#1320](https://github.com/MoonshotAI/kimi-code/pull/1320) [`444e6b1`](https://github.com/MoonshotAI/kimi-code/commit/444e6b15f0e53b6c4d75d1bfdc0b35639dce6f4c) - Fix the web UI becoming sluggish after opening many sessions.

- [#1322](https://github.com/MoonshotAI/kimi-code/pull/1322) [`5441ad1`](https://github.com/MoonshotAI/kimi-code/commit/5441ad1838a5cfa1f3df0ca2ee1524e1433fb513) - Let the web sidebar collapse an expanded workspace session list back to its first page.

## 0.22.0

### Minor Changes

- [#1243](https://github.com/MoonshotAI/kimi-code/pull/1243) [`ace7901`](https://github.com/MoonshotAI/kimi-code/commit/ace79010669d19ad175bc25443b6efb41ca2e2ac) - Automatically compress oversized images before they reach the model. Whatever the source — pasted into the CLI, uploaded from the web/desktop client, sent over ACP, read via `ReadMediaFile`, or returned by an MCP tool — images are downsampled (longest edge ≤ 2000px) and re-encoded to fit a per-image byte budget, cutting vision-token cost and avoiding provider image-size errors. Screenshots stay lossless PNG and only degrade to JPEG when the byte budget cannot otherwise be met. Compression runs as an input-stage step at each ingestion point (while the content part is built), and guards against decompression bombs by skipping absurdly large pixel/byte payloads before decoding. Best-effort: if it fails for any reason the original image is sent unchanged.

- [#1262](https://github.com/MoonshotAI/kimi-code/pull/1262) [`c070fbe`](https://github.com/MoonshotAI/kimi-code/commit/c070fbeddeb1c147d8859a76046f9465f696c9cb) - Add model alias overrides so manual thinking effort levels and model metadata survive provider catalog refreshes. Set them under `[models."<alias>".overrides]`.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Refresh the web UI with a new design system, including updated colors, typography, spacing, light and dark palettes, restyled tooltips, and subtle enter/exit and expand/collapse animations.

### Patch Changes

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Show draft pull requests with a distinct draft status instead of displaying them as open.

- [#1254](https://github.com/MoonshotAI/kimi-code/pull/1254) [`7859b0a`](https://github.com/MoonshotAI/kimi-code/commit/7859b0afe8898852806e5a0c21b9dd52cb82f834) - Fix the transcript jumping to the top when scrolling up through history during streaming output.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Fix plan, swarm, and goal modes being shared across sessions in the web UI; each session now keeps its own toggles.

- [#1264](https://github.com/MoonshotAI/kimi-code/pull/1264) [`003733c`](https://github.com/MoonshotAI/kimi-code/commit/003733c751584ce30d8ebae4f5e608f0df049d32) - Hide the unsupported Off option in the /model thinking switcher for always-on models that already expose multiple effort levels.

- [#1272](https://github.com/MoonshotAI/kimi-code/pull/1272) [`54703d9`](https://github.com/MoonshotAI/kimi-code/commit/54703d9457dcda7bc782301fc2dbb41a2c8d7293) - Release pasted images and streaming timers once they are no longer shown, so memory stops growing in long sessions.

- [#1272](https://github.com/MoonshotAI/kimi-code/pull/1272) [`54703d9`](https://github.com/MoonshotAI/kimi-code/commit/54703d9457dcda7bc782301fc2dbb41a2c8d7293) - Fix the terminal being left in raw mode with a hidden cursor and disabled flow control after a crash or abrupt exit.

- [#1265](https://github.com/MoonshotAI/kimi-code/pull/1265) [`8cfb165`](https://github.com/MoonshotAI/kimi-code/commit/8cfb1657ad7bf525269df4ab6cf5c12aa1d406a9) - Reduce the default TUI transcript window to keep long sessions responsive.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Replace the Explore and Native theme options with a single chat layout and a Blue or Black accent-color setting.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Show time, duration, connection, and stack details in web error and warning toasts.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Fix an active workspace showing only its five most recent sessions on load, so it now keeps loading older sessions from the last 12 hours.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Reduce the web composer's default height for a more compact empty state, and fix ArrowUp recalling the previous message while editing a multi-line draft; ArrowUp now recalls only from the very start of the text and is disabled in the expanded editor.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Fix the Thinking-by-default setting not taking effect, so new sessions correctly start with thinking enabled.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Fix spurious errors from the web question, approval, and task actions when the action was already complete, and add loading feedback so each click is acknowledged immediately.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Show queued prompts inline below the running turn in the web chat, and split Stop into its own button so Send no longer interrupts.

- [#1278](https://github.com/MoonshotAI/kimi-code/pull/1278) [`bbda90a`](https://github.com/MoonshotAI/kimi-code/commit/bbda90af846ca66232158d2e9605d3d59a7e3a49) - Hide the conversation outline when there is not enough room to expand its labels, so it no longer clips against the window edge.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Show the conversation outline as one entry per user query that expands into a labeled list on hover.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Remove the fade-out animation when undoing a message in the web chat.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Improve session search with a Cmd/Ctrl+K palette that filters by title, workspace, and last prompt with highlighted matches. Press Cmd+K or Ctrl+K to open it.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Group consecutive tool calls into a collapsible stack with per-tool renderers, including diff line-count chips for edits and inline previews for image, video, and audio results.

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Use one consistent modal dialog for confirmations in the web UI (archive session, delete workspace, delete provider, undo message, and mode toggles).

- [#1258](https://github.com/MoonshotAI/kimi-code/pull/1258) [`b905dd4`](https://github.com/MoonshotAI/kimi-code/commit/b905dd49108c567d0fecd38a096808c121672795) - Add workspace sorting by manual order or last-edited time, plus collapse-all and expand-all controls, to the sidebar.

## 0.21.1

### Patch Changes

- [#1256](https://github.com/MoonshotAI/kimi-code/pull/1256) [`0cc02ac`](https://github.com/MoonshotAI/kimi-code/commit/0cc02ac67d465d1d4d7fe070422bab17053cdaa3) - Keep the waiting spinner visible while encrypted reasoning streams, fixing a blank spinner-less gap before the first response text appears.

## 0.21.0

### Minor Changes

- [#1204](https://github.com/MoonshotAI/kimi-code/pull/1204) [`5cb80ce`](https://github.com/MoonshotAI/kimi-code/commit/5cb80ce879406d239048c32d61202778cb860e58) - Plugins can now provide slash commands via a `commands` field in their manifest, registered as `<plugin>:<command>` and invoked with `$ARGUMENTS` expansion.

- [#1214](https://github.com/MoonshotAI/kimi-code/pull/1214) [`86e0c92`](https://github.com/MoonshotAI/kimi-code/commit/86e0c9201ed58c7c1ce5543b1dfb47a4cf5117f6) - Rework conversation compaction:

  - Keep only recent user prompts plus a single user-role summary; drop assistant and tool messages.
  - Repair tool_use/tool_result adjacency before sending, fixing a strict-provider HTTP 400 when a tool call and its result became non-adjacent.
  - Merge consecutive user turns for strict providers (Gemini/Vertex), fixing an HTTP 400 ("roles must alternate") after compaction or when a turn is steered in right after a tool result.
  - Micro-compaction now defaults off.

- [#1132](https://github.com/MoonshotAI/kimi-code/pull/1132) [`108299b`](https://github.com/MoonshotAI/kimi-code/commit/108299be3cdffc31a23f64efd3ff5ba50976b412) - Refactor the thinking effort system

### Patch Changes

- [#1231](https://github.com/MoonshotAI/kimi-code/pull/1231) [`ceb27f5`](https://github.com/MoonshotAI/kimi-code/commit/ceb27f5e449e177493f320d90e292487a8fc3410) - Add a server-side key-value store API for persisting web UI preferences to the user's data directory.

- [#1220](https://github.com/MoonshotAI/kimi-code/pull/1220) [`ec51324`](https://github.com/MoonshotAI/kimi-code/commit/ec51324230484f2ebaad1ab0aebf2e38f531d914) - Add a double-Esc shortcut to open the undo selector. Press Esc twice while idle to undo.

- [#1223](https://github.com/MoonshotAI/kimi-code/pull/1223) [`80e6888`](https://github.com/MoonshotAI/kimi-code/commit/80e6888e34e4362247c0eac5b77340df014ba286) - Fix @ file mentions not opening when typed inside a slash command argument.

- [#1233](https://github.com/MoonshotAI/kimi-code/pull/1233) [`020992c`](https://github.com/MoonshotAI/kimi-code/commit/020992c286f0f6bff6a038a7c7bd7e9db639e3c9) - Force-exit headless runs (`kimi -p`) so a stray ref'd handle left over from the run can't keep a completed run alive until an external timeout, and bound prompt cleanup so a wedged shutdown step can't hang shutdown.

- [#1225](https://github.com/MoonshotAI/kimi-code/pull/1225) [`659062d`](https://github.com/MoonshotAI/kimi-code/commit/659062d11cc272fe631fc6d4faf64d0e0b1a0142) - Show file path completions when typing `/` in shell mode (`!`).

- [#1236](https://github.com/MoonshotAI/kimi-code/pull/1236) [`bfe8e6a`](https://github.com/MoonshotAI/kimi-code/commit/bfe8e6ace3cda76b1991bf29c25b9444611d5512) - Fix adding a workspace by path in the web UI failing silently when the daemon rejects the path; it now shows an error instead of a broken workspace.

- [#1221](https://github.com/MoonshotAI/kimi-code/pull/1221) [`a3f9cec`](https://github.com/MoonshotAI/kimi-code/commit/a3f9cec8a975f11e37e992e42f954789ed394207) - Fix duplicate workspaces showing in the web sidebar when the same folder is registered more than once.

- [#1241](https://github.com/MoonshotAI/kimi-code/pull/1241) [`8ac337a`](https://github.com/MoonshotAI/kimi-code/commit/8ac337a2b2ac800aa79a373459308abb6c9e63bb) - Stop a malformed message history from permanently bricking a session on strict providers (Anthropic). The request is repaired before sending — orphaned tool calls are closed and empty/whitespace-only text blocks dropped — and if the provider still rejects its structure, it is resent once with a wire-compliant rebuild.

- [#1228](https://github.com/MoonshotAI/kimi-code/pull/1228) [`42e37eb`](https://github.com/MoonshotAI/kimi-code/commit/42e37eb898b722829d2ec83e909525ff18e336a5) - Split LLM streaming timing in the session log and `KIMI_CODE_DEBUG=1` output into client vs. API-server portions, so slow turns can be attributed without parsing the wire log. Time-to-first-token splits into the API-server portion (network + server) and the client portion (in-process request building); the decode window splits into time awaiting tokens from the server and time the client spends processing each streamed chunk.

- [#1234](https://github.com/MoonshotAI/kimi-code/pull/1234) [`882cf35`](https://github.com/MoonshotAI/kimi-code/commit/882cf355a9cb45bb5b3424a27b953bde8e106bb0) - Hide the provider management dialog in the web UI until the server supports it.

- [#1226](https://github.com/MoonshotAI/kimi-code/pull/1226) [`7f05f58`](https://github.com/MoonshotAI/kimi-code/commit/7f05f589e7bc77a2f26463a41317ff7087e3c3a0) - Add Mermaid diagram rendering to the web chat. Fenced `mermaid` blocks in assistant responses now render as diagrams. KaTeX math and Mermaid diagram parsing also run in Web Workers to keep the UI responsive during live streaming.

- [#1232](https://github.com/MoonshotAI/kimi-code/pull/1232) [`aa6b0d0`](https://github.com/MoonshotAI/kimi-code/commit/aa6b0d065ee888056c3812781483ddb74739897f) - Always show the usage-data opt-out toggle in the web settings with a clearer label and description.

- [#1234](https://github.com/MoonshotAI/kimi-code/pull/1234) [`882cf35`](https://github.com/MoonshotAI/kimi-code/commit/882cf355a9cb45bb5b3424a27b953bde8e106bb0) - Fix the web workspace rename not persisting after a page refresh.

## 0.20.3

### Patch Changes

- [#1207](https://github.com/MoonshotAI/kimi-code/pull/1207) [`14d9e98`](https://github.com/MoonshotAI/kimi-code/commit/14d9e98903f30f83199e30b5fa20b3c61ab28781) - Refresh provider model lists automatically in the background instead of only at startup, so newly available models appear without restarting.

- [#1191](https://github.com/MoonshotAI/kimi-code/pull/1191) [`0df1812`](https://github.com/MoonshotAI/kimi-code/commit/0df18125022103dabb149b4f26f90959b669187b) - Fix provider error messages rendering as blank lines in the TUI when the server returns an HTML error page.

- [#1212](https://github.com/MoonshotAI/kimi-code/pull/1212) [`636ccc4`](https://github.com/MoonshotAI/kimi-code/commit/636ccc40f19f259bdd6653b2ca563a75b3548e23) - Fix the web composer being hidden behind the mobile Safari toolbar and the page auto-zooming when the composer is focused.

- [#1068](https://github.com/MoonshotAI/kimi-code/pull/1068) [`c82dcf9`](https://github.com/MoonshotAI/kimi-code/commit/c82dcf9cd8276eddf6acbf1030d1712b83a38083) - Glob now uses ripgrep, so it respects .gitignore by default, supports brace patterns, returns only files, and keeps partial results with a warning when some directories are unreadable.

- [#1209](https://github.com/MoonshotAI/kimi-code/pull/1209) [`0635387`](https://github.com/MoonshotAI/kimi-code/commit/063538744f64a1bd3da6f37ebd0643d10bfc068f) - Align malformed tool call argument handling with schema validation fallback.

## 0.20.2

### Patch Changes

- [#1166](https://github.com/MoonshotAI/kimi-code/pull/1166) [`dfcfdfd`](https://github.com/MoonshotAI/kimi-code/commit/dfcfdfd9ddbe14fb6e358694394e1ddcc21b8911) - Add an optional exclude_empty parameter to the session list API to omit sessions that have no messages.

- [#1156](https://github.com/MoonshotAI/kimi-code/pull/1156) [`794db55`](https://github.com/MoonshotAI/kimi-code/commit/794db55538e01b4bf0c008c493de5d8b8bf67c5d) - Cap compaction output at 128k tokens by default to avoid provider max_tokens errors.

- [#1129](https://github.com/MoonshotAI/kimi-code/pull/1129) [`d02b5c4`](https://github.com/MoonshotAI/kimi-code/commit/d02b5c49844d65e005632fafcb1c172a7d32bfbe) - Fix compaction ignoring the configured max output size.

- [#1188](https://github.com/MoonshotAI/kimi-code/pull/1188) [`db5fbc5`](https://github.com/MoonshotAI/kimi-code/commit/db5fbc53c00c9945fc1fa98c69c4e5c7efb8077e) - Fix unnecessary full-screen redraws when typing in the input box or toggling the slash panel.

- [#1187](https://github.com/MoonshotAI/kimi-code/pull/1187) [`97f9263`](https://github.com/MoonshotAI/kimi-code/commit/97f9263c6f13ead5edc051f96993f8d1d7d5ec6f) - Fix debug timing output lingering after undoing a turn.

- [#1163](https://github.com/MoonshotAI/kimi-code/pull/1163) [`ff6e8bb`](https://github.com/MoonshotAI/kimi-code/commit/ff6e8bbd7c328dcc6575902cfd0cb3e522f20948) - Fix the web composer occasionally keeping typed text after sending the first message of a new session.

- [#1189](https://github.com/MoonshotAI/kimi-code/pull/1189) [`04b3492`](https://github.com/MoonshotAI/kimi-code/commit/04b3492e740dad5fca2af9f66eca98da3e14058a) - Fix working tips getting squeezed against the agent swarm progress bar.

- [#1159](https://github.com/MoonshotAI/kimi-code/pull/1159) [`23a553b`](https://github.com/MoonshotAI/kimi-code/commit/23a553bb91e9ee794aaf769f78f5acec739aec85) - In the bundled web UI, `/new` and `/clear` are now aliases that open the session onboarding composer and focus the input. iOS auto-zoom is prevented by keeping text inputs at 16px instead of disabling viewport scaling.

- [#1186](https://github.com/MoonshotAI/kimi-code/pull/1186) [`821847c`](https://github.com/MoonshotAI/kimi-code/commit/821847cb4b88d9128014609aad307ab8d9e9a5f3) - Add `KIMI_CODE_CUSTOM_HEADERS` for custom outbound LLM request headers and send the `User-Agent` header to non-Kimi providers. Set `KIMI_CODE_CUSTOM_HEADERS` to newline-separated `Name: Value` lines.

- [#1186](https://github.com/MoonshotAI/kimi-code/pull/1186) [`821847c`](https://github.com/MoonshotAI/kimi-code/commit/821847cb4b88d9128014609aad307ab8d9e9a5f3) - Route managed Kimi Code models on the Anthropic-compatible protocol through the beta Messages API.

- [#1170](https://github.com/MoonshotAI/kimi-code/pull/1170) [`cf558cd`](https://github.com/MoonshotAI/kimi-code/commit/cf558cd74267393d6497ddedf25e192eaac4f94b) - Recover from provider 413 context overflows by compacting before retrying.

- [#1170](https://github.com/MoonshotAI/kimi-code/pull/1170) [`cf558cd`](https://github.com/MoonshotAI/kimi-code/commit/cf558cd74267393d6497ddedf25e192eaac4f94b) - Support the Anthropic-compatible protocol for managed Kimi Code, including video input.

- [#1186](https://github.com/MoonshotAI/kimi-code/pull/1186) [`821847c`](https://github.com/MoonshotAI/kimi-code/commit/821847cb4b88d9128014609aad307ab8d9e9a5f3) - Add provider type and protocol attributes to turn and API error telemetry.

- [#1155](https://github.com/MoonshotAI/kimi-code/pull/1155) [`54baf5d`](https://github.com/MoonshotAI/kimi-code/commit/54baf5d07fe718b70b8840e509a905ac48b1ccac) - Upgrade web markdown renderer dependencies (katex, markstream-vue, shiki) for bug fixes and performance improvements.

- [#1162](https://github.com/MoonshotAI/kimi-code/pull/1162) [`b070846`](https://github.com/MoonshotAI/kimi-code/commit/b0708464f4160f7b73f25a520e493bf87e92149f) - Rework the web ask-user-question card into a step-by-step wizard so multi-question navigation and the final Submit action are easier to see.

- [#1179](https://github.com/MoonshotAI/kimi-code/pull/1179) [`fc3d69d`](https://github.com/MoonshotAI/kimi-code/commit/fc3d69dbdc965e525b5486a6b91e4ec44194ca97) - Add a completion sound and question notifications to the web UI, with separate Settings toggles for completion notifications, question notifications, and sound. Question notifications default off so question text only reaches your desktop after you opt in.

- [#1165](https://github.com/MoonshotAI/kimi-code/pull/1165) [`f3b1532`](https://github.com/MoonshotAI/kimi-code/commit/f3b15322da518b0e3d0560d19651435793c790d9) - Replace the web composer attach button's plus icon with an image icon.

- [#1167](https://github.com/MoonshotAI/kimi-code/pull/1167) [`c63edd5`](https://github.com/MoonshotAI/kimi-code/commit/c63edd5bf6d764c3ab771cb697a334ac100a0944) - In the bundled web UI, a new session is now created only when the first message is sent, so + New without a workspace opens the composer instead of making an empty session.

- [#1166](https://github.com/MoonshotAI/kimi-code/pull/1166) [`dfcfdfd`](https://github.com/MoonshotAI/kimi-code/commit/dfcfdfd9ddbe14fb6e358694394e1ddcc21b8911) - Hide unused "New Session" entries from the web session list by default.

- [#1181](https://github.com/MoonshotAI/kimi-code/pull/1181) [`1dab2c2`](https://github.com/MoonshotAI/kimi-code/commit/1dab2c2268af6f74464b6573981c1e1bb4bda703) - Restore each session's scroll position when switching back to it in the web UI.

- [#1181](https://github.com/MoonshotAI/kimi-code/pull/1181) [`1dab2c2`](https://github.com/MoonshotAI/kimi-code/commit/1dab2c2268af6f74464b6573981c1e1bb4bda703) - Keep the open side panel when switching between sessions in the web UI.

- [#1166](https://github.com/MoonshotAI/kimi-code/pull/1166) [`dfcfdfd`](https://github.com/MoonshotAI/kimi-code/commit/dfcfdfd9ddbe14fb6e358694394e1ddcc21b8911) - Remove the /sessions slash command from the web UI; the sidebar already covers session browsing.

- [#1181](https://github.com/MoonshotAI/kimi-code/pull/1181) [`1dab2c2`](https://github.com/MoonshotAI/kimi-code/commit/1dab2c2268af6f74464b6573981c1e1bb4bda703) - Keep unsent composer attachments scoped to their session in the web UI, so switching sessions no longer leaks them into another session's next message.

- [#1161](https://github.com/MoonshotAI/kimi-code/pull/1161) [`d968642`](https://github.com/MoonshotAI/kimi-code/commit/d968642384f672295756394ee07a536dbfdb4dfd) - Show the first five sessions per workspace in the web sidebar instead of ten.

- [#1181](https://github.com/MoonshotAI/kimi-code/pull/1181) [`1dab2c2`](https://github.com/MoonshotAI/kimi-code/commit/1dab2c2268af6f74464b6573981c1e1bb4bda703) - Scope the web composer's up/down input history to the current session instead of sharing it across all sessions.

## 0.20.1

### Patch Changes

- [#1125](https://github.com/MoonshotAI/kimi-code/pull/1125) [`e9a3b7c`](https://github.com/MoonshotAI/kimi-code/commit/e9a3b7c83a623c7323da509ba885567c465093fc) - Add an `update` alias for the `kimi upgrade` command. Run `kimi update` to upgrade to the latest version.

- [#1122](https://github.com/MoonshotAI/kimi-code/pull/1122) [`820d77a`](https://github.com/MoonshotAI/kimi-code/commit/820d77ab4cfad7752358a4692fd3d7def49f005d) - Show the done / in progress / pending breakdown of hidden todos in the collapsed todo panel.

- [#1131](https://github.com/MoonshotAI/kimi-code/pull/1131) [`76c643b`](https://github.com/MoonshotAI/kimi-code/commit/76c643bcb6da447c8c47728b4f58512a7a11cfa6) - Cap completion tokens to the remaining context window for chat-completions providers, avoiding context-overflow and invalid max_tokens errors.

- [#1120](https://github.com/MoonshotAI/kimi-code/pull/1120) [`e736349`](https://github.com/MoonshotAI/kimi-code/commit/e736349a7c8ff55b73e05cc0192dfaf0114745fa) - Add optional feedback attachments for diagnostic logs and codebase context.

- [#1135](https://github.com/MoonshotAI/kimi-code/pull/1135) [`bf51fb7`](https://github.com/MoonshotAI/kimi-code/commit/bf51fb7a105b2f34a59ed4e83d2588e790cfb086) - Fix the local server failing to start on Windows after the first run because the persistent token file's synthesized mode was rejected as too permissive.

- [#1102](https://github.com/MoonshotAI/kimi-code/pull/1102) [`9c97161`](https://github.com/MoonshotAI/kimi-code/commit/9c9716125e104b217540d0591229d03c6d676ead) - Harden the default system prompt and built-in tool descriptions: stop the agent from blocking on background tasks it should let run, keep its guidance matched to the tools each profile actually provides, and surface tool-result details (fetched-page mode, Grep match totals) it previously missed.

- [#1127](https://github.com/MoonshotAI/kimi-code/pull/1127) [`184acf5`](https://github.com/MoonshotAI/kimi-code/commit/184acf5db521a964a8af9dfdb1502121a9be76dc) - Plugins can now declare hooks in their manifest to run scripts on lifecycle events.

- [#1128](https://github.com/MoonshotAI/kimi-code/pull/1128) [`0886bff`](https://github.com/MoonshotAI/kimi-code/commit/0886bff2bcd3aed954990c948201d84787c0f3f3) - Add a --allowed-host flag to kimi server run that lets extra Host header values pass the DNS-rebinding check, and include allow guidance in the 403 error message. Pass --allowed-host <host> to allow an extra host.

- [#1119](https://github.com/MoonshotAI/kimi-code/pull/1119) [`b0b2aee`](https://github.com/MoonshotAI/kimi-code/commit/b0b2aee8c5a496c2b679fc9dbbc05e3d1934d5d9) - Keep the terminal responsive in long conversations by caching rendered message lines.

- [#1119](https://github.com/MoonshotAI/kimi-code/pull/1119) [`b0b2aee`](https://github.com/MoonshotAI/kimi-code/commit/b0b2aee8c5a496c2b679fc9dbbc05e3d1934d5d9) - Keep long sessions responsive by retaining only recent turns in the transcript and collapsing older steps within each turn.

- [#1121](https://github.com/MoonshotAI/kimi-code/pull/1121) [`81ba48f`](https://github.com/MoonshotAI/kimi-code/commit/81ba48f45534e133947c4e5e78907c2ad0db0b90) - Make the web chat input grow with its content and add an expandable editor for longer messages.

- [#1133](https://github.com/MoonshotAI/kimi-code/pull/1133) [`f1c8175`](https://github.com/MoonshotAI/kimi-code/commit/f1c8175f9c5766f6a928fd07fb680e3159c564b0) - Fix the /web slash command not carrying the server token, so the opened web UI signs in automatically and the token is shown before the terminal exits.

## 0.20.0

### Minor Changes

- [#1079](https://github.com/MoonshotAI/kimi-code/pull/1079) [`2db5fc2`](https://github.com/MoonshotAI/kimi-code/commit/2db5fc20ecdf3212afd47e7c26195e428f8eddd5) - Add shell mode for running shell commands.
  Type `!` in the input box to enable it.
  The command output is visible to the AI.
  For long-running commands, press Ctrl+B to move them to the background.
  For example, you can run `!gh auth login` to sign in to the GitHub CLI without opening a new terminal, so Kimi can use `gh`.

- [#1088](https://github.com/MoonshotAI/kimi-code/pull/1088) [`0030f76`](https://github.com/MoonshotAI/kimi-code/commit/0030f76c5cc6465c5a6646c166375127d83696d3) - Add a confirmation prompt before installing third-party plugins.

- [#1066](https://github.com/MoonshotAI/kimi-code/pull/1066) [`3554f7e`](https://github.com/MoonshotAI/kimi-code/commit/3554f7e7d6e472413aa7a9873d7a2eef5f2b819c) - Show update badges on the /plugins Installed tab, where Enter now installs the available update and I opens plugin details.

- [#1025](https://github.com/MoonshotAI/kimi-code/pull/1025) [`5ef66dd`](https://github.com/MoonshotAI/kimi-code/commit/5ef66ddfeda2f23c40fc0cf53225cdaf3cc1147d) - Redesign `/plugins` as a single tabbed panel: **Installed** (manage installed
  plugins — toggle, remove, MCP, details, reload), **Official** (Kimi-maintained
  marketplace plugins), **Third-party** (marketplace plugins from other
  publishers), and **Custom** (install straight from a GitHub URL, zip URL, or
  local path). `Tab` / `Shift-Tab` switch tabs. The Official and Third-party
  catalogs load lazily, so `/plugins` opens instantly and keeps working offline —
  a marketplace fetch failure is shown inline instead of closing the panel. The
  tab strip is shared with the `/model` provider tabs via the new `renderTabStrip`
  helper.

- [#1006](https://github.com/MoonshotAI/kimi-code/pull/1006) [`60dfb68`](https://github.com/MoonshotAI/kimi-code/commit/60dfb68a2d4c342cfbad5f48d4d269fb6cdd43c0) - Add server authentication and safe `--host` exposure. The local server now
  requires a per-start bearer token on all API and WebSocket calls (the CLI reads
  it automatically), enforces Host/Origin checks, and gains `--host` with a
  public-binding hardening tier: mandatory `KIMI_CODE_PASSWORD`, TLS (or
  `--insecure-no-tls`), auth-failure rate limiting, disabled remote
  shutdown/terminals, and security response headers. See `packages/server/SECURITY.md`.

- [#1040](https://github.com/MoonshotAI/kimi-code/pull/1040) [`6664038`](https://github.com/MoonshotAI/kimi-code/commit/66640380ebf60141994986beadf5347617f82814) - Replace silent AGENTS.md truncation with a visible warning in the TUI status bar and web UI.

- [#1101](https://github.com/MoonshotAI/kimi-code/pull/1101) [`3ea6ac2`](https://github.com/MoonshotAI/kimi-code/commit/3ea6ac278d2e57bb859ab423704bbd0fb2033c72) - Show the plan body and approach choices in the plan review card when exiting plan mode in the web UI.

- [#1103](https://github.com/MoonshotAI/kimi-code/pull/1103) [`18f7c34`](https://github.com/MoonshotAI/kimi-code/commit/18f7c34a0739dab454af1f09d951a1bbf278cccb) - Show a line-by-line diff when the agent edits or writes a file in the web chat.

### Patch Changes

- [#1072](https://github.com/MoonshotAI/kimi-code/pull/1072) [`a86bb97`](https://github.com/MoonshotAI/kimi-code/commit/a86bb9757d99f32983e82a6a82fd3ccaab691b1a) - Improve the image paste hint.

- [#1076](https://github.com/MoonshotAI/kimi-code/pull/1076) [`500677a`](https://github.com/MoonshotAI/kimi-code/commit/500677ab8baf9081b73a35df5fbbcfc49cb2f9b7) - Fix Ctrl-C during compaction so it clears a pending editor draft first instead of cancelling immediately.

- [#1067](https://github.com/MoonshotAI/kimi-code/pull/1067) [`0e227ba`](https://github.com/MoonshotAI/kimi-code/commit/0e227ba18aec793aa4c233be7c578068ae91e604) - Fix explore subagents silently losing git context when git commands time out or the directory is not a repository.

- [#1075](https://github.com/MoonshotAI/kimi-code/pull/1075) [`3aaf1e5`](https://github.com/MoonshotAI/kimi-code/commit/3aaf1e58037c4045aaa3b9fbabaffa158c60d2ca) - Fix a startup crash on Linux caused by an unhandled native clipboard error.

- [#1094](https://github.com/MoonshotAI/kimi-code/pull/1094) [`8ee5c0f`](https://github.com/MoonshotAI/kimi-code/commit/8ee5c0ff813d361733226a1606e7c724e5e38f2e) - Fix the terminal window repeatedly losing focus on Linux Wayland, which broke IME input.

- [#1057](https://github.com/MoonshotAI/kimi-code/pull/1057) [`ee69e16`](https://github.com/MoonshotAI/kimi-code/commit/ee69e16dc8fb18153d7ddff04bef1f4fc593688a) - Fix MCP server working directories when sessions are hosted by the web server.

- [#1064](https://github.com/MoonshotAI/kimi-code/pull/1064) [`a752a53`](https://github.com/MoonshotAI/kimi-code/commit/a752a5309b3c456f7da0e6141bcd435b497d127a) - Fix truncated skill descriptions missing an ellipsis in the model's skill listing.

- [#903](https://github.com/MoonshotAI/kimi-code/pull/903) [`bbd8a1a`](https://github.com/MoonshotAI/kimi-code/commit/bbd8a1a947ba26c0e59f98819cab9e20898ff0b7) - Fix `kimi web` and `/web` failing to start the background server daemon on Windows with `spawn EFTYPE` when the CLI is installed via npm/pnpm or run from source. The official single-binary install script was not affected.

- [#1070](https://github.com/MoonshotAI/kimi-code/pull/1070) [`ff17715`](https://github.com/MoonshotAI/kimi-code/commit/ff177155ca630248bcd692421faab21e7b5be069) - Stop auto-dismissing questions in the web UI after 60 seconds so they wait for the user's answer.

- [#1097](https://github.com/MoonshotAI/kimi-code/pull/1097) [`27ef516`](https://github.com/MoonshotAI/kimi-code/commit/27ef5166955b5deaecc367a4b3393909b0ccc9f9) - Add a hint to the per-turn step limit error pointing users to the loop_control.max_steps_per_turn config option.

- [#1062](https://github.com/MoonshotAI/kimi-code/pull/1062) [`ea6a4bf`](https://github.com/MoonshotAI/kimi-code/commit/ea6a4bfe6ef8914f67f254f24b0c5c543c48a341) - Preserve full tool output logs when previews are truncated and link background task completion notifications to saved output.

- [#1086](https://github.com/MoonshotAI/kimi-code/pull/1086) [`fe667d7`](https://github.com/MoonshotAI/kimi-code/commit/fe667d7c2ef113aef8a9546148f980d9adf560a3) - `/reload` now refreshes the assistant's view of plugin skills, so plugin changes take effect in the current session instead of requiring a new one.

- [#1081](https://github.com/MoonshotAI/kimi-code/pull/1081) [`8fc6aa5`](https://github.com/MoonshotAI/kimi-code/commit/8fc6aa5f6842aa78acf8f23912342b721efcf7a9) - Sync session title changes across all connected clients in server mode.

- [#1078](https://github.com/MoonshotAI/kimi-code/pull/1078) [`75ca3b2`](https://github.com/MoonshotAI/kimi-code/commit/75ca3b21609d7197bb2c9b4389901595840ac7e3) - Add Ctrl+U and Ctrl+D as page up and page down shortcuts in the task output viewer.

- [#1069](https://github.com/MoonshotAI/kimi-code/pull/1069) [`d18aa16`](https://github.com/MoonshotAI/kimi-code/commit/d18aa1666a09b038d5a107e9a37fff1031b2e847) - Reduce streaming redraw cost for long assistant messages with code blocks.

- [#1112](https://github.com/MoonshotAI/kimi-code/pull/1112) [`6a97d0b`](https://github.com/MoonshotAI/kimi-code/commit/6a97d0bf431bc7038ce801da21164a67e07422d8) - Add a copy button to user messages in the web chat.

- [#1035](https://github.com/MoonshotAI/kimi-code/pull/1035) [`ea03f30`](https://github.com/MoonshotAI/kimi-code/commit/ea03f30e5174825049ed4dfedebf8e43fbe751a4) - Render LaTeX display math (`$$…$$`) in the web chat via KaTeX. Single `$` is intentionally left as literal text, so prices, env vars, and shell paths (e.g. `$PATH`, `$5/$10`, `$HOME/bin`) are never swallowed as a formula.

- [#1084](https://github.com/MoonshotAI/kimi-code/pull/1084) [`d6e5246`](https://github.com/MoonshotAI/kimi-code/commit/d6e524682d9fb95460fceb86e17632ed858f7fcb) - Page the web session list per workspace so the first screen no longer fetches every session up front.

- [#1113](https://github.com/MoonshotAI/kimi-code/pull/1113) [`6194d3f`](https://github.com/MoonshotAI/kimi-code/commit/6194d3fad3b53e6c2b80c422fe98043145494655) - Keep the web session sidebar from re-rendering on every streaming token. The
  event reducer now reuses the `sessions` array reference for events that do not
  change sessions, so the sidebar computeds (`sessionsForView` / `workspaceGroups`
  / `mergedWorkspaces`) are no longer dirtied by unrelated high-frequency events.

- [#1087](https://github.com/MoonshotAI/kimi-code/pull/1087) [`884b65a`](https://github.com/MoonshotAI/kimi-code/commit/884b65a04014be8d68ffd406f89fc2d26af6e62c) - Fix duplicate session snapshot reloads in the bundled web UI during resync.

- [#1109](https://github.com/MoonshotAI/kimi-code/pull/1109) [`d554f9a`](https://github.com/MoonshotAI/kimi-code/commit/d554f9ac8771be09b5c9a56943167dd45108dc4f) - Show the full accumulated progress of a subagent in its detail panel, with concise tool-call summaries instead of raw JSON.

- [#1065](https://github.com/MoonshotAI/kimi-code/pull/1065) [`4b837d6`](https://github.com/MoonshotAI/kimi-code/commit/4b837d6bfbf3850807b5f88ccdd10f31e69b019c) - Create missing parent directories automatically when writing a file.

## 0.19.2

### Patch Changes

- [#999](https://github.com/MoonshotAI/kimi-code/pull/999) [`6b68aa8`](https://github.com/MoonshotAI/kimi-code/commit/6b68aa85e2a58cfdaacba5580f66a6a74550ccf6) - Add `-c` as a shorthand for `--continue`.

- [#1028](https://github.com/MoonshotAI/kimi-code/pull/1028) [`be77d5d`](https://github.com/MoonshotAI/kimi-code/commit/be77d5da03b96ebc24169ef563be1dc1c545590f) - Show a transient footer hint when an image is detected in the clipboard, displaying the platform-appropriate paste shortcut.

- [#1004](https://github.com/MoonshotAI/kimi-code/pull/1004) [`d70c3a8`](https://github.com/MoonshotAI/kimi-code/commit/d70c3a8c0121f55e5f29f9a2ad01b17df449467a) - Show the command in running Bash tool cards and allow expanding it with Ctrl+O before the result arrives.

- [#1009](https://github.com/MoonshotAI/kimi-code/pull/1009) [`e47de61`](https://github.com/MoonshotAI/kimi-code/commit/e47de610e4de9b11ccd182c0c16387f9d3fb0de4) - Add a Ctrl+T shortcut to expand and collapse a truncated todo list.

- [#1028](https://github.com/MoonshotAI/kimi-code/pull/1028) [`be77d5d`](https://github.com/MoonshotAI/kimi-code/commit/be77d5da03b96ebc24169ef563be1dc1c545590f) - Fix stale rows occasionally leaving duplicate input boxes after tall content shrinks.

- [#1028](https://github.com/MoonshotAI/kimi-code/pull/1028) [`be77d5d`](https://github.com/MoonshotAI/kimi-code/commit/be77d5da03b96ebc24169ef563be1dc1c545590f) - Fix inline images being rendered as broken escape sequences in the transcript.

- [#1027](https://github.com/MoonshotAI/kimi-code/pull/1027) [`c240bfa`](https://github.com/MoonshotAI/kimi-code/commit/c240bfab7d2b00d41b993f681be612f2db45baa7) - Fix resume not realigning a tool call that was interrupted mid-history. The synthetic interrupted result is now closed in place at the next step boundary, so later turns and deferred messages keep their recorded order instead of only the trailing exchange being repaired. The `/messages` wire transcript reducer mirrors the same closure so its folded length stays aligned with live history, preventing the later turn from being duplicated/reordered. Replay also drops a tool result whose call is no longer awaiting one, so a stale interrupted result left at the log tail by an older resume of a damaged session is not re-applied as a duplicate.

- [#1012](https://github.com/MoonshotAI/kimi-code/pull/1012) [`fd16ffb`](https://github.com/MoonshotAI/kimi-code/commit/fd16ffb80a90fda8a611a27a158b9b7a33e13303) - Show subcommand suggestions after Tab-completing a slash command name.

- [#1012](https://github.com/MoonshotAI/kimi-code/pull/1012) [`fd16ffb`](https://github.com/MoonshotAI/kimi-code/commit/fd16ffb80a90fda8a611a27a158b9b7a33e13303) - Fix the Tab key unexpectedly opening the file completion list.

- [#1044](https://github.com/MoonshotAI/kimi-code/pull/1044) [`9d197e0`](https://github.com/MoonshotAI/kimi-code/commit/9d197e0f67c879306b9d7659d66e9295e63faa5a) - Fix clipboard copy actions in the web UI when served over plain HTTP.

- [#1032](https://github.com/MoonshotAI/kimi-code/pull/1032) [`a753b05`](https://github.com/MoonshotAI/kimi-code/commit/a753b0535e44f624289715bd560cf1346149e786) - Fix code blocks nested inside list items rendering blank in the web chat after a turn finishes generating.

- [#1015](https://github.com/MoonshotAI/kimi-code/pull/1015) [`83384ee`](https://github.com/MoonshotAI/kimi-code/commit/83384ee6d46b37c00b7b8f160a7c48aebbd6921e) - Fix the composer's ↑/↓ input-history recall doing nothing right after the first message of a new session. The history is now persisted to localStorage and re-read on mount, so the docked composer no longer starts empty when it takes over from the empty-session composer. Slash commands are now recorded too — both typed-and-submitted and ones picked from the slash menu — so they can be recalled like plain messages.

- [#1003](https://github.com/MoonshotAI/kimi-code/pull/1003) [`e15edfd`](https://github.com/MoonshotAI/kimi-code/commit/e15edfd017506fde396b8b0dcf68008b61b39752) - Fix the web question prompt missing the free-text Other option.

- [#1056](https://github.com/MoonshotAI/kimi-code/pull/1056) [`b93e936`](https://github.com/MoonshotAI/kimi-code/commit/b93e9365b68d53f8f1a148e7349a5865b1b669a8) - Fix yolo mode in the web app auto-approving plan reviews and sensitive file access.

- [#971](https://github.com/MoonshotAI/kimi-code/pull/971) [`b84704b`](https://github.com/MoonshotAI/kimi-code/commit/b84704bff39ae5cb382d2a8dc0911db286e84ead) - Read large text files in bounded memory and read tail lines without scanning whole files.

- [#1020](https://github.com/MoonshotAI/kimi-code/pull/1020) [`9c553e4`](https://github.com/MoonshotAI/kimi-code/commit/9c553e4bf7d0a2c09030212fe06577343ea76a60) - Add an Alt+S shortcut in the model picker to switch the model for the current session only, without saving it as the default.

- [#1043](https://github.com/MoonshotAI/kimi-code/pull/1043) [`27df39c`](https://github.com/MoonshotAI/kimi-code/commit/27df39c7ed2b012815c380a33fe56bd37c7fc7c1) - Fix web chat stop actions so stale prompt ids fall back to cancelling the active session.

- [#1036](https://github.com/MoonshotAI/kimi-code/pull/1036) [`866b91c`](https://github.com/MoonshotAI/kimi-code/commit/866b91c8f5dc98dfc18e5c658beaa11afea5032e) - Reorganize the web app's components into area subdirectories (chat/settings/dialogs/mobile) and refresh the component path comments.

- [#1042](https://github.com/MoonshotAI/kimi-code/pull/1042) [`dc6b9ef`](https://github.com/MoonshotAI/kimi-code/commit/dc6b9ef02bf7583d166c8c5b001a960329c225f8) - Add a development-mode indicator to the web sidebar for local development.

- [#1047](https://github.com/MoonshotAI/kimi-code/pull/1047) [`98d3e5b`](https://github.com/MoonshotAI/kimi-code/commit/98d3e5b71d5760475f7a5a23b2b794584d12b89b) - Keep the web sidebar's workspace order stable and let workspaces be reordered by drag-and-drop, persisted locally instead of following recent activity; sessions now also float to the top of their group as soon as a new message arrives.

- [#1034](https://github.com/MoonshotAI/kimi-code/pull/1034) [`603a767`](https://github.com/MoonshotAI/kimi-code/commit/603a7679de91e221802a7f7b0ab7df23c7e5526c) - Extract the composer's image/video attachment handling into a reusable composable.

- [#1031](https://github.com/MoonshotAI/kimi-code/pull/1031) [`2bfd686`](https://github.com/MoonshotAI/kimi-code/commit/2bfd6860e487f902be53fd5f52f03e66d1839ae2) - Extract the composer's text state and per-session draft persistence into a reusable composable.

- [#1011](https://github.com/MoonshotAI/kimi-code/pull/1011) [`fb780fc`](https://github.com/MoonshotAI/kimi-code/commit/fb780fce9665e2119cee6d0bc7f85895c6970865) - Extract the composer's shell-style input-history recall into a reusable composable.

- [#1030](https://github.com/MoonshotAI/kimi-code/pull/1030) [`661c1fb`](https://github.com/MoonshotAI/kimi-code/commit/661c1fbe5b026ec32d80696290a18313b24eafef) - Extract the composer's @-mention menu logic into a reusable composable.

- [#1026](https://github.com/MoonshotAI/kimi-code/pull/1026) [`318c964`](https://github.com/MoonshotAI/kimi-code/commit/318c964f074123ad228cbddcf7809fa4baaa7fb2) - Extract the composer's slash-command menu logic into a reusable composable.

- [#1045](https://github.com/MoonshotAI/kimi-code/pull/1045) [`ac1882f`](https://github.com/MoonshotAI/kimi-code/commit/ac1882fe28c906904ffaacd8434bb20e689d6677) - Persist the collapsed state of workspace groups in the web sidebar across page reloads.

- [#1001](https://github.com/MoonshotAI/kimi-code/pull/1001) [`ea1b33b`](https://github.com/MoonshotAI/kimi-code/commit/ea1b33b6743b822aa5083dbeb2d5e84a78b0ab3d) - Extract pure turn-rendering helpers out of the chat pane into their own module.

- [#1010](https://github.com/MoonshotAI/kimi-code/pull/1010) [`a2650f8`](https://github.com/MoonshotAI/kimi-code/commit/a2650f85d467707e7c85d22cff590f68852d33f3) - Extract the beta conversation outline (table of contents) into its own component.

- [#998](https://github.com/MoonshotAI/kimi-code/pull/998) [`3e4793d`](https://github.com/MoonshotAI/kimi-code/commit/3e4793d6111059cbfb97159f682ed4bd7a33441d) - Extract the workspace group rendering out of the sidebar into its own component.

- [#985](https://github.com/MoonshotAI/kimi-code/pull/985) [`92c2cf0`](https://github.com/MoonshotAI/kimi-code/commit/92c2cf0ef57f00928d337bcfeb1d7eff9b0d0f7f) - Allow the web sidebar and detail panel to be resized up to the available viewport width, keeping their resize handles reachable on narrow windows.

- [#1033](https://github.com/MoonshotAI/kimi-code/pull/1033) [`b1e6b64`](https://github.com/MoonshotAI/kimi-code/commit/b1e6b6431903fde002fdddbdfcabfab39f3ef5c5) - Optimize the loading tips display.

## 0.19.1

### Patch Changes

- [#992](https://github.com/MoonshotAI/kimi-code/pull/992) [`7341fb4`](https://github.com/MoonshotAI/kimi-code/commit/7341fb4979523d4429ccf9177b5e3907f544d8c0) - Fix ACP editors such as Zed failing to start a new thread.

- [#984](https://github.com/MoonshotAI/kimi-code/pull/984) [`da81858`](https://github.com/MoonshotAI/kimi-code/commit/da81858802127cb8bb8ed2deaa1989793b356adf) - Clear all per-session state when a session is archived or removed, so archived sessions no longer leave orphaned data behind.

- [#978](https://github.com/MoonshotAI/kimi-code/pull/978) [`d4ae02d`](https://github.com/MoonshotAI/kimi-code/commit/d4ae02d82e9da0d163ea4235a54d6535c591172e) - Fix the web sidebar's unread dots getting out of sync across browser tabs.

- [#979](https://github.com/MoonshotAI/kimi-code/pull/979) [`8c6cade`](https://github.com/MoonshotAI/kimi-code/commit/8c6cade69efa42fdcc280f51a283ea6f717d62fc) - Consolidate web client localStorage access and split the root state store and app shell into focused composables.

## 0.19.0

### Minor Changes

- [#812](https://github.com/MoonshotAI/kimi-code/pull/812) [`c0eeca2`](https://github.com/MoonshotAI/kimi-code/commit/c0eeca24692edd736eecd3c2541d7566bac9f80f) - Added the ability to add extra workspace directories:

  - Use the `/add-dir <path>` command to add extra working directories to the current session, or remember them for the project.
  - Use `kimi --add-dir <path>` to add them on startup.
  - Project-level local config is now managed in `.kimi-code/local.toml`; we recommend adding it to your `.gitignore`.

- [#975](https://github.com/MoonshotAI/kimi-code/pull/975) [`c5c1834`](https://github.com/MoonshotAI/kimi-code/commit/c5c18347251221fab74e4f452ac4910116c4224d) - Speed up session snapshot loading with a direct disk reader and a request timeout safeguard, keeping the previous path as a legacy fallback.

### Patch Changes

- [#910](https://github.com/MoonshotAI/kimi-code/pull/910) [`7644f10`](https://github.com/MoonshotAI/kimi-code/commit/7644f1036ca1079e4527c0b1c825ec5384d6d8da) - Fix provider requests failing when restored conversation history contains empty text content blocks.

- [#963](https://github.com/MoonshotAI/kimi-code/pull/963) [`4292ae9`](https://github.com/MoonshotAI/kimi-code/commit/4292ae9f9bc49e9edaaaeae50dbddabbd4b9bb25) - Surface provider safety-policy blocks instead of silently treating them as completed turns, and prevent the context token count from dropping to zero after a filtered response.

- [#970](https://github.com/MoonshotAI/kimi-code/pull/970) [`2730079`](https://github.com/MoonshotAI/kimi-code/commit/27300797f2149900219b05dda49dce65e71fa85a) - Detect the real image format from file contents when reading media, so a mismatched filename extension no longer produces a data URL the model API rejects.

- [#977](https://github.com/MoonshotAI/kimi-code/pull/977) [`d521932`](https://github.com/MoonshotAI/kimi-code/commit/d521932c3e99a0c5fa1d5d658cf1cd64f0306a75) - Stop showing unread dots on cancelled or failed sessions in the web sidebar.

- [#957](https://github.com/MoonshotAI/kimi-code/pull/957) [`b57fc90`](https://github.com/MoonshotAI/kimi-code/commit/b57fc905fe480aac07839dd0213768dbeb2a8002) - Fix commands flashing an empty console window on Windows.

- [#821](https://github.com/MoonshotAI/kimi-code/pull/821) [`ba64072`](https://github.com/MoonshotAI/kimi-code/commit/ba64072559c1e9bb3447ede39991ac2e8bdb7645) - Allow long-running foreground commands and subagents to be moved into background tasks with Ctrl+B, and inspect them via the `/tasks` panel.

- [#812](https://github.com/MoonshotAI/kimi-code/pull/812) [`c0eeca2`](https://github.com/MoonshotAI/kimi-code/commit/c0eeca24692edd736eecd3c2541d7566bac9f80f) - Polish file mention UX.

- [#974](https://github.com/MoonshotAI/kimi-code/pull/974) [`d434d8f`](https://github.com/MoonshotAI/kimi-code/commit/d434d8f0d809599f4ae7de77b58e337bfd4ebcc9) - Unify image format detection when sniffing fails.

- [#958](https://github.com/MoonshotAI/kimi-code/pull/958) [`98905eb`](https://github.com/MoonshotAI/kimi-code/commit/98905eb409ec643fd916a13beecec85212f834bd) - Show longer branch names in the web chat header and expose the full name on hover.

- [#964](https://github.com/MoonshotAI/kimi-code/pull/964) [`4223739`](https://github.com/MoonshotAI/kimi-code/commit/42237392ddc3a0816c045da23e77c4875cc692e5) - Keep the web page title fixed instead of changing with the session or workspace name.

- [#973](https://github.com/MoonshotAI/kimi-code/pull/973) [`3b9938b`](https://github.com/MoonshotAI/kimi-code/commit/3b9938b4c3a386394ed4d35c7b89b48878476977) - Consolidate web client localStorage access and decouple appearance/notification state into dedicated modules.

## 0.18.0

### Minor Changes

- [#888](https://github.com/MoonshotAI/kimi-code/pull/888) [`58898de`](https://github.com/MoonshotAI/kimi-code/commit/58898de0200d6626ca634e344fe85b860abcfd1b) - Add an environment variable to cap AgentSwarm concurrency during the initial ramp, so large swarms do not trip provider rate limits as easily.

- [#895](https://github.com/MoonshotAI/kimi-code/pull/895) [`495fe8c`](https://github.com/MoonshotAI/kimi-code/commit/495fe8c674d654cdf87217ca4ada775507f861f6) - Add instant session search to the web sidebar, filtering by title and the last user prompt.

### Patch Changes

- [#896](https://github.com/MoonshotAI/kimi-code/pull/896) [`de610de`](https://github.com/MoonshotAI/kimi-code/commit/de610deb5f760606b82cc595e59c5176cc66ce82) - Fix the web workspace session count so it drops to 0 after archiving the last session instead of staying at 1.

- [#876](https://github.com/MoonshotAI/kimi-code/pull/876) [`49183d8`](https://github.com/MoonshotAI/kimi-code/commit/49183d8729e3e7d361a253dc5c68f409e6382ba9) - Suggest `/reload` alongside `/new` in plugin-change hints.

- [#867](https://github.com/MoonshotAI/kimi-code/pull/867) [`d1dc2a3`](https://github.com/MoonshotAI/kimi-code/commit/d1dc2a3e77ec1422d60cb008c5520a44a2ed7c00) - Redesign the web OAuth login dialog: lead with a single "Authorize in browser" button that opens the verification link with the device code already embedded, demote manual code entry to a clearly secondary fallback, and drop the duplicate open-browser and cancel controls so the order of steps is unambiguous.

- [#867](https://github.com/MoonshotAI/kimi-code/pull/867) [`d1dc2a3`](https://github.com/MoonshotAI/kimi-code/commit/d1dc2a3e77ec1422d60cb008c5520a44a2ed7c00) - Fix the web login slash command description to match the browser authorization flow.

- [#893](https://github.com/MoonshotAI/kimi-code/pull/893) [`d7ec056`](https://github.com/MoonshotAI/kimi-code/commit/d7ec05686a09580f9ffd99f6ef26385aed8eb02c) - Add scroll-up lazy loading for older messages in the web chat session view, and fix the "new messages" pill overlapping the composer dock.

- [#882](https://github.com/MoonshotAI/kimi-code/pull/882) [`8ab9e96`](https://github.com/MoonshotAI/kimi-code/commit/8ab9e969637ffee18b09a0b265ffa860c5a2e11c) - Fix the web app only loading the 20 most recent sessions; it now follows pagination so older sessions are reachable.

- [#889](https://github.com/MoonshotAI/kimi-code/pull/889) [`23277a5`](https://github.com/MoonshotAI/kimi-code/commit/23277a574c7e0782c04f62e10370494247be3a66) - Show the connected server version in the web settings General tab.

- [#881](https://github.com/MoonshotAI/kimi-code/pull/881) [`7bc3d99`](https://github.com/MoonshotAI/kimi-code/commit/7bc3d99933b0bbc3f9188a2b02bcc90e81623f72) - Keep the highlighted web slash command visible while navigating a long slash menu.

- [#878](https://github.com/MoonshotAI/kimi-code/pull/878) [`a74a6b7`](https://github.com/MoonshotAI/kimi-code/commit/a74a6b7f6b1d13d24eae356a2208c012128b180d) - Allow long web slash command names and descriptions to wrap without overflowing the slash menu.

- [#878](https://github.com/MoonshotAI/kimi-code/pull/878) [`a74a6b7`](https://github.com/MoonshotAI/kimi-code/commit/a74a6b7f6b1d13d24eae356a2208c012128b180d) - Fix web slash skill selection sending immediately and allow slash search to match skill names by substring.

## 0.17.1

### Patch Changes

- [#861](https://github.com/MoonshotAI/kimi-code/pull/861) [`bd09795`](https://github.com/MoonshotAI/kimi-code/commit/bd0979578bcad5fe3bf989e022b7823824f3f25c) - Prevent the web login dialog from closing when clicking the backdrop.

- [#860](https://github.com/MoonshotAI/kimi-code/pull/860) [`0e2877b`](https://github.com/MoonshotAI/kimi-code/commit/0e2877bee347466ed6cc8afda9f9faf338069012) - Stop the background local server from locking the directory it was started in.

- [#860](https://github.com/MoonshotAI/kimi-code/pull/860) [`0e2877b`](https://github.com/MoonshotAI/kimi-code/commit/0e2877bee347466ed6cc8afda9f9faf338069012) - Fix the local server failing to start in the background on the native binary.

- [#861](https://github.com/MoonshotAI/kimi-code/pull/861) [`bd09795`](https://github.com/MoonshotAI/kimi-code/commit/bd0979578bcad5fe3bf989e022b7823824f3f25c) - Group the default model dropdown in web settings by provider.

## 0.17.0

### Minor Changes

- [#625](https://github.com/MoonshotAI/kimi-code/pull/625) [`9a8fea5`](https://github.com/MoonshotAI/kimi-code/commit/9a8fea5c85177cd887896108c05ba9e174f28250) - Add the server-hosted web UI and the CLI commands that power it:

  - `kimi server` to start, stop, and manage the local server.
  - `kimi web` to open the server-hosted web UI in a browser.
  - Server REST and WebSocket APIs for the web client.
  - Web chat layout, session list, auto-scroll, and related behaviors.

### Patch Changes

- [#838](https://github.com/MoonshotAI/kimi-code/pull/838) [`843a731`](https://github.com/MoonshotAI/kimi-code/commit/843a731097fc18b2e41ab0405b5fbcb6149ba55c) - Show the underlying connection error when OAuth token refresh fails after internal retries, instead of prompting for login. Token refresh failures are no longer re-retried at the agent loop level.

- [#849](https://github.com/MoonshotAI/kimi-code/pull/849) [`254f946`](https://github.com/MoonshotAI/kimi-code/commit/254f946a506b01df7a559ed63bd8d705e9fa7496) - Skip debug TPS when the output stream is too short to measure reliably.

- [#833](https://github.com/MoonshotAI/kimi-code/pull/833) [`a71b2e3`](https://github.com/MoonshotAI/kimi-code/commit/a71b2e3123ff8454f725b3d24e8c985608c5c4f9) - Restore the turn counter from persisted loop events on resume so post-resume turns no longer reuse turn ids that already appear in history.

- [#853](https://github.com/MoonshotAI/kimi-code/pull/853) [`05fe759`](https://github.com/MoonshotAI/kimi-code/commit/05fe7595ab9bac8230fd9f2fe7bdbaaa157ddc9b) - Fix the web login page and no-workspace conversation startup flow.

## 0.16.0

### Minor Changes

- [#788](https://github.com/MoonshotAI/kimi-code/pull/788) [`efdf8a1`](https://github.com/MoonshotAI/kimi-code/commit/efdf8a1b2d4e906fbb35620083c3e7b490e0e88a) - Add a built-in `kimi vis` command that launches the session visualizer in your browser, pointed at your local sessions. Supports `--port`/`--host`, `--no-open`, and `kimi vis <sessionId>` deep-links.

### Patch Changes

- [#790](https://github.com/MoonshotAI/kimi-code/pull/790) [`d0d5821`](https://github.com/MoonshotAI/kimi-code/commit/d0d58219007cd9d7355f1ea8900e9777b66abda2) - Stop Anthropic-compatible providers from reading ambient Anthropic shell credentials and custom headers.

- [#809](https://github.com/MoonshotAI/kimi-code/pull/809) [`6f442bd`](https://github.com/MoonshotAI/kimi-code/commit/6f442bd8cde29e21526fa36c9836e2d4c282b4bf) - Add configurable banner display frequencies with local display state.

- [#807](https://github.com/MoonshotAI/kimi-code/pull/807) [`b45672c`](https://github.com/MoonshotAI/kimi-code/commit/b45672cdaac9959024c3ae36bf35b16a423aa1dc) - Close wrapped output streams when buffered readers are destroyed.

- [#813](https://github.com/MoonshotAI/kimi-code/pull/813) [`7b5b818`](https://github.com/MoonshotAI/kimi-code/commit/7b5b8188157ec902e5cd4e73545bc5ca6c52bb76) - Fix repeated compaction handling when context remains over the blocking threshold.

- [#801](https://github.com/MoonshotAI/kimi-code/pull/801) [`ff332be`](https://github.com/MoonshotAI/kimi-code/commit/ff332be6d364ce3d5974133deb7c76220684181a) - Polish queue pane styling

- [#802](https://github.com/MoonshotAI/kimi-code/pull/802) [`aa1896c`](https://github.com/MoonshotAI/kimi-code/commit/aa1896ca749e41a67d7c4b655dcc8be830cbec82) - Reduce the maximum height of the /btw side panel from half to one-third of the terminal.

- [#805](https://github.com/MoonshotAI/kimi-code/pull/805) [`3e6196e`](https://github.com/MoonshotAI/kimi-code/commit/3e6196e6b227c66860651f4335e06973865b2714) - Project session replay ranges over rendered replay records instead of raw persisted records.

- [#804](https://github.com/MoonshotAI/kimi-code/pull/804) [`299b9fc`](https://github.com/MoonshotAI/kimi-code/commit/299b9fcad4c9c4b755fae4dfae01a1dbf60aec3c) - Prevent session shutdown from resuming the agent when stopping background tasks.

- [#823](https://github.com/MoonshotAI/kimi-code/pull/823) [`90fc04b`](https://github.com/MoonshotAI/kimi-code/commit/90fc04b7072ec20055022c50583d35286ca715a6) - Remove redundant LLM request logging context plumbing.

## 0.15.0

### Minor Changes

- [#779](https://github.com/MoonshotAI/kimi-code/pull/779) [`2746c71`](https://github.com/MoonshotAI/kimi-code/commit/2746c71c47058d9a3bb73e27a07ebfcf44bf4119) - Add an all-sessions picker view with name search, paginated browsing, and clipboard-ready resume commands for sessions in other working directories.

- [#744](https://github.com/MoonshotAI/kimi-code/pull/744) [`18f299f`](https://github.com/MoonshotAI/kimi-code/commit/18f299fd0b266545a1f7cebae9f58b83b9d9776e) - Add support for legacy SSE MCP servers alongside stdio and streamable HTTP transports.

### Patch Changes

- [#777](https://github.com/MoonshotAI/kimi-code/pull/777) [`4516f62`](https://github.com/MoonshotAI/kimi-code/commit/4516f62f6a7e4dd7675a3aec16b2a26c5e310d83) - Clarify AGENTS.md prompt guidance and mark truncated instruction files.

- [#780](https://github.com/MoonshotAI/kimi-code/pull/780) [`8a92db6`](https://github.com/MoonshotAI/kimi-code/commit/8a92db6a0c110a21c6e6e86622f498e836178e5f) - Prompt the CLI to show one brief same-language status sentence before non-trivial tool calls.

- [#786](https://github.com/MoonshotAI/kimi-code/pull/786) [`e10b25f`](https://github.com/MoonshotAI/kimi-code/commit/e10b25f9be18ca64aada0d0a3cab0e02fdbd46df) - Stop writing resume version markers into persisted agent metadata.

- [#768](https://github.com/MoonshotAI/kimi-code/pull/768) [`c6a9967`](https://github.com/MoonshotAI/kimi-code/commit/c6a996756cd8f1fb317b6eee6f4e668eebc7dc14) - Recover resumed sessions when an interrupted tool call result was not recorded.

- [#775](https://github.com/MoonshotAI/kimi-code/pull/775) [`3fa1b8e`](https://github.com/MoonshotAI/kimi-code/commit/3fa1b8ea7deb558b88073b5f7b02857e52c3f60c) - Optimize the npm packaging system.

- [#343](https://github.com/MoonshotAI/kimi-code/pull/343) [`73be7ba`](https://github.com/MoonshotAI/kimi-code/commit/73be7ba17d41df7999d4c1fba410994e7024eb7b) - Repair mismatched JSON Schema types emitted by Xcode 26.5 MCP server for Moonshot compatibility.

- [#777](https://github.com/MoonshotAI/kimi-code/pull/777) [`4516f62`](https://github.com/MoonshotAI/kimi-code/commit/4516f62f6a7e4dd7675a3aec16b2a26c5e310d83) - Collapse hidden directories in the workspace prompt and explain how to inspect them.

- [#766](https://github.com/MoonshotAI/kimi-code/pull/766) [`9cef896`](https://github.com/MoonshotAI/kimi-code/commit/9cef89656311974a57e6675f474ea6c2adb1d8e9) - Clarify that compaction summaries must be emitted in the final answer.

- [#765](https://github.com/MoonshotAI/kimi-code/pull/765) [`046856b`](https://github.com/MoonshotAI/kimi-code/commit/046856b740afb604132e914f1fc489de72394036) - Read media files using header-detected types before falling back to media extensions.

- [#779](https://github.com/MoonshotAI/kimi-code/pull/779) [`2746c71`](https://github.com/MoonshotAI/kimi-code/commit/2746c71c47058d9a3bb73e27a07ebfcf44bf4119) - Show the all-sessions toggle hint when the current working directory has no sessions.

- [#785](https://github.com/MoonshotAI/kimi-code/pull/785) [`4578f05`](https://github.com/MoonshotAI/kimi-code/commit/4578f05f44101f24d45c6452e2a6993cbb52e331) - Include the skill's directory on the loaded-skill context block so the agent can locate a skill's bundled resources (scripts, templates) after it is invoked.

- [#784](https://github.com/MoonshotAI/kimi-code/pull/784) [`a562ef5`](https://github.com/MoonshotAI/kimi-code/commit/a562ef54e537a36211c48f0fe19e9252e83397a0) - Decouple agent skill access from session-specific registry implementations.

- [#772](https://github.com/MoonshotAI/kimi-code/pull/772) [`d47e699`](https://github.com/MoonshotAI/kimi-code/commit/d47e699015f02f4f76723aa8fb17d51a74aa74ff) - Do not carry obsolete legacy loop, background, plan, yolo, or unknown experimental flags into migrated config files.

- [#783](https://github.com/MoonshotAI/kimi-code/pull/783) [`e2a407c`](https://github.com/MoonshotAI/kimi-code/commit/e2a407ce31685220b2f891a7f6d8b89c62418c98) - Keep TUI components within narrow terminal widths by wrapping, compacting, or truncating lines that could exceed the render width.

- [#776](https://github.com/MoonshotAI/kimi-code/pull/776) [`ecd7a0a`](https://github.com/MoonshotAI/kimi-code/commit/ecd7a0afb646d14a14c780a4088fd8a59da134ad) - Resolve model capabilities through a static lookup instead of instantiating a temporary provider.

- [#767](https://github.com/MoonshotAI/kimi-code/pull/767) [`a355f2a`](https://github.com/MoonshotAI/kimi-code/commit/a355f2af2fd68ad9e2bdc72ce854cd18c8242ce8) - Prioritize clearing draft editor text before Ctrl-C cancels an active stream.

- [#787](https://github.com/MoonshotAI/kimi-code/pull/787) [`1eb363f`](https://github.com/MoonshotAI/kimi-code/commit/1eb363f655aa44abc1e5c3af89016f00764ecc95) - Extend the same-language rule to the model's reasoning, so thinking follows the user's language while keeping code and technical terms in their original form.

## 0.14.3

### Patch Changes

- [#713](https://github.com/MoonshotAI/kimi-code/pull/713) [`f874251`](https://github.com/MoonshotAI/kimi-code/commit/f874251288927243a9b9d4bfd546e8c17754d566) - Refresh provider model metadata before opening the model picker.

## 0.14.2

### Patch Changes

- [#683](https://github.com/MoonshotAI/kimi-code/pull/683) [`ad239cb`](https://github.com/MoonshotAI/kimi-code/commit/ad239cb1c08266a442c9ca0382fefed87bcb1fd4) - Allow `--auto`, `--yolo`, and `--plan` to be combined with `--session` or `--continue` by applying the requested mode to the resumed session.

- [#690](https://github.com/MoonshotAI/kimi-code/pull/690) [`7f0dde2`](https://github.com/MoonshotAI/kimi-code/commit/7f0dde2ece3f9a004e934d69258dfd47c954043c) - Fix endless desktop notifications in iTerm2 by only sending terminal progress sequences to terminals that support them.

- [#651](https://github.com/MoonshotAI/kimi-code/pull/651) [`c39c625`](https://github.com/MoonshotAI/kimi-code/commit/c39c62590db708fc81bd8627ea661c38f3fff9af) - Qualify sub-skill names with their parent prefix and expose sub-skills as dotted slash commands in the TUI.

- [#617](https://github.com/MoonshotAI/kimi-code/pull/617) [`911e7c3`](https://github.com/MoonshotAI/kimi-code/commit/911e7c3fcfc8a005b1b8d90388260d1a4032f76f) - Show completed and cancelled compaction records correctly when resuming a session.

- [#676](https://github.com/MoonshotAI/kimi-code/pull/676) [`dcf3075`](https://github.com/MoonshotAI/kimi-code/commit/dcf30754d09c7560101bc410387792194c3fe2b4) - Stream foreground Bash stdout and stderr while commands are still running.

- [#692](https://github.com/MoonshotAI/kimi-code/pull/692) [`7ca9bdf`](https://github.com/MoonshotAI/kimi-code/commit/7ca9bdfed516d148b063229a9686a28f9e29aaef) - Skip re-entering plan mode when resuming a session that is already in plan mode (previously failed with "Already in plan mode"), and stop re-applying `--auto`/`--yolo`/`--plan` startup flags when switching sessions through the `/sessions` picker.

- [#675](https://github.com/MoonshotAI/kimi-code/pull/675) [`d1ba145`](https://github.com/MoonshotAI/kimi-code/commit/d1ba14562bafdb6b93c3eec1b5c453186507ed56) - Sync custom registry provider additions, removals, and rotated registry keys during startup refresh.

- [#689](https://github.com/MoonshotAI/kimi-code/pull/689) [`8d251f8`](https://github.com/MoonshotAI/kimi-code/commit/8d251f8ab44ead65f6c1bb264980ee7d075142ad) - Drop invalid config.toml sections with a warning instead of failing to start.

## 0.14.1

### Patch Changes

- [#643](https://github.com/MoonshotAI/kimi-code/pull/643) [`4e5043b`](https://github.com/MoonshotAI/kimi-code/commit/4e5043b03b2fb03374550dc65d04871bc83e932a) - Require AgentSwarm tool calls to run alone in a model response.

- [#631](https://github.com/MoonshotAI/kimi-code/pull/631) [`2961425`](https://github.com/MoonshotAI/kimi-code/commit/296142544ec64e93c9083a51d3a53a83496d10cb) - Wrap long command and skill descriptions in the autocomplete menu onto a second line instead of cutting them off.

- [#661](https://github.com/MoonshotAI/kimi-code/pull/661) [`0927f79`](https://github.com/MoonshotAI/kimi-code/commit/0927f79883e036d0127d4384f60f8e486afb3b8c) - Cancel active turns during session shutdown so foreground shell commands do not outlive prompt-mode exits.

- [#604](https://github.com/MoonshotAI/kimi-code/pull/604) [`7ec738c`](https://github.com/MoonshotAI/kimi-code/commit/7ec738c4a1de41b3a042cfb48700dfaf51e9de94) - Fix premature stream close errors when shell processes time out or are killed.

- [#632](https://github.com/MoonshotAI/kimi-code/pull/632) [`d8cdebf`](https://github.com/MoonshotAI/kimi-code/commit/d8cdebf3c03efa3a3dfa4f1deb3186a8f8f7f5ef) - Degrade unsupported audio/video to placeholder text and reattach tool result media instead of silently dropping them.

- [#628](https://github.com/MoonshotAI/kimi-code/pull/628) [`0ee9106`](https://github.com/MoonshotAI/kimi-code/commit/0ee91066eaa8ec794c8337faefc14d1b1200ce82) - Fix ACP file reads and edits for Windows workspaces opened through IDE clients.

- [#658](https://github.com/MoonshotAI/kimi-code/pull/658) [`0381329`](https://github.com/MoonshotAI/kimi-code/commit/0381329570d3dca9fd861761c843968cc1c5e927) - Send OpenAI Responses system prompts as request instructions.

- [#654](https://github.com/MoonshotAI/kimi-code/pull/654) [`ff80327`](https://github.com/MoonshotAI/kimi-code/commit/ff803273440f3a2ff53d2c529c6fc892fde1d93f) - Propagate configured execution environment overrides across spawned processes.

- [#644](https://github.com/MoonshotAI/kimi-code/pull/644) [`a58b5b2`](https://github.com/MoonshotAI/kimi-code/commit/a58b5b20bb42228c72277daba9fa07bb1cd539a6) - Polish builtin skills.

- [#649](https://github.com/MoonshotAI/kimi-code/pull/649) [`a2c5e1b`](https://github.com/MoonshotAI/kimi-code/commit/a2c5e1be25484f7c52f729e333196c485f83b84c) - Add runtime support for dynamic MCP server updates, reference skills, replay timestamps, and Node file uploads.

- [#631](https://github.com/MoonshotAI/kimi-code/pull/631) [`2961425`](https://github.com/MoonshotAI/kimi-code/commit/296142544ec64e93c9083a51d3a53a83496d10cb) - Find slash commands by their aliases in autocomplete — typing `/clear` now suggests `new (clear)`.

- [#648](https://github.com/MoonshotAI/kimi-code/pull/648) [`54302ad`](https://github.com/MoonshotAI/kimi-code/commit/54302ad612294056a47ada74b76737f2284861b5) - Prevent overlapping interactive agent requests from using the wrong active agent.

- [#641](https://github.com/MoonshotAI/kimi-code/pull/641) [`30459af`](https://github.com/MoonshotAI/kimi-code/commit/30459af6abc8308e7f13822d9dbef3a5be80dd4a) - Stop background tasks by default when sessions close.

- [#645](https://github.com/MoonshotAI/kimi-code/pull/645) [`1b58aa8`](https://github.com/MoonshotAI/kimi-code/commit/1b58aa8cdf675e6f4c02cd083feb55debbe9b3f1) - Add a YOLO choice when starting swarm tasks from Manual mode.

- [#655](https://github.com/MoonshotAI/kimi-code/pull/655) [`1e2e679`](https://github.com/MoonshotAI/kimi-code/commit/1e2e679693af2fc97826078aa671555a3a900349) - Display a tips banner below the welcome panel on startup.

## 0.14.0

### Minor Changes

- [#607](https://github.com/MoonshotAI/kimi-code/pull/607) [`b253a82`](https://github.com/MoonshotAI/kimi-code/commit/b253a82a7a5f7d91883dc77a30b8b38f8b6e1470) - Add an `Interrupt` hook event that fires when the user interrupts a turn (e.g. pressing Esc), letting hooks observe the turn stopping instead of getting stuck on a working state.

### Patch Changes

- [#626](https://github.com/MoonshotAI/kimi-code/pull/626) [`856ec00`](https://github.com/MoonshotAI/kimi-code/commit/856ec002906f4964086915ceb9aa616b89ab6594) - Preserve image outputs from tools when using OpenAI-compatible chat completions.

## 0.13.1

### Patch Changes

- [#610](https://github.com/MoonshotAI/kimi-code/pull/610) [`b747c6a`](https://github.com/MoonshotAI/kimi-code/commit/b747c6a9501e208250d09cf9a2810c885c6ce91b) - Add Claude Fable 5 support to the Anthropic provider.

- [#615](https://github.com/MoonshotAI/kimi-code/pull/615) [`494554e`](https://github.com/MoonshotAI/kimi-code/commit/494554eac5d34d6a3c5c36b6fb2b2e5397b07f0c) - Add an interactive undo selector and clearer undo-limit messages.

- [#598](https://github.com/MoonshotAI/kimi-code/pull/598) [`32d7080`](https://github.com/MoonshotAI/kimi-code/commit/32d708083730c14090f855b1fcb650e2bc713797) - Clarify active skill prompts so loaded skills are no longer represented as system reminders.

- [#595](https://github.com/MoonshotAI/kimi-code/pull/595) [`1580f35`](https://github.com/MoonshotAI/kimi-code/commit/1580f35136eed02331dcff6c8482247d5cf35458) - Fix Kimi Datasource to use the matching OAuth credentials and service endpoint for the active Kimi Code environment.

- [#619](https://github.com/MoonshotAI/kimi-code/pull/619) [`1fbe0e4`](https://github.com/MoonshotAI/kimi-code/commit/1fbe0e4ee89241bee6b5b1d5a4a38b6c6de3c5bf) - Fix goal marker text overflowing terminal width.

- [#612](https://github.com/MoonshotAI/kimi-code/pull/612) [`4603d8a`](https://github.com/MoonshotAI/kimi-code/commit/4603d8ad6e92a303f396f3d79d4e4d212d1c4b14) - Prevent forking sessions during active turns and consolidate wire protocol definitions into a shared internal package.

- [#540](https://github.com/MoonshotAI/kimi-code/pull/540) [`2ebe387`](https://github.com/MoonshotAI/kimi-code/commit/2ebe38769fc50215a7c94a362cd4e943130e1143) - Tighten file tool guidance to route incremental edits through Edit.

- [#606](https://github.com/MoonshotAI/kimi-code/pull/606) [`a1b419a`](https://github.com/MoonshotAI/kimi-code/commit/a1b419ab5901d16ab9527eef62bcd468e76b27a3) - YOLO mode no longer asks before writing or editing files outside the working directory.

## 0.13.0

### Minor Changes

- [#484](https://github.com/MoonshotAI/kimi-code/pull/484) [`f863127`](https://github.com/MoonshotAI/kimi-code/commit/f863127ab7e8b8e2e9af11c54694c08900e3103a) - Add custom color themes. Define your own palette as a JSON file in `~/.kimi-code/themes/`, or generate one with the built-in `/custom-theme` skill command.

- [#582](https://github.com/MoonshotAI/kimi-code/pull/582) [`d85dc0b`](https://github.com/MoonshotAI/kimi-code/commit/d85dc0b96a3c98c6951b8f6e6fa8b663d4c95360) - Add `/import-from-cc-codex` to import selected Claude Code and Codex instructions, Skills, and MCP settings.

- [#593](https://github.com/MoonshotAI/kimi-code/pull/593) [`40506f4`](https://github.com/MoonshotAI/kimi-code/commit/40506f49d689aaf3e920c6bc9ae2b91219ee3f7f) - Show available plugin updates in the marketplace. An installed plugin whose marketplace version is newer than the local version now renders an `update <local> → <latest>` badge (and updates in place on Enter); up-to-date plugins show `installed · v<version>`. The marketplace `version` served in dev and written by the CDN build is now stamped from each plugin's manifest so "latest" stays accurate.

### Patch Changes

- [#587](https://github.com/MoonshotAI/kimi-code/pull/587) [`0abde86`](https://github.com/MoonshotAI/kimi-code/commit/0abde8662a531293fc8faa7cf9089c43ad8d6d76) - Clarify grouped subagent progress with active status breakdowns and elapsed time.

- [#594](https://github.com/MoonshotAI/kimi-code/pull/594) [`f2863af`](https://github.com/MoonshotAI/kimi-code/commit/f2863af267b2e7d5ff5b99ff80c95c379a5b0272) - Fix device login to keep the URL and code visible when the browser cannot be opened.

- [#591](https://github.com/MoonshotAI/kimi-code/pull/591) [`e48234a`](https://github.com/MoonshotAI/kimi-code/commit/e48234af576e41e630736450c66b690226707bc3) - Fix Windows builds and development launches that could fail when package binaries resolve to command shims.

- [#586](https://github.com/MoonshotAI/kimi-code/pull/586) [`7cb4a23`](https://github.com/MoonshotAI/kimi-code/commit/7cb4a23e01dfaf0e049891b90a27b36000714151) - Truncate queued message display to a single line with ellipsis when it exceeds terminal width.

## 0.12.1

### Patch Changes

- [#584](https://github.com/MoonshotAI/kimi-code/pull/584) [`11bb62c`](https://github.com/MoonshotAI/kimi-code/commit/11bb62c12f38d380a0ca1bb89ee2df67f93300e1) - Allow obsolete experimental config entries to remain without blocking startup.

- [#581](https://github.com/MoonshotAI/kimi-code/pull/581) [`aa3471f`](https://github.com/MoonshotAI/kimi-code/commit/aa3471f5d3d2960834ba3239c0b8459144bc79fa) - Pass through xhigh reasoning effort for OpenAI-compatible chat completions requests.

## 0.12.0

### Minor Changes

- [#569](https://github.com/MoonshotAI/kimi-code/pull/569) [`d7407b0`](https://github.com/MoonshotAI/kimi-code/commit/d7407b0ecfc87a3840e26ddaddb69e7f52383699) - Enable micro compaction by default while keeping its opt-out flag.

- [#531](https://github.com/MoonshotAI/kimi-code/pull/531) [`b47734c`](https://github.com/MoonshotAI/kimi-code/commit/b47734ca0bac84e0b2c4ff50cd3d5eedb9e0c7c1) - Detect Homebrew installations and use `brew upgrade kimi-code` for updates instead of falling back to npm.

- [#487](https://github.com/MoonshotAI/kimi-code/pull/487) [`4d11394`](https://github.com/MoonshotAI/kimi-code/commit/4d113949c8e906c20c7188817926f44786653923) - Honor the standard `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` environment variables, including SOCKS proxies, for all outbound traffic.

- [#569](https://github.com/MoonshotAI/kimi-code/pull/569) [`d7407b0`](https://github.com/MoonshotAI/kimi-code/commit/d7407b0ecfc87a3840e26ddaddb69e7f52383699) - Make goals, background questions, and sub-skill discovery available without experimental opt-ins.

- [#424](https://github.com/MoonshotAI/kimi-code/pull/424) [`72c4b0a`](https://github.com/MoonshotAI/kimi-code/commit/72c4b0adaa6ae0466875cd8e4066c42456195f21) - Add the `/swarm` command for running agent swarms with live progress and rate-limit-aware retries.

### Patch Changes

- [#395](https://github.com/MoonshotAI/kimi-code/pull/395) [`879a7ee`](https://github.com/MoonshotAI/kimi-code/commit/879a7eeb33a8bedf18779d74a00d78369dae3db5) - Fix ACP slash skill routing, bootstrap context reads, file and permission edge cases, subagent event handling, and stale-file edit messaging.

- [#529](https://github.com/MoonshotAI/kimi-code/pull/529) [`3b62b12`](https://github.com/MoonshotAI/kimi-code/commit/3b62b123e68cc4543bfa8fa376c7e8a24fee0afb) - Detect Git Bash installed through Scoop and other Git shims on Windows.

- [#547](https://github.com/MoonshotAI/kimi-code/pull/547) [`3765a49`](https://github.com/MoonshotAI/kimi-code/commit/3765a491636a57c0f84ba409c325df10f7613a49) - Rework file reference completion in the TUI.

- [#537](https://github.com/MoonshotAI/kimi-code/pull/537) [`8d0c91f`](https://github.com/MoonshotAI/kimi-code/commit/8d0c91faa1c878e395bffe9bafa89e10736c2384) - Wrap long single-line shell commands in approval prompts so the full command remains visible.

- [#552](https://github.com/MoonshotAI/kimi-code/pull/552) [`db82e33`](https://github.com/MoonshotAI/kimi-code/commit/db82e33a20fd1ec204672df4ba5bc38800ce8dea) - Fix goal resume behavior by restoring goal state from agent records.

- [#521](https://github.com/MoonshotAI/kimi-code/pull/521) [`9aba465`](https://github.com/MoonshotAI/kimi-code/commit/9aba465fd8689be998fa8581d04792b3c7c54359) - Fix the `/mcp` status panel border being broken by multi-line MCP server errors, which are now folded onto a single row.

- [#543](https://github.com/MoonshotAI/kimi-code/pull/543) [`0c3d556`](https://github.com/MoonshotAI/kimi-code/commit/0c3d556778f969b3c99e69e07ecba27af8bd6c29) - Fix session workdir mismatch on Windows caused by inconsistent path separators.

- [#544](https://github.com/MoonshotAI/kimi-code/pull/544) [`5cff6d6`](https://github.com/MoonshotAI/kimi-code/commit/5cff6d60273a6145ee38539b9c1306adddc66510) - Load Kimi-specific user Skills and global agent instructions from `KIMI_CODE_HOME` when it is set.

- [#536](https://github.com/MoonshotAI/kimi-code/pull/536) [`b785e26`](https://github.com/MoonshotAI/kimi-code/commit/b785e2698a2da7adc9ef10251a2aed9b243e3b5f) - Show full plan cards directly and remove the Plan card keyboard shortcut.

- [#555](https://github.com/MoonshotAI/kimi-code/pull/555) [`41ebe9f`](https://github.com/MoonshotAI/kimi-code/commit/41ebe9fb9f403e2ee6a8721640a79faa64e9210a) - Improve goal mode outcome handling with follow-up messages, safer error pauses, and clearer TUI transcript display.

- [#506](https://github.com/MoonshotAI/kimi-code/pull/506) [`f09ec7b`](https://github.com/MoonshotAI/kimi-code/commit/f09ec7bbb59af42805a93df2993301dbd317ff2d) - Remove the per-turn auto-compaction limit so long conversations can keep compacting instead of failing early.

- [#473](https://github.com/MoonshotAI/kimi-code/pull/473) [`3787c30`](https://github.com/MoonshotAI/kimi-code/commit/3787c3016a12af3434072da1cb6fd0c95821ea45) - Allow the startup session picker to exit with repeated Ctrl-C or Ctrl-D.

- [#210](https://github.com/MoonshotAI/kimi-code/pull/210) [`d995928`](https://github.com/MoonshotAI/kimi-code/commit/d995928681fa2446902a0164919cf893b81efd75) - Show the underlying error when migration fails.

- [#541](https://github.com/MoonshotAI/kimi-code/pull/541) [`2db1bd9`](https://github.com/MoonshotAI/kimi-code/commit/2db1bd9675ef3b6adf3833f05b7b6d87a137c6eb) - Fix thinking text and tool output display for subagents.

## 0.11.0

### Minor Changes

- [#468](https://github.com/MoonshotAI/kimi-code/pull/468) [`df4f2d6`](https://github.com/MoonshotAI/kimi-code/commit/df4f2d6e8611074cc0b439928f27decba53d2e9a) - Add experimental sub-skill discovery gated by the `KIMI_CODE_EXPERIMENTAL_SUB_SKILL` environment variable. Ships the `sub-skill` builtin bundle (`sub-skill.review`, `sub-skill.consolidate`) for inventorying and consolidating skills into hierarchical groups.

- [#480](https://github.com/MoonshotAI/kimi-code/pull/480) [`f555c89`](https://github.com/MoonshotAI/kimi-code/commit/f555c89de79c5d7ae59521a9ed360ad1cf045fcd) - Show built-in skills as direct slash commands and group them ahead of external skill commands.

- [#458](https://github.com/MoonshotAI/kimi-code/pull/458) [`93eb70a`](https://github.com/MoonshotAI/kimi-code/commit/93eb70a727c9724e19a31b0d2fbebb78b7390c78) - Migrate still-relevant environment variables from kimi-cli:

  - `KIMI_MODEL_TEMPERATURE`, `KIMI_MODEL_TOP_P` — sampling parameters applied globally to any `kimi` provider (not tied to `KIMI_MODEL_NAME`).
  - `KIMI_MODEL_THINKING_KEEP` — Moonshot preserved-thinking passthrough (`thinking.keep`), injected only while Thinking is on.
  - `KIMI_CODE_NO_AUTO_UPDATE` (legacy alias `KIMI_CLI_NO_AUTO_UPDATE`) — fully disables the update preflight (no check, background install, or prompt).

- [#470](https://github.com/MoonshotAI/kimi-code/pull/470) [`aa610e2`](https://github.com/MoonshotAI/kimi-code/commit/aa610e247deca737101e4de848122db1c8ee9fb3) - Use a fixed 30-minute timeout for subagents and show concise resume instructions when they time out.

### Patch Changes

- [#474](https://github.com/MoonshotAI/kimi-code/pull/474) [`658e465`](https://github.com/MoonshotAI/kimi-code/commit/658e4653fc535dad040ac3406d8ccace7a19077e) - Show the upcoming-goal confirmation with the same accent treatment as goal lifecycle messages.

- [#474](https://github.com/MoonshotAI/kimi-code/pull/474) [`658e465`](https://github.com/MoonshotAI/kimi-code/commit/658e4653fc535dad040ac3406d8ccace7a19077e) - Fix slash command autocomplete so goal text can be submitted when the cursor is before existing text.

- [#474](https://github.com/MoonshotAI/kimi-code/pull/474) [`658e465`](https://github.com/MoonshotAI/kimi-code/commit/658e4653fc535dad040ac3406d8ccace7a19077e) - Fix queued goals so failed promotion attempts do not lose or duplicate queued work.

- [#456](https://github.com/MoonshotAI/kimi-code/pull/456) [`3a98713`](https://github.com/MoonshotAI/kimi-code/commit/3a987130500fe5b403b696850165735c7d0ee076) - Show concise provider filtering errors when responses are blocked before visible output.

- [#442](https://github.com/MoonshotAI/kimi-code/pull/442) [`960a0e2`](https://github.com/MoonshotAI/kimi-code/commit/960a0e2885b5a6a32ccd62506e9dcf4e35206b6f) - Show "unknown command" instead of "too many arguments" when an invalid subcommand is entered.

- [#474](https://github.com/MoonshotAI/kimi-code/pull/474) [`658e465`](https://github.com/MoonshotAI/kimi-code/commit/658e4653fc535dad040ac3406d8ccace7a19077e) - Fix upcoming-goal queue handling while editing or pasting queued goals.

- [#457](https://github.com/MoonshotAI/kimi-code/pull/457) [`1fe5d55`](https://github.com/MoonshotAI/kimi-code/commit/1fe5d5549c84de17183c4c76a9713cd8538ca755) - Clamp OpenAI Chat Completions `xhigh` and `max` thinking effort to `high` unless the model supports `xhigh` on `v1/chat/completions`.

- [#464](https://github.com/MoonshotAI/kimi-code/pull/464) [`4f9977d`](https://github.com/MoonshotAI/kimi-code/commit/4f9977d4dcd2df14e6a310396c37af170b2eac50) - Preserve thinking effort when compacting long conversations.

- [#474](https://github.com/MoonshotAI/kimi-code/pull/474) [`658e465`](https://github.com/MoonshotAI/kimi-code/commit/658e4653fc535dad040ac3406d8ccace7a19077e) - Ask before starting goals in YOLO mode so users can switch to Auto for unattended work.

- [#461](https://github.com/MoonshotAI/kimi-code/pull/461) [`2af19e2`](https://github.com/MoonshotAI/kimi-code/commit/2af19e29b9f49163b23cade71d3bcaa6d0b11773) - Refresh provider model metadata when capabilities change without model ID changes.

- [#474](https://github.com/MoonshotAI/kimi-code/pull/474) [`658e465`](https://github.com/MoonshotAI/kimi-code/commit/658e4653fc535dad040ac3406d8ccace7a19077e) - Start upcoming goals immediately when there is no active goal to wait for.
  Support multiline edits when managing upcoming goals.

- [#474](https://github.com/MoonshotAI/kimi-code/pull/474) [`658e465`](https://github.com/MoonshotAI/kimi-code/commit/658e4653fc535dad040ac3406d8ccace7a19077e) - Highlight goal queue subcommands while typing slash commands.

## 0.10.1

### Patch Changes

- [#443](https://github.com/MoonshotAI/kimi-code/pull/443) [`15a4c64`](https://github.com/MoonshotAI/kimi-code/commit/15a4c64e5cea45c9f72d8c889f306f1f964a8ac6) - Fix a crash when starting a goal in the TUI.

## 0.10.0

### Minor Changes

- [#433](https://github.com/MoonshotAI/kimi-code/pull/433) [`85338e9`](https://github.com/MoonshotAI/kimi-code/commit/85338e9f7df5d98234fd42891e9bf2a2e6ad767b) - Add the built-in `update-config` skill — you can now have Kimi edit its own config files.

- [#420](https://github.com/MoonshotAI/kimi-code/pull/420) [`86a42a2`](https://github.com/MoonshotAI/kimi-code/commit/86a42a26a1e01f1748a937031fa76ebeaa1e28a8) - Add persistent experimental feature toggles and a TUI panel that applies confirmed changes by reloading the current session.

- [#383](https://github.com/MoonshotAI/kimi-code/pull/383) [`15d71b5`](https://github.com/MoonshotAI/kimi-code/commit/15d71b5130d949c35d9dc2641e807e08d72dce48) - Add /reload to reload the current session and apply updated config files, plus /reload-tui to reload only TUI preferences.

- [#393](https://github.com/MoonshotAI/kimi-code/pull/393) [`beb12ac`](https://github.com/MoonshotAI/kimi-code/commit/beb12ac0216818a5c5eda24fb304e4ab01792784) - Users now can prepare several goals for the agent to work on sequentially. The agent will pick up the next goal from the queue once the current goal is completed. Use `/goal next <objective>` to queue a goal and `/goal next manage` to review and change the queue interactively.

- [#431](https://github.com/MoonshotAI/kimi-code/pull/431) [`6a4e4c7`](https://github.com/MoonshotAI/kimi-code/commit/6a4e4c75d4bf6db3fefbb5c115d7a7c324bcae16) - Add a doctor command for validating Kimi Code configuration files.

### Patch Changes

- [#393](https://github.com/MoonshotAI/kimi-code/pull/393) [`beb12ac`](https://github.com/MoonshotAI/kimi-code/commit/beb12ac0216818a5c5eda24fb304e4ab01792784) - Stop carrying active and queued goals into forked sessions.

- [#408](https://github.com/MoonshotAI/kimi-code/pull/408) [`6303bd2`](https://github.com/MoonshotAI/kimi-code/commit/6303bd2936ae168c674af6e685b0eed5a890c42f) - Point session error diagnostics to the `/export-debug-zip` command.

- [#398](https://github.com/MoonshotAI/kimi-code/pull/398) [`b2801c4`](https://github.com/MoonshotAI/kimi-code/commit/b2801c4dbfe3f7e13f5468bfba1555fa12d1707c) - Set terminal tab titles without renaming the running process.

- [#403](https://github.com/MoonshotAI/kimi-code/pull/403) [`d645d7e`](https://github.com/MoonshotAI/kimi-code/commit/d645d7e443857b3c974b9fd6065027c0f0cd6953) - Start automatic background updates as soon as startup's fresh update check finds a newer version.

- [#387](https://github.com/MoonshotAI/kimi-code/pull/387) [`6e74027`](https://github.com/MoonshotAI/kimi-code/commit/6e74027fdc48ad124b2a62465bb5fd07e84d4712) - Lowercase the stale file content message in edit tool errors.

- [#428](https://github.com/MoonshotAI/kimi-code/pull/428) [`853c5fc`](https://github.com/MoonshotAI/kimi-code/commit/853c5fc43741582ecbde3b4fccf82cddffe3626e) - Ensure Nix-packaged CLI builds can find ripgrep and fd.

- [#411](https://github.com/MoonshotAI/kimi-code/pull/411) [`4598262`](https://github.com/MoonshotAI/kimi-code/commit/459826292f855592288bcfddaa1c72529a6d8c64) - Normalize malformed Responses stream rate limit errors as provider rate limit failures.

- [#405](https://github.com/MoonshotAI/kimi-code/pull/405) [`07e2e0f`](https://github.com/MoonshotAI/kimi-code/commit/07e2e0f094fcbc8a6026eb53f5a70cc437bf7c52) - Refresh the update target before showing foreground update prompts so the displayed version matches the install.

- [#399](https://github.com/MoonshotAI/kimi-code/pull/399) [`232ed87`](https://github.com/MoonshotAI/kimi-code/commit/232ed874d41de777e6ff9c539ac22d830d0b5c3a) - Keep managed OAuth credentials scoped to their configured authentication and API endpoints.

- [#407](https://github.com/MoonshotAI/kimi-code/pull/407) [`07609b4`](https://github.com/MoonshotAI/kimi-code/commit/07609b41a31499bb5c7811dbab71fa427e621efc) - Set the CLI process title to kimi-code during startup.

- [#419](https://github.com/MoonshotAI/kimi-code/pull/419) [`d0f8e24`](https://github.com/MoonshotAI/kimi-code/commit/d0f8e24e9b4d2c6dd68d93bc804a4390bf661c10) - Document the Git Bash prerequisite for Windows installs.

- [#430](https://github.com/MoonshotAI/kimi-code/pull/430) [`be0da5f`](https://github.com/MoonshotAI/kimi-code/commit/be0da5ff39641e117d60045a43a7d5d2e0b85b75) - Fail early when Git Bash is missing on Windows before starting CLI sessions.

## 0.9.0

### Minor Changes

- [#368](https://github.com/MoonshotAI/kimi-code/pull/368) [`3eafa79`](https://github.com/MoonshotAI/kimi-code/commit/3eafa79f39c06b67d18bd2c1fd5321d2d889ed90) - Add `@moonshot-ai/acp-adapter` and the `kimi acp` subcommand: kimi-code now speaks [Agent Client Protocol 0.23](https://agentclientprotocol.com/) over stdio so IDEs (Zed, JetBrains AI Chat, custom clients) can drive sessions directly — coverage matrix, Zed configuration and breaking pre-release notes are in [kimi acp Subcommand Page](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html).

- [#338](https://github.com/MoonshotAI/kimi-code/pull/338) [`ba7dd73`](https://github.com/MoonshotAI/kimi-code/commit/ba7dd736a3b295b2a29c229a944208c232d51458) - Add `/btw` for side-channel conversations without steering the active main turn.

- [#357](https://github.com/MoonshotAI/kimi-code/pull/357) [`179aecf`](https://github.com/MoonshotAI/kimi-code/commit/179aecf42379e8ef4091f5351c91cd460ba11bdd) - Log enabled experimental flags at startup.

- [#378](https://github.com/MoonshotAI/kimi-code/pull/378) [`e0d28b4`](https://github.com/MoonshotAI/kimi-code/commit/e0d28b4941ad6f16e69bdf56a4185655feec5320) - Allow `/btw` to open the side-channel panel before entering a question.

### Patch Changes

- [#246](https://github.com/MoonshotAI/kimi-code/pull/246) [`7d1f889`](https://github.com/MoonshotAI/kimi-code/commit/7d1f889d3dc123f44a8d14543e5aaf8aeef2c752) - Fix external editor (Ctrl+G) on Windows by removing `/bin/sh` dependency and using platform-aware shell quoting for temp file paths.

- [#365](https://github.com/MoonshotAI/kimi-code/pull/365) [`6a22523`](https://github.com/MoonshotAI/kimi-code/commit/6a2252343a0d624b326b2d369ec908bc8d60092d) - Fix goal budget tool schemas for OpenAI-compatible providers.

- [#365](https://github.com/MoonshotAI/kimi-code/pull/365) [`6a22523`](https://github.com/MoonshotAI/kimi-code/commit/6a2252343a0d624b326b2d369ec908bc8d60092d) - Use the OpenAI completion token field required by newer Chat Completions models.

- [#380](https://github.com/MoonshotAI/kimi-code/pull/380) [`8639105`](https://github.com/MoonshotAI/kimi-code/commit/86391053139ad4ea437afe79f472412fb1b106a1) - Resume saved subagents lazily when they are accessed.

- [#339](https://github.com/MoonshotAI/kimi-code/pull/339) [`a6b16ce`](https://github.com/MoonshotAI/kimi-code/commit/a6b16ce6b4bdc20ed33888975c7da7ff1919e22f) - Allow SDK runtime creation to use a separate RPC client while preserving local CLI startup.

- [#363](https://github.com/MoonshotAI/kimi-code/pull/363) [`90879f3`](https://github.com/MoonshotAI/kimi-code/commit/90879f37af2ddb941223d293a67615f8f557e3af) - Unify the interaction and visuals across TUI dialogs and selectors.

- [#365](https://github.com/MoonshotAI/kimi-code/pull/365) [`6a22523`](https://github.com/MoonshotAI/kimi-code/commit/6a2252343a0d624b326b2d369ec908bc8d60092d) - Use configured model output limits for completion token caps.

## 0.8.0

### Minor Changes

- [#319](https://github.com/MoonshotAI/kimi-code/pull/319) [`fe7db4a`](https://github.com/MoonshotAI/kimi-code/commit/fe7db4a7e361b83194eb1ebb52d27daed53be532) - Append the current todo list as markdown to compaction summaries before writing them to history.

- [#334](https://github.com/MoonshotAI/kimi-code/pull/334) [`eeefa98`](https://github.com/MoonshotAI/kimi-code/commit/eeefa98083e9d037d2ba7c59de9e5eb51b19fdd7) - Add background automatic upgrades, which can be disabled in tui.toml.

- [#270](https://github.com/MoonshotAI/kimi-code/pull/270) [`ac37d74`](https://github.com/MoonshotAI/kimi-code/commit/ac37d7448458fdb73fbe00e35856dcf44a13f734) - Add experimental goal mode for longer tasks that need more than one turn. Turn it on with `KIMI_CODE_EXPERIMENTAL_GOAL_COMMAND=1` before you start Kimi.

  Use `/goal <objective>` in the TUI when you want Kimi to keep working on one task across turns. For example:

  ```text
  /goal Fix the failing checkout test
  ```

  Kimi shows the goal in the TUI and keeps progress visible while it works. Use `/goal status`, `/goal pause`, `/goal resume`, `/goal cancel`, and `/goal replace <objective>` to manage the goal. This feature is still experimental. Try it and tell us what would make it more useful.

- [#315](https://github.com/MoonshotAI/kimi-code/pull/315) [`191059d`](https://github.com/MoonshotAI/kimi-code/commit/191059d40049d3bfd07661ac03bb961eac1407f7) - Add background structured questions so agents can continue while waiting for user answers.

- [#313](https://github.com/MoonshotAI/kimi-code/pull/313) [`3c5dee8`](https://github.com/MoonshotAI/kimi-code/commit/3c5dee8836ac823fce01707f60b9c095a963060e) - Add `kimi provider` CLI subcommand with `add`, `remove`, `list`, and `catalog list` / `catalog add` actions, so providers from a custom registry (api.json) or the public models.dev catalog can be imported and managed without launching the TUI.

- [#277](https://github.com/MoonshotAI/kimi-code/pull/277) [`a217ff0`](https://github.com/MoonshotAI/kimi-code/commit/a217ff09aad0665b1501b156c2cc1f186b876087) - Add `/undo` slash command to withdraw the last prompt from conversation history, and keep replay records in sync when a prompt is undone.

- [#334](https://github.com/MoonshotAI/kimi-code/pull/334) [`eeefa98`](https://github.com/MoonshotAI/kimi-code/commit/eeefa98083e9d037d2ba7c59de9e5eb51b19fdd7) - Add a `kimi upgrade` command for manually checking and upgrade Kimi Code CLI.

- [#336](https://github.com/MoonshotAI/kimi-code/pull/336) [`7cda9c3`](https://github.com/MoonshotAI/kimi-code/commit/7cda9c3866bad6b3ce8f95c383a111e1ee5e9325) - Add approval lifecycle hook events for observing pending and completed permission prompts.

### Patch Changes

- [#285](https://github.com/MoonshotAI/kimi-code/pull/285) [`573c56e`](https://github.com/MoonshotAI/kimi-code/commit/573c56e829a10e8a45738a37250d8c15f4ab8d8d) - Consolidate background task management under the agent background runtime.

- [#314](https://github.com/MoonshotAI/kimi-code/pull/314) [`6de3d97`](https://github.com/MoonshotAI/kimi-code/commit/6de3d97d82e2c585035d1d7f969a3504f712df21) - Prevent modified keyboard release sequences from appearing after exiting the CLI.

- [#335](https://github.com/MoonshotAI/kimi-code/pull/335) [`7284f30`](https://github.com/MoonshotAI/kimi-code/commit/7284f30479142fd66b1e8a731fd00198b1e8684f) - Fix custom registry provider handling during re-import. Prevent loss of multi-provider entries and remove stale providers along with their model aliases and default model references.

- [#311](https://github.com/MoonshotAI/kimi-code/pull/311) [`80164c2`](https://github.com/MoonshotAI/kimi-code/commit/80164c2e975ba82f7c915dc3fce6cb00b9d29f6e) - Normalize glob patterns before brace expansion to prevent incorrect path matching.

- [#247](https://github.com/MoonshotAI/kimi-code/pull/247) [`58e2915`](https://github.com/MoonshotAI/kimi-code/commit/58e2915c0f726747a94a8dc5a9eda001ef0d4009) - Fix a crash in the `/sessions` picker on very narrow terminals by clamping every rendered line to the terminal width.

- [#317](https://github.com/MoonshotAI/kimi-code/pull/317) [`1f8c36a`](https://github.com/MoonshotAI/kimi-code/commit/1f8c36af288ca6120d620f3944c921bc4f0f77ce) - Fix tool output preview rendering: trim trailing empty lines, append ellipsis to multi-line Bash command headers, and truncate long single-line output by visual wrapped lines instead of raw newline count.

- [#145](https://github.com/MoonshotAI/kimi-code/pull/145) [`d912053`](https://github.com/MoonshotAI/kimi-code/commit/d912053b0d3983f4e67450c347616086cfbd1fe7) - Fix Git Bash path detection on Windows by also searching `usr\bin\bash.exe` locations, which is where bash lives in many Git for Windows installations where `bin\bash.exe` does not exist.

- [#310](https://github.com/MoonshotAI/kimi-code/pull/310) [`a4511ff`](https://github.com/MoonshotAI/kimi-code/commit/a4511ffc87a1414cb8a5295eeef1103b9ed59645) - Show the full model name in the footer status bar instead of truncating the provider prefix.

- [#283](https://github.com/MoonshotAI/kimi-code/pull/283) [`91b292e`](https://github.com/MoonshotAI/kimi-code/commit/91b292e898e9d97b0501cf787919d7f1a90c89d8) - Allow glob searches to target explicit absolute paths outside the workspace.

- [#223](https://github.com/MoonshotAI/kimi-code/pull/223) [`811f252`](https://github.com/MoonshotAI/kimi-code/commit/811f252625bc20a27687b11754b18cc68c7d50dc) - Show MCP server summary in the welcome panel and add configuration hints in the /mcp command output.

- [#229](https://github.com/MoonshotAI/kimi-code/pull/229) [`fb35bca`](https://github.com/MoonshotAI/kimi-code/commit/fb35bca032486eaefb7b9d7b612d353033e0922c) - Replace chalk named color with theme-aware hex in session-directory warning.

- [#303](https://github.com/MoonshotAI/kimi-code/pull/303) [`3d7e20e`](https://github.com/MoonshotAI/kimi-code/commit/3d7e20e6978cb35787738e12f6f352fbc2733582) - Point users to `/provider` instead of the removed `/connect` command in the welcome screen and the no-models-configured hint.

- [#135](https://github.com/MoonshotAI/kimi-code/pull/135) [`0071b63`](https://github.com/MoonshotAI/kimi-code/commit/0071b63fc83821430472e11db3c6aa613c0bdf7e) - Fix slash-activated skills not being recognized by the model due to missing system reminder wrapper.

- [#330](https://github.com/MoonshotAI/kimi-code/pull/330) [`7a47045`](https://github.com/MoonshotAI/kimi-code/commit/7a47045af2790eba0e68d5406c670ac759b21755) - Allow subagents to use custom tools registered on their parent agent.

- [#333](https://github.com/MoonshotAI/kimi-code/pull/333) [`1178c5c`](https://github.com/MoonshotAI/kimi-code/commit/1178c5cd148d9d5851574afaafb986be1dfe9b63) - Remind the model to refresh TodoList during long-running tasks and strengthen TodoList progress-tracking guidance.

- [#327](https://github.com/MoonshotAI/kimi-code/pull/327) [`8809f3e`](https://github.com/MoonshotAI/kimi-code/commit/8809f3eb114172ac64cefe43bbf9b9257c5245c0) - Fix cross-provider replay failures from incompatible tool call IDs and unsigned Claude thinking history.

## 0.7.0

### Minor Changes

- [#232](https://github.com/MoonshotAI/kimi-code/pull/232) [`a24bfb1`](https://github.com/MoonshotAI/kimi-code/commit/a24bfb1df38e58120827a1d8ed881724af2e7b23) - Add `KIMI_MODEL_ADAPTIVE_THINKING` (and a matching `adaptive_thinking` model-alias field) to force adaptive thinking (`thinking: { type: 'adaptive' }`) on or off, overriding the Anthropic model-name version inference. This lets custom-named compatible endpoints that back an adaptive-capable model opt in even when the model name does not encode a parseable Claude version.

- [#264](https://github.com/MoonshotAI/kimi-code/pull/264) [`42bb914`](https://github.com/MoonshotAI/kimi-code/commit/42bb9141d8ee7023639f943dd4c6a0f6c8fa8945) - Add `/provider` command for managing AI providers, support custom registry imports, and introduce a tabbed model selector.

- [#204](https://github.com/MoonshotAI/kimi-code/pull/204) [`ee69d0a`](https://github.com/MoonshotAI/kimi-code/commit/ee69d0ac29f56bde4957c14767d7ca436697d9cf) - Render scheduled reminders distinctly in the TUI, expose cron fired events to SDK clients, and report cron fire times with local timezone offsets.

### Patch Changes

- [#282](https://github.com/MoonshotAI/kimi-code/pull/282) [`a580cd3`](https://github.com/MoonshotAI/kimi-code/commit/a580cd3a98664e18642e0e856aeaa9b71ba93516) - Fix glob pattern backslash escaping and include match count in truncation messages.

- [#260](https://github.com/MoonshotAI/kimi-code/pull/260) [`178827d`](https://github.com/MoonshotAI/kimi-code/commit/178827db47f183df783ba63bf8f1c338f2cbd7e6) - Polish a small TUI visual interaction.

- [#267](https://github.com/MoonshotAI/kimi-code/pull/267) [`e2e1728`](https://github.com/MoonshotAI/kimi-code/commit/e2e17289fca9bcb23f05cd77f7bcb9cba5db0325) - Report truncated compaction summaries clearly and apply valid completion token budgets across supported providers.

- [#274](https://github.com/MoonshotAI/kimi-code/pull/274) [`a1dfbfe`](https://github.com/MoonshotAI/kimi-code/commit/a1dfbfeb16bcad0c2c8faa232d6d1ce4a2681d57) - Clarify Kimi Platform API key login labels and prompt details.

## 0.6.0

### Minor Changes

- [#212](https://github.com/MoonshotAI/kimi-code/pull/212) [`2bbea75`](https://github.com/MoonshotAI/kimi-code/commit/2bbea75ee4c0b11f12d2921061774426df40479a) - Add a `KIMI_MODEL_*` environment-variable channel that lets you run Kimi Code against a specific model (provider type, base URL, API key, context size, capabilities, and thinking settings) without editing `config.toml`.

- [#221](https://github.com/MoonshotAI/kimi-code/pull/221) [`bab2da7`](https://github.com/MoonshotAI/kimi-code/commit/bab2da7b1c785d6deba25decb1411f8f5a70de8c) - Install plugins directly from GitHub repository URLs, and surface each install's origin and trust level (kimi-official, curated, third-party) in the plugin manager.

- [#118](https://github.com/MoonshotAI/kimi-code/pull/118) [`8913440`](https://github.com/MoonshotAI/kimi-code/commit/891344054111a05171963cfa524ef749c2855321) - Support querying sessions by sessionId or workDir in listSessions, and show a helpful cd command when resuming a session from a different working directory.

- [#186](https://github.com/MoonshotAI/kimi-code/pull/186) [`537cf20`](https://github.com/MoonshotAI/kimi-code/commit/537cf20d18b26d4238f963f793f8a8ef085ac97e) - Remove the default per-turn step limit of 1000. Users can still set `max_steps_per_turn` in config to enforce a custom limit.

### Patch Changes

- [#197](https://github.com/MoonshotAI/kimi-code/pull/197) [`f3269ea`](https://github.com/MoonshotAI/kimi-code/commit/f3269eacb9da9a6b66f578a864d0b9bdfb1d6d81) - Show the real terminal status of background agents in the transcript so lost, failed, and killed ones no longer appear as completed, and include the resume agent id and recovery instructions in the failure notification so the model can resume reliably.

- [#211](https://github.com/MoonshotAI/kimi-code/pull/211) [`54590d3`](https://github.com/MoonshotAI/kimi-code/commit/54590d3d464b05eed0837a725b37f3aa491c09af) - Back off failed compaction retries by a fixed slice of the model context window.

- [#167](https://github.com/MoonshotAI/kimi-code/pull/167) [`b5981a5`](https://github.com/MoonshotAI/kimi-code/commit/b5981a523b66ff2fd5f09a7e66075628b94683c8) - Introduce `ModelProvider` interface and `SingleModelProvider` to decouple `Agent` from `ProviderManager`.

- [#213](https://github.com/MoonshotAI/kimi-code/pull/213) [`2388f20`](https://github.com/MoonshotAI/kimi-code/commit/2388f20bb3d039e89caefca159801059b90dc64a) - Handle context overflow errors consistently across provider responses.

- [#214](https://github.com/MoonshotAI/kimi-code/pull/214) [`caaa6d8`](https://github.com/MoonshotAI/kimi-code/commit/caaa6d83ee262ba4c954386458ee13aacdb26e1a) - Fix the native self-updater reporting a successful update when the install command actually failed.

- [#202](https://github.com/MoonshotAI/kimi-code/pull/202) [`14a0348`](https://github.com/MoonshotAI/kimi-code/commit/14a03488555682dde4bcd74aadf79f60a9827304) - Fix footer leaking onto the terminal when resuming a non-existent session.

- [#198](https://github.com/MoonshotAI/kimi-code/pull/198) [`8c77cfa`](https://github.com/MoonshotAI/kimi-code/commit/8c77cfab62617e07b38f8514a8ef7cddfd9f1069) - Fix automatic ripgrep installation when temporary files are on another filesystem.

- [#199](https://github.com/MoonshotAI/kimi-code/pull/199) [`588145d`](https://github.com/MoonshotAI/kimi-code/commit/588145dc9b266456bdb1d739975a5b9cf33d70ae) - Expand the footer's rotating tips to surface more commands and shortcuts, featuring newer and important ones more prominently.

- [#192](https://github.com/MoonshotAI/kimi-code/pull/192) [`64964a0`](https://github.com/MoonshotAI/kimi-code/commit/64964a0dda98fc2db5e15ba923ea9414c78e0009) - Improve the usage information display in the TUI.

- [#195](https://github.com/MoonshotAI/kimi-code/pull/195) [`3a0e060`](https://github.com/MoonshotAI/kimi-code/commit/3a0e06031ac6dfde148f64906a06cfe820ad9c63) - Project persisted hook and blocked prompt messages into model context.

- [#221](https://github.com/MoonshotAI/kimi-code/pull/221) [`bab2da7`](https://github.com/MoonshotAI/kimi-code/commit/bab2da7b1c785d6deba25decb1411f8f5a70de8c) - Restrict plugin trust badges to Kimi-hosted plugin CDN URL patterns.

- [#207](https://github.com/MoonshotAI/kimi-code/pull/207) [`e280f33`](https://github.com/MoonshotAI/kimi-code/commit/e280f33daf7fbf1271c872dcb224737ec9518f73) - Recover from provider model token limit errors during long conversations.

- [#201](https://github.com/MoonshotAI/kimi-code/pull/201) [`3da4dae`](https://github.com/MoonshotAI/kimi-code/commit/3da4daeadee39573c7eeede30fa9465b411be3e2) - Automatically retry when a model response stream is dropped mid-flight (a `terminated` error) instead of failing the turn.

- [#190](https://github.com/MoonshotAI/kimi-code/pull/190) [`1873859`](https://github.com/MoonshotAI/kimi-code/commit/1873859b0ef093a956dfd19e1530e920e7118160) - Slim the LLM diagnostic logs with fewer, more compact fields.

- [#185](https://github.com/MoonshotAI/kimi-code/pull/185) [`114777e`](https://github.com/MoonshotAI/kimi-code/commit/114777e859680f807375760271533e2dc396af5d) - Split `RuntimeConfig` into `Kaos` and `ToolServices` and update all references accordingly.

- [#189](https://github.com/MoonshotAI/kimi-code/pull/189) [`564721f`](https://github.com/MoonshotAI/kimi-code/commit/564721fe16e582b2774835b01dec799cbb1d0122) - Clarify subagent and background task stop messages as user-initiated.

- [#206](https://github.com/MoonshotAI/kimi-code/pull/206) [`07d51e4`](https://github.com/MoonshotAI/kimi-code/commit/07d51e4add6ee23a56fb8745aa7754f05f3d6d36) - Relocate shared tool service typing to the tool support layer.

- [#215](https://github.com/MoonshotAI/kimi-code/pull/215) [`b9860e9`](https://github.com/MoonshotAI/kimi-code/commit/b9860e9f6ec65eb5dfdabbad54f1a87d69f4f00a) - Align the datasource plugin with the generic two-tool workflow.

- [#200](https://github.com/MoonshotAI/kimi-code/pull/200) [`5159af3`](https://github.com/MoonshotAI/kimi-code/commit/5159af341c7d388a158e41afb470a2281333f329) - Keep blocked prompt hook conversations available to subsequent model turns.

## 0.5.0

### Minor Changes

- [#163](https://github.com/MoonshotAI/kimi-code/pull/163) [`07dd604`](https://github.com/MoonshotAI/kimi-code/commit/07dd604c3c7f453dfb0c0a601bb1c44a8114bb3b) - Add `/auto` slash command and `--auto` CLI flag for auto permission mode.

- [#157](https://github.com/MoonshotAI/kimi-code/pull/157) [`971fce6`](https://github.com/MoonshotAI/kimi-code/commit/971fce6e528c2b210df1852d7cd12bcda71014fd) - Add scheduled tasks:

  You can now ask the agent to remind you at a specific time, run a task on a recurring cron schedule (for example, check a deploy every 5 minutes or run a daily report every weekday at 9am), or come back on its own in a few minutes to continue what it was doing.

  Schedules use the standard 5-field cron syntax.

### Patch Changes

- [#162](https://github.com/MoonshotAI/kimi-code/pull/162) [`f3c1015`](https://github.com/MoonshotAI/kimi-code/commit/f3c1015b677d40fb94957ab121da5e14480a890f) - Add a clickable changelog link to the update prompt.

- [#150](https://github.com/MoonshotAI/kimi-code/pull/150) [`8b5a251`](https://github.com/MoonshotAI/kimi-code/commit/8b5a25161ceac02894d1a09c78a5aa883e460c8e) - Show the full Bash command when expanding a Bash tool card with `ctrl+o`. The header still truncates long commands at 60 chars, but the expanded view now reveals the complete multi-line command above the output.

- [#158](https://github.com/MoonshotAI/kimi-code/pull/158) [`d1f9a83`](https://github.com/MoonshotAI/kimi-code/commit/d1f9a83d7af16ab78b7da571b3de146767864f3a) - Shorten the session title written to the terminal window/tab from 80 to 32 characters so long first messages and pasted content no longer stretch the tab bar past readable width.

- [#146](https://github.com/MoonshotAI/kimi-code/pull/146) [`76cbf86`](https://github.com/MoonshotAI/kimi-code/commit/76cbf86e2035f905242d30009052254eee52bcf8) - Cap the inline todo panel at five rows and show a `+N more` indicator so long task lists no longer fill the screen.

- [#120](https://github.com/MoonshotAI/kimi-code/pull/120) [`8515472`](https://github.com/MoonshotAI/kimi-code/commit/85154724764a3478bfc0ef40d8b5a1def5063ec7) - Fix compaction to handle edge cases where no messages are compactable and improve retry logic.

- [#159](https://github.com/MoonshotAI/kimi-code/pull/159) [`c88b7bf`](https://github.com/MoonshotAI/kimi-code/commit/c88b7bf0efcf6f0e5f904c20471ab865cb912e40) - Fix official datasource tools to preserve complete responses and write returned result files.

- [#124](https://github.com/MoonshotAI/kimi-code/pull/124) [`3e72f25`](https://github.com/MoonshotAI/kimi-code/commit/3e72f25ad93dac02456ebb1e29d80cf904258c14) - Fix migration mapping the legacy `default_yolo` key to the dead `yolo` field instead of `default_permission_mode`.

- [#164](https://github.com/MoonshotAI/kimi-code/pull/164) [`0a76658`](https://github.com/MoonshotAI/kimi-code/commit/0a766584cba68b2e906a5528c286a8481bd47ed3) - Clarify plugin manager keyboard shortcuts and show plugin state changes inline.

- [#142](https://github.com/MoonshotAI/kimi-code/pull/142) [`dad2b87`](https://github.com/MoonshotAI/kimi-code/commit/dad2b87ceeb054204027709751f72baadf04b708) - Refactor TUI code structure.

- [#166](https://github.com/MoonshotAI/kimi-code/pull/166) [`92e1d8c`](https://github.com/MoonshotAI/kimi-code/commit/92e1d8c72bfb1ab31a46608120670698bbf582b8) - Report discovered plugin skills in plugin manager summaries.

- [#139](https://github.com/MoonshotAI/kimi-code/pull/139) [`50251a1`](https://github.com/MoonshotAI/kimi-code/commit/50251a136093c27c0d69a730b267b746dea47468) - Show file content and diff in Write and Edit approval prompts, and open them in a dedicated full-screen viewer on ctrl+e instead of expanding inline.

- [#117](https://github.com/MoonshotAI/kimi-code/pull/117) [`a6d379b`](https://github.com/MoonshotAI/kimi-code/commit/a6d379b2ceea4bf988517bdf357d1931a1fb1f05) - Offload large base64 media payloads from wire.jsonl into external blob files to reduce wire size and memory pressure during session replay. Includes an in-memory read-through cache on `BlobStore` so repeated rehydration avoids redundant disk reads.

- [#150](https://github.com/MoonshotAI/kimi-code/pull/150) [`8b5a251`](https://github.com/MoonshotAI/kimi-code/commit/8b5a25161ceac02894d1a09c78a5aa883e460c8e) - Wrap long question, body, and option text in the AskUserQuestion dialog instead of truncating with an ellipsis. The question prompt, body description, option label, option description, and submit-tab review entries now flow onto multiple lines with a hanging indent.

## 0.4.0

### Minor Changes

- [#116](https://github.com/MoonshotAI/kimi-code/pull/116) [`2c7a8cc`](https://github.com/MoonshotAI/kimi-code/commit/2c7a8cc010a7b8134c5f16185e031a6de4585165) - Expand folded paste markers on second paste. When the cursor is on a paste marker (e.g. `[paste [#1](https://github.com/MoonshotAI/kimi-code/issues/1) +15 lines]`) and the user pastes again, the marker expands back to the original content instead of inserting new clipboard data.

- [#26](https://github.com/MoonshotAI/kimi-code/pull/26) [`2b74025`](https://github.com/MoonshotAI/kimi-code/commit/2b74025302be9b42e68a15f33333c55d64a6c9e7) - Rework tool permissions: reads outside cwd no longer prompt, session approvals match the exact call, and path-based rules are case-insensitive.

- [#119](https://github.com/MoonshotAI/kimi-code/pull/119) [`ebf6e81`](https://github.com/MoonshotAI/kimi-code/commit/ebf6e8181ea20a0fcf6a609195ccf5b6cc2a665a) - Add user-global plugin installation, interactive plugin management, plugin-provided skills, and plugin-owned MCP servers.

- [#112](https://github.com/MoonshotAI/kimi-code/pull/112) [`d03f6f4`](https://github.com/MoonshotAI/kimi-code/commit/d03f6f4fa582314a4330d0049fed6a0baae7271a) - Add `/export-debug-zip` slash command to export the current session as a debug ZIP archive directly from the TUI.

- [#113](https://github.com/MoonshotAI/kimi-code/pull/113) [`028d069`](https://github.com/MoonshotAI/kimi-code/commit/028d069b12d8377c5c307b94f11f02233d9c0a26) - Add `/export-md` slash command to export the current session as a Markdown file.

### Patch Changes

- [#105](https://github.com/MoonshotAI/kimi-code/pull/105) [`d599183`](https://github.com/MoonshotAI/kimi-code/commit/d599183c8eccea813d7aa5ddd974e72139cbb63c) - Enhance `kimi export` to include more diagnostic information in the manifest.

- [#89](https://github.com/MoonshotAI/kimi-code/pull/89) [`61cae59`](https://github.com/MoonshotAI/kimi-code/commit/61cae592fac0f1d824ee28263375937452f719ff) - Prevent the TUI from crashing when pull request lookup fails during startup.

- [#97](https://github.com/MoonshotAI/kimi-code/pull/97) [`2e8c417`](https://github.com/MoonshotAI/kimi-code/commit/2e8c417818bb68a71789e4966f18c2be6d39d835) - Fix thinking spinner leaking past turn end when an empty thinking delta creates an orphaned thinking component.

- [#103](https://github.com/MoonshotAI/kimi-code/pull/103) [`73c4232`](https://github.com/MoonshotAI/kimi-code/commit/73c4232e711c8e7c701d21a07c7b6aace3476360) - Show the original session resume command after forking a session.

- [#88](https://github.com/MoonshotAI/kimi-code/pull/88) [`ce420bf`](https://github.com/MoonshotAI/kimi-code/commit/ce420bf1c6825080d4c7ec9e155f96039d3376e7) - Refactor TUI resume replay logic.

- [#119](https://github.com/MoonshotAI/kimi-code/pull/119) [`ebf6e81`](https://github.com/MoonshotAI/kimi-code/commit/ebf6e8181ea20a0fcf6a609195ccf5b6cc2a665a) - Restrict plugin zip installs to manifests at the archive root or a single wrapper directory.

- [#102](https://github.com/MoonshotAI/kimi-code/pull/102) [`6f55f1d`](https://github.com/MoonshotAI/kimi-code/commit/6f55f1d0aff12ce13cea616a1f37e6242beb2ff8) - Route session-tagged log entries exclusively to the session sink instead of duplicating them to the global sink. Consistently omit stable main-agent context keys from all session log lines that carry `agentId=main`.

- [#92](https://github.com/MoonshotAI/kimi-code/pull/92) [`4e458d6`](https://github.com/MoonshotAI/kimi-code/commit/4e458d63643a56a2fb1ba9f908c774e56eef1c75) - Use one retry classification for transient LLM failures across regular turns and compaction.

## 0.3.0

### Minor Changes

- [#76](https://github.com/MoonshotAI/kimi-code/pull/76) [`6f22ae4`](https://github.com/MoonshotAI/kimi-code/commit/6f22ae48f84a062a65dcaa9510ffe96f40ab503b) - /logout now opens a picker so you can choose which provider to log out of, instead of always logging out the one tied to the current model. The current provider is highlighted by default, so pressing Enter matches the previous behavior. The command is also available as /disconnect.

### Patch Changes

- [#62](https://github.com/MoonshotAI/kimi-code/pull/62) [`e2b2b46`](https://github.com/MoonshotAI/kimi-code/commit/e2b2b46fc9c1d6a0ada67c590b8aa56e77c9c513) - Make `AgentRecords` hold the `Agent` instance directly and inline the restore dispatch logic.

- [#73](https://github.com/MoonshotAI/kimi-code/pull/73) [`bddc60f`](https://github.com/MoonshotAI/kimi-code/commit/bddc60f0e9af44d326dc0759a60bce93187f8a7b) - Prevent running the `/model` and `/sessions` slash commands while streaming or compacting context.

- [#70](https://github.com/MoonshotAI/kimi-code/pull/70) [`d95b013`](https://github.com/MoonshotAI/kimi-code/commit/d95b01342a7921f0863ceb37abad7984d0245509) - Preserve catalog-declared interleaved reasoning fields for OpenAI-compatible models configured through `/connect`.

- [#78](https://github.com/MoonshotAI/kimi-code/pull/78) [`61f7d0e`](https://github.com/MoonshotAI/kimi-code/commit/61f7d0e7a2b9933bdbe7eef9177e67e7386154a2) - Make OpenAI-compatible reasoner models work out of the box for hand-written provider configs. The `openai` provider now auto-detects thinking on incoming responses by scanning the de facto field set (`reasoning_content`, `reasoning_details`, `reasoning`), serializes thinking back as `reasoning_content` by default, and auto-injects `reasoning_effort` whenever the conversation history contains prior thinking — so DeepSeek, Qwen, One API and other gateway-fronted services no longer require a hand-set `reasoning_key`. The `reasoning_key` model-alias field remains available as an explicit override for non-standard gateways.

- [#66](https://github.com/MoonshotAI/kimi-code/pull/66) [`8ddfc04`](https://github.com/MoonshotAI/kimi-code/commit/8ddfc0433e3a3a51f326116607d28b0f409e7d93) - Fix API key input dialog showing a masked dot in empty state.

- [#72](https://github.com/MoonshotAI/kimi-code/pull/72) [`0ce0072`](https://github.com/MoonshotAI/kimi-code/commit/0ce0072cb44ea2bd3a7ca9c54d141c150f0bbb77) - Fix user skills in ~/.agents/ not being loaded.

- [#86](https://github.com/MoonshotAI/kimi-code/pull/86) [`5e354d0`](https://github.com/MoonshotAI/kimi-code/commit/5e354d0cc89816228d08c3ded17e75201fb300de) - Restore real-time token display for running subagents in the TUI.

- [#57](https://github.com/MoonshotAI/kimi-code/pull/57) [`8fb61f9`](https://github.com/MoonshotAI/kimi-code/commit/8fb61f9a3ead02bbd79f3a5ab605aba26e1cb847) - Hide the todo panel on resume when all todos are already completed.

- [#83](https://github.com/MoonshotAI/kimi-code/pull/83) [`7d9216d`](https://github.com/MoonshotAI/kimi-code/commit/7d9216d5aa1e96734c46c8d5d810ec7ed27b2275) - Always emit a paired tool result when a tool returns a malformed or missing result, preventing the next request from failing with a missing tool_call_id error.

- [#81](https://github.com/MoonshotAI/kimi-code/pull/81) [`1fbefc9`](https://github.com/MoonshotAI/kimi-code/commit/1fbefc99398d4a8ebebb377ff7ca2846483d1a9a) - Improve the Write tool UX.

- [#79](https://github.com/MoonshotAI/kimi-code/pull/79) [`5a90b53`](https://github.com/MoonshotAI/kimi-code/commit/5a90b53b045099ecb582a36d546e90a3978f0a75) - Fix Plan mode session resets so new sessions no longer fail after plan review rejection and continue receiving events after setup errors.

- [#77](https://github.com/MoonshotAI/kimi-code/pull/77) [`fe60c21`](https://github.com/MoonshotAI/kimi-code/commit/fe60c215be8979f6abc8258e5255c66dd73d5a19) - Exit promptly when the controlling terminal goes away. The TUI now handles `SIGHUP` / `SIGTERM` and stdout/stderr `EIO` / `EPIPE` / `ENOTCONN` errors, preventing leftover `kimi` processes that pin a CPU core after the parent shell or multiplexer dies unexpectedly.

- [#85](https://github.com/MoonshotAI/kimi-code/pull/85) [`2bb50a3`](https://github.com/MoonshotAI/kimi-code/commit/2bb50a38d8379e2fac57547b1a563722f713c8fd) - Avoid overly small local completion caps that can truncate reasoning before summaries are produced.

## 0.2.0

### Minor Changes

- [#30](https://github.com/MoonshotAI/kimi-code/pull/30) [`a200a29`](https://github.com/MoonshotAI/kimi-code/commit/a200a297ac8986ec4baa8d2cdc881ef71bc3abfc) - Add a `/connect` command that configures a provider and model from a model catalog.

- [#30](https://github.com/MoonshotAI/kimi-code/pull/30) [`a200a29`](https://github.com/MoonshotAI/kimi-code/commit/a200a297ac8986ec4baa8d2cdc881ef71bc3abfc) - The `/connect` provider and model pickers now support type-to-search filtering, and long lists are paginated. The `/model` picker is also paginated when many models are configured.

- [#25](https://github.com/MoonshotAI/kimi-code/pull/25) [`c4dd1c7`](https://github.com/MoonshotAI/kimi-code/commit/c4dd1c7ff298290ee17d4a6676f93284621f32e8) - Flatten tool call data by inlining tool names and arguments at the top level, and limit legacy record migration so it only rewrites matching tool call payloads.

### Patch Changes

- [#9](https://github.com/MoonshotAI/kimi-code/pull/9) [`e503e69`](https://github.com/MoonshotAI/kimi-code/commit/e503e6963ab6cc6b4ed98c89389dbbb525fc6e9e) - Add `Ctrl-J` as an additional shortcut for inserting new lines in the TUI prompt.

- [#22](https://github.com/MoonshotAI/kimi-code/pull/22) [`2004aed`](https://github.com/MoonshotAI/kimi-code/commit/2004aedfe1d4e5e17762108bf48b7b9aa6d4e25b) - Add wire record migration handling during session replay.

- [#33](https://github.com/MoonshotAI/kimi-code/pull/33) [`ab4bd09`](https://github.com/MoonshotAI/kimi-code/commit/ab4bd090825cffbd7ab656b47840b0060d6cf601) - Report the macOS product version in OAuth device information instead of the Darwin kernel version.

- [#52](https://github.com/MoonshotAI/kimi-code/pull/52) [`064343a`](https://github.com/MoonshotAI/kimi-code/commit/064343a6e565a525fbf38b3a1f70f7ff0235a5ed) - Correct the `X-Msh-Platform` header value to `kimi_code_cli`.

- [#38](https://github.com/MoonshotAI/kimi-code/pull/38) [`e9e4a48`](https://github.com/MoonshotAI/kimi-code/commit/e9e4a48633f2d216672e8905b0235107b5cbe34a) - Clarify the prompt-mode error when no model is configured by pointing users to the login flow.

- [#13](https://github.com/MoonshotAI/kimi-code/pull/13) [`35726d7`](https://github.com/MoonshotAI/kimi-code/commit/35726d7a41d54a0e6cb19a21d16980fd462132e1) - Hide the empty current session from the sessions picker while keeping other empty sessions visible.

- [#31](https://github.com/MoonshotAI/kimi-code/pull/31) [`475ebad`](https://github.com/MoonshotAI/kimi-code/commit/475ebadc2070e3b878789f6a89ce191b1bd957a9) - Stop mentioning OAuth credentials in the migration UI — they are never migrated, so the previous "needs /login" notice misread as a failure. OAuth-only installs no longer trigger the migration screen.

- [#31](https://github.com/MoonshotAI/kimi-code/pull/31) [`475ebad`](https://github.com/MoonshotAI/kimi-code/commit/475ebadc2070e3b878789f6a89ce191b1bd957a9) - Migrate user skills from `~/.kimi/skills/` to `~/.kimi-code/skills/` during the first-launch migration; existing target skills are kept.

- [#30](https://github.com/MoonshotAI/kimi-code/pull/30) [`a200a29`](https://github.com/MoonshotAI/kimi-code/commit/a200a297ac8986ec4baa8d2cdc881ef71bc3abfc) - When no models are configured, `/model` and the welcome panel now point users to `/login` (for Kimi) and `/connect` (for other providers).

- [#11](https://github.com/MoonshotAI/kimi-code/pull/11) [`15b018f`](https://github.com/MoonshotAI/kimi-code/commit/15b018fc84a36a9ebde598970e5b44bebe5d68c6) - Surface API-provided error messages during feedback, usage, login, and model setup failures.

- [#24](https://github.com/MoonshotAI/kimi-code/pull/24) [`7858821`](https://github.com/MoonshotAI/kimi-code/commit/7858821f2f1fecc9de666780fc62434ca76dcc82) - Persist model selections from the terminal UI to the default configuration, and honor the configured default thinking state for new sessions.

- [#14](https://github.com/MoonshotAI/kimi-code/pull/14) [`0da6073`](https://github.com/MoonshotAI/kimi-code/commit/0da60730b9716c39a07e8a3a0a320e3af7ad30fa) - Move wire metadata handling into the record layer and keep persistence backends limited to storage operations.

- [#12](https://github.com/MoonshotAI/kimi-code/pull/12) [`89ea895`](https://github.com/MoonshotAI/kimi-code/commit/89ea8959eb9419d04e63645b4d89ca0e33f20d98) - Retry compaction responses that do not contain a summary before updating conversation history.

- [#29](https://github.com/MoonshotAI/kimi-code/pull/29) [`df7a9ca`](https://github.com/MoonshotAI/kimi-code/commit/df7a9cab606e0f152bc45b1d1645d76210b1e0c4) - Avoid CPU spikes from large streamed tool arguments and coalesce high-frequency streaming UI updates.

- [#47](https://github.com/MoonshotAI/kimi-code/pull/47) [`07ed2cf`](https://github.com/MoonshotAI/kimi-code/commit/07ed2cf9d4f01985c00c004b3bc0cc8d2587044b) - Emit session resume hint as a structured meta message in stream-json output format.

- [#49](https://github.com/MoonshotAI/kimi-code/pull/49) [`cf2227e`](https://github.com/MoonshotAI/kimi-code/commit/cf2227e8a5222ad9bd1167b573b62599d0efd906) - Resume sessions with a newer wire protocol version instead of failing. A warning is now shown in the TUI and records are replayed without migration.

- [#18](https://github.com/MoonshotAI/kimi-code/pull/18) [`a964bd2`](https://github.com/MoonshotAI/kimi-code/commit/a964bd2430a583ff0364fde19eafabda03b489ed) - Warn tmux users when extended key settings may prevent modified Enter shortcuts from working.

- [#17](https://github.com/MoonshotAI/kimi-code/pull/17) [`bfbd522`](https://github.com/MoonshotAI/kimi-code/commit/bfbd522a7160e597d673550f09fd4af089bfde34) - Let Kimi requests use the remaining context window for completion tokens by default while keeping explicit environment limits as hard caps.
