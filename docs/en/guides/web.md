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

An experimental file-panel preview supports Office documents, PDF, CSV, images, audio, and video. It is also available in the desktop app and [Remote Control web UI](./remote-control.md). It is off by default and is not enabled by the Beta master switch.

Add the following settings to [`config.toml`](../configuration/config-files.md#experimental) on the host machine for the interfaces you use. If a sub-table already exists, add the setting to that sub-table:

```toml
[experimental.cli]
document_preview = true

[experimental.desktop]
document_preview = true
```

`experimental.cli` controls `kimi web` and `kimi rc`; `experimental.desktop` controls the desktop app and Remote Control started from it. Set the relevant value to `false` to restore the previous file preview behavior.

When enabled, clicking a file in the file tree keeps a tab named after the file. Clicking the same file again activates its existing tab and reloads the file content. You can switch, reorder, and close tabs individually, including in projects without a session. Switching tabs preserves the preview position of open files. Hidden audio and video pause; switch back to resume playback from the same position. Closing a tab releases its preview resources.

With `document_preview` enabled, maximize the file panel in the desktop app or Web UI, then click the "Tell Kimi what to do" button at the bottom to show the current conversation's history and message box. Scroll up to read previous messages and load older history as needed. Collapsing the overlay keeps your unsent draft. Approval requests and questions that need your response open the overlay automatically. The overlay is not shown in the mobile layout.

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

DOCX, XLSX, PPTX, and image previews have a 10 MiB limit (10,485,760 bytes). Above that limit, download the original or open it in the default app. This new limit does not apply to PDF, audio, or video. CSV files can switch between table and source views; file links with line numbers open the source at the original file line. For CSV files larger than 10 MiB, only the first 10 MiB of source is shown with a truncation notice. Downloads still contain the complete file.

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
