# Using Kimi Code in the browser

Kimi Code Web is the browser-based graphical interface built into Kimi Code CLI: run `kimi web` in a terminal, and you can start sessions, chat, handle approvals, and review file changes in a browser — a friendlier interface, while sessions and data still live entirely on your machine.

![Kimi Code Web UI](../../media/kimi-web-ui.jpg)

## Getting started

<div class="step">
<span class="step-num">1</span> <strong>Install Kimi Code CLI and log in</strong>

`kimi web` is a built-in CLI command — it isn't available without the CLI. See [Getting started](./getting-started.md) for installation and login.
</div>

<div class="step">
<span class="step-num">2</span> <strong>Run <code>kimi web</code> in a terminal</strong>

If you're already in the CLI, you can also type `/web` to hand the current session off to the browser.
</div>

<div class="step">
<span class="step-num">3</span> <strong>The web UI opens in your default browser once ready</strong>

The startup banner prints the access URL — if the browser doesn't open by itself, copy this URL and open it manually:

```text
Local:   http://127.0.0.1:58627/#token=...
Token:   ...
Stop:    Ctrl+C
```

::: warning
The `#token=` fragment is the access credential — don't share it. Stop the server with `Ctrl+C` in the terminal.
:::
</div>

### Startup options

| Option | Description |
| --- | --- |
| `--port <port>` | Bind port; defaults to `58627`, auto-increments when taken |
| `--host [host]` | Let phones, tablets, or other computers on the same LAN access the web address; you can also specify an IP, e.g. `--host 192.168.1.10` |
| `--no-open` | Don't open the browser when ready |
| `--log-level <level>` | Enable server logs at the given level; off by default |

### Common slash commands

| Slash command | Description |
| --- | --- |
| `/new` | Start a new session |
| `/goal` | Enter Goal mode and keep working toward the same objective across turns |
| `/compact` | Compact the current session's context |
| `/tower` | [Tower multi-agent collaboration](./tower.md) (experimental); `/tower <base-branch>` sets the base branch without sending an objective |
| `/export` | Export the session content and troubleshooting logs as a ZIP |
| `/remote-control` | Enable remote control to access the local web session remotely |

## Relationship with the CLI

The web UI and the CLI share the same login state, configuration (`config.toml`), and session data. Browser tab titles show the current project and session so you can distinguish tasks across tabs.

Sidebar pins, order and layout, and whether you finished onboarding are kept in `ui-preferences.json` in your data directory (`~/.kimi-code/ui-preferences.json` by default) rather than in the browser, so Web on another port, Desktop, and Remote Control all show the same ones. Settings a browser already had are carried over the first time it connects.

The web UI supports only a subset of the CLI's slash commands — see [Common slash commands](#common-slash-commands) above. Everything else usually has a point-and-click equivalent in the UI (the settings page, the model picker, the account menu, the task panel).

How the two sides compare:

<div class="feature-compare-table">

| Feature | CLI | Web | Notes |
| --- | --- | --- | --- |
| Streaming chat | ✓ | ✓ | Web renders rich formats incrementally (tables, code highlighting, diffs, tool cards) |
| Session management | ✓ | ✓ | Web lets you archive less-used sessions away; the archive page sorts them by time and you can restore them anytime; the Open / Done / Workspaces tabs are a Lab experiment (off by default) — enable them on the settings Lab page |
| Approvals | ✓ | ✓ | Web handles them with clicks in the UI — no commands needed |
| Background tasks | ✓ | ✓ | Web shows live progress in the task panel |
| Files and changes | ✓ | ✓ | Web has a changed-files summary card and per-file diffs |
| Settings | ✓ | ✓ | Web adds a settings UI (providers, account & usage, Lab experiments) |
| Mobile layout | — | ✓ | With LAN sharing on (`--host`), it works in phone browsers on the same network |

</div>

## Previewing documents

The file panel previews Office documents, PDF, CSV, images, audio, and video by default in the Web UI, desktop app, and [Remote Control web UI](./remote-control.md). No experimental setting is needed.

Clicking a file in the file tree keeps a tab named after the file. Clicking the same file again activates its existing tab and reloads the file content. You can switch, reorder, and close tabs individually, including in projects without a session. Switching tabs preserves the preview position of open files. Hidden audio and video pause; switch back to resume playback from the same position. Closing a tab releases its preview resources.

Maximize a file, diff, dashboard, or other preview panel in the desktop app or Web UI, then click the "Tell Kimi what to do" capsule at the bottom to show the current main conversation's history and message box. Scroll up to read previous messages and load older history as needed. Switching between these preview tabs preserves your unsent draft and whether the overlay is expanded or collapsed; collapsing it also keeps your draft.

Browser and terminal panels are available only in the desktop app and use the same capsule. Browser chat floats over the original webpage. Expanding or collapsing it preserves the webpage's dimensions and scroll position, and the webpage outside the overlay remains clickable, editable, and scrollable.

You can send messages, stop the current response, and handle approvals in the overlay. Approval requests and questions that need your response open it automatically. Side chats keep their own message box. The overlay is not shown in the mobile layout.

Before a session has started, your first message creates one in the current project. The usual [permission modes](./interaction.md#the-three-permission-modes) and project trust checks still apply.

| Type | Supported formats |
| --- | --- |
| Documents and spreadsheets | DOCX, XLSX, PPTX, PDF, CSV |
| Images | PNG, JPEG, GIF, WebP, SVG, AVIF, BMP, ICO |
| Audio | MP3, WAV, M4A, AAC, OGG, FLAC, Opus |
| Video | MP4, WebM, OGV |

Audio and video use the browser's playback capabilities. Playback depends on the file's codecs and browser support; for example, prefer H.264 video and AAC audio in MP4 files. Unsupported codecs show an error, and the original file remains available to download. Media does not autoplay and is read on demand during playback and seeking. If another app changes the file while it is open, click it again in the file tree to reload its content. After more than 24 hours offline or asleep, you may need to close and reopen the tab.

Previews are read-only, leave the original file unchanged, and do not use a third-party document conversion service. The download button saves the complete original file. Desktop environments that support native file opening also show "Open in default app". Full-document search and printing are not available in the preview; download the file and open it in another app for those features.

HTML content embedded in DOCX files is not displayed in the preview. Download the original and open it in another app to view that content.

DOCX, XLSX, PPTX, and image previews have a 10 MiB limit (10,485,760 bytes). With previews enabled by default, images larger than 10 MiB that the previous viewer could display inline are now rejected. You can still download the complete original or open local files in the default app on desktop environments that support native file opening. This new limit does not apply to PDF, audio, or video.

CSV files can switch between table and source views; file links with line numbers open the source at the original file line. For CSV files larger than 10 MiB, only the first 10 MiB of source is shown with a truncation notice. Downloads still contain the complete file.

## Securities workspace {#securities-workspace}

Enable **证券办公** (Securities workspace) under experimental features in Settings to open the Yanxu new-chat page and the **插件** (Plugins) sidebar entry. Both desktop and web support this feature, with Chinese interface text.

1. Select **证券分析师** (Securities analyst) or **投资顾问** (Investment advisor) on the new-chat page, then choose a workspace under **常用工作台** (Frequent workspaces). Switching roles restores the workspace previously selected for that role.
2. Select a morning brief, daily industry intelligence, research-report review, client follow-up or account explanation to send the task and start a conversation. The current draft and attached materials are included. The conversation requests any missing company or client scope, dates and materials.
3. Continue a recent conversation or open a workspace under **继续已有工作** (Continue existing work). **最近文稿与资料** (Recent documents and materials) lists documents from the first two directory levels by modification time. Select one to open the actual file, or choose **全部文件与产物** (All files and outputs) to open the current workspace file panel.

Below the composer, **新建项目** (New project), **插件** (Plugins) and **资料库** (Materials) open their corresponding tools. Select the role summary on the right to inspect the work context, switch workspaces and execution environments, and review material scope and selected capabilities.

In **插件**, find capabilities by category or keyword. Plugin details show connection and authorization status, link to the existing plugin manager and offer **在对话中使用** (Use in conversation). Your organization must configure the corresponding data services and account permissions. Coverage depends on each service.

Skill details explain the purpose, required inputs, expected output and applicable role. After installation, choose **使用技能** (Use skill) to add its instructions to a conversation in the selected role's workspace. Skills such as meeting-note organization request an editable Markdown file. Check the file link in the reply to confirm the saved result.

**上传技能** (Upload skill) accepts Markdown files and ZIP archives containing one `SKILL.md`. Uploads are limited to 5 MB and skill instructions to 1 MB. Review the name, purpose and instructions, then choose **安装到我的技能** (Install to my skills). Instructions are added to the conversation as a prompt. Role selections, workspace associations, installed skills and uploaded instructions are stored in the current browser.

## Dashboard {#workspace-dashboard}

Open **Dashboard** from the sidebar to see saved market cards from all visible projects in the desktop app or browser. On a narrow screen, open it from the switcher at the top of the page. Each card shows its project and remains available after you close the original chat. Select a card to see its closing price, trade date, and source.

While chatting, open **Dashboard** from the right panel launcher or its **+** menu to see only the current project's market cards. Card details, refresh actions, and price evidence open beside the chat.

If an additional directory is missing or is no longer a directory, market cards in other healthy directories remain readable. The dashboard reports additional directories it cannot read. Restore the directory or correct the project's directory settings, then click **Retry** to check again. Creating a card requires checking every project directory for duplicates; creation is rejected while a directory is unavailable and can be retried after it recovers.

Before creating a card, install and enable the [Kimi Datasource plugin](../customization/plugins.md) and sign in within the environment you are using. Currently, cards support normally listed Nasdaq ordinary shares, with prices from `stock_finance_data`. In a project chat, specify the security code, exact date, and adjustment, and explicitly ask to save a market card. For example:

```
Get the unadjusted daily closing price of Apple AAPL.O for 2026-12-07 and save it as a market card titled "Apple closing price".
```

After creating a card, say "Refresh the market card we just saved" in the same chat. When the agent saves a card or accepts its refresh, a market-card artifact appears below the reply. Select **Open in side panel** to view that card beside the chat. Repeated operations on the same card within one reply produce a single artifact. The artifact confirms the save or accepted refresh; check the card's status to see whether a new quote is ready.

**Refresh** queries the current date in the exchange's time zone; it does not fall back to the latest trading day. Current-day unadjusted quotes are checked against Yahoo Finance's regular trading session and closing price. If the session has not closed, verification is unavailable, or prices disagree, the successful value is not replaced. Historical dates support unadjusted, forward-adjusted, and backward-adjusted prices; current-day adjusted prices are not yet supported. A closing price is the source's published daily close and may be revised later.

Open **Price evidence** for the query behind the displayed price, or **Linked table** to preview the CSV from that same query. **Latest attempt** shows the requested date and status of the most recent query. If a query returns no data, fails validation, fails to complete, or is interrupted, the card keeps the last successful price, trade date, and linked table. A card with no successful result shows **No data** and offers the latest attempt when available.

## Task center {#task-center}

Task Center is available by default, without selecting a project first. Open **Task Center** in the sidebar to see tasks from all visible projects, grouped by project; remote projects also show their device. If you have no projects yet, add one from the empty page. An offline project or a failed request does not prevent viewing tasks from other projects.

Choose **Create in conversation** beside the relevant project, then ask the agent to schedule a prompt in an existing conversation. Return to Task Center to see each card's summary, source conversation and next run time. Select the task title to open its full instruction, schedule and execution history; closing the details returns you to the same card position in the overview.

After a scheduled task is successfully created or changed in a conversation, a task card appears below the reply. Select the card or its **Open** button to view task details over the current conversation; close the dialog to continue where you left off.

Keep the host running with the source conversation loaded. When the conversation is idle, it accepts one scheduled prompt at a time with its existing model, permissions and working directory. Open the original conversation to handle approvals. Reading the list, task details or execution history leaves an unloaded conversation asleep. Opening its conversation or previewing one of its session files can load it and resume scheduling.

From the card's top-right menu or the task details, **Run now** queues one extra execution of the saved prompt. A busy conversation can queue it, but a task with an unresolved execution cannot accept another run. Manual runs preserve the next scheduled time and the one-time firing opportunity. By default, a recurring plan ends on the first scheduled handoff at or after seven days from creation. **Cancel future schedule** also cancels scheduled work still queued for handoff. Work already handed off and accepted manual requests continue.

An accepted request has an execution ID. Open its details to follow its status and check the referenced conversation, file or market result against your goal. **Needs review** means that the recorded evidence cannot confirm the handoff or outcome. Kimi Code does not retry automatically. While the execution is unresolved, the same schedule blocks manual retries. Check the original conversation. If you still need the work, create a new schedule there and cancel the old schedule if it is still active. An empty quote refresh keeps the last successful value. Older tasks can have gaps in their history. The former `workspace_task_center` experimental setting no longer hides the center or disables execution history. Existing schedules and recorded executions survive a restart. See [Scheduled tasks](../reference/tools.md#scheduled-tasks).

## Security notes

- **Set a parallel credential**: when binding a LAN address, also set the `KIMI_CODE_PASSWORD` environment variable; the server then rate-limits authentication failures automatically.
- **Don't disable authentication entirely**: `--dangerous-bypass-auth` turns off all authentication — anyone who can reach the port can control your sessions, file system, and shell. Only use it on trusted networks or behind your own authenticating proxy. See the [kimi command reference](../reference/kimi-command.md#kimi-web).

## FAQ

### The port is already taken

Nothing to do. `kimi web` automatically retries with the next port (58628, 58629, …) — just use the address printed in the startup banner.

### The URL won't open in the browser

First check the server is still running in the terminal (it runs in the foreground there). Copy the full URL including the `#token=` part; opening only `http://127.0.0.1:58627` lands on a token input page, where pasting the `Token` value from the banner also works.

### How to recover from an invalid token

Run `kimi web rotate-token` to generate a new token, then open the new banner URL. All running instances switch to the new token automatically — no restart needed.

### Other devices on the same Wi-Fi can't connect

Make sure you started with `--host` (bare is fine), and use the LAN URL from the banner (like `http://192.168.x.x:58627/#token=...`). If it still fails, check that the machine's firewall allows the port, and that both devices are really on the same network segment — guest Wi-Fi, VPNs, and switching to a 4G/5G hotspot all isolate devices.

## Next steps

- [Print mode](../reference/kimi-command.md#print-mode) — one-shot runs, structured JSONL output, and exit codes
- [Working with Other Agents](../customization/other-agents.md) — drive and hand off sessions from Claude Code, Codex, and Cursor
- [kimi command](../reference/kimi-command.md#kimi-web) — all `kimi web` command-line options
- [Remote Control](./remote-control.md) — remotely view and take over local sessions from any device over the public internet
