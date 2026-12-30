# Getting started

## What is Kimi Code CLI

Kimi Code CLI is an AI agent that runs in the terminal, helping you carry out software development tasks and day-to-day terminal operations — reading and modifying code, running shell commands, searching files, fetching web pages, and autonomously planning and adjusting its next steps based on feedback as it works.

It fits scenarios such as:

- **Writing and modifying code**: implementing new features, fixing bugs, completing refactors
- **Understanding a project**: exploring an unfamiliar codebase and answering questions about architecture and implementation
- **Automating tasks**: batch-processing files, running builds and tests, chaining multiple scripts together

The CLI is written in TypeScript, distributed via npm, and runs on Node.js.

## Installation

Two installation options are available: the official install script (recommended, no pre-installed Node.js required) and a global npm install.

::: tip Before you install
Kimi Code CLI is a fully interactive TUI application. For the best visual experience, run it in a terminal with true-color and ligature support, such as [Kitty](https://sw.kovidgoyal.net/kitty/) or [Ghostty](https://ghostty.org/).
:::

### Install script (recommended)

On macOS and Linux, the script supports x64 and arm64 (two common 64-bit processor types). On older systems, check the following before running it.

- **macOS 13.5 or later**. Run `sw_vers -productVersion` to check the system version.
- **Linux**. You need glibc (a core system library) version 2.28 or later. Run `getconf GNU_LIBC_VERSION` to check. The script does not support systems that use musl (an alternative to glibc), such as Alpine Linux.

If your system falls short of these requirements, skip the script. It can replace your current `kimi` or rename the old Python launcher and report success even if the new CLI cannot start.

Reinstalling can overwrite the installer’s `.bak` file. If you need a rollback copy, save the old backup elsewhere before reinstalling and the new one **before running `kimi`**. In some versions, including 2.11.0 and 2.11.1, even `kimi --version` can delete it.

::: code-group

```sh [macOS / Linux]
curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
```

```powershell [Windows (PowerShell)]
irm https://code.kimi.ai/kimi-code/install.ps1 | iex
```

:::

The script automatically downloads the latest release, verifies the checksum, and places the `kimi` executable on your `PATH`.

### npm installation

The npm package requires Node.js 24.15.0 or later. On Windows, we recommend the latest Node.js 24.x LTS release (at least 24.16.0) to avoid a crash in 24.15.0. Check your version before installing.

```sh
node --version
```

::: code-group

```sh [npm]
npm install -g @moonshot-ai/kimi-code
```

```sh [pnpm]
pnpm add -g @moonshot-ai/kimi-code
```

:::

On macOS or Linux, if npm reports success but `kimi --version` shows an older version, a retirement notice, `command not found`, or `No such file or directory`, [check the npm command](#check-the-npm-command) without reinstalling.

## First launch

Move into your project directory and run `kimi` to start the interactive UI:

```sh
cd your-project
kimi
```

To run a single instruction without entering the interactive UI, use `-p`:

```sh
kimi -p "Take a look at this project's directory structure"
```

To resume the previous session, add `-c`:

```sh
kimi -c
```

On first launch you need to configure an API source. In the interactive UI, enter `/login` to begin the login flow:

```text
/login
```

`/login` opens a platform selector supporting two options:

- **Kimi Code (OAuth)** — device-code flow; open the link on any device, sign in, and enter the code to authorize
- **Kimi Platform API key** — enter an API key from `platform.kimi.com` or `platform.kimi.ai`

To sign out, enter `/logout` to clear the current credentials.

::: tip Using other AI providers
If you want to connect Anthropic, OpenAI, Google, or other providers, edit `~/.kimi-code/config.toml` directly to configure the API key. See [Providers and models](../configuration/providers.md) for details. For the full reference of all config options, see [Configuration files](../configuration/config-files.md), [Environment variables](../configuration/env-vars.md), and [Configuration overrides](../configuration/overrides.md).
:::

## Your first conversation

Once logged in, describe a task in natural language. A good starting point is to let Kimi Code CLI familiarize itself with the project:

```
Take a look at this project's directory structure and briefly describe what each directory is for.
```

Kimi Code CLI automatically calls file-reading, search, and other tools to browse the relevant content before responding. By default, read-only operations and file edits inside a Git repository run automatically. It asks for your confirmation before running other shell commands or editing files elsewhere. On Windows, it asks before editing any file. See [the three permission modes](./interaction.md#the-three-permission-modes).

You can also describe a more concrete task directly:

```
Add a function in src/utils that converts any string to kebab-case, and add a unit test for it.
```

Kimi Code CLI plans the steps, modifies the code, runs the tests, and tells you what it did at each step.

::: tip Not sure what to do? Type `/help`
Type `/help` at any time to open the built-in command and keyboard shortcut panel. Use `↑`/`↓` to browse and `Esc` to close. To exit, type `/exit`, press `Ctrl+C` twice, or press `Ctrl+D` with the input box empty.
:::

## Common commands and keyboard shortcuts

For a first-time user, the following is all you need to know:

**Session commands**

| Command | Description |
| --- | --- |
| `/new` | Start a new session, clearing the current context |
| `/sessions` | Browse session history and choose one to resume |
| `/model` | Switch the current model |
| `/compact` | Manually compress the context to free up tokens |
| `/fork` | Fork the current session into an independent copy with full history (you stay in the current session) |

**Most-used keyboard shortcuts**

| Shortcut | Description |
| --- | --- |
| `Esc` | Interrupt streaming output / close a popup |
| `Ctrl+C` | Interrupt output; press twice while idle to exit |
| `Shift+Tab` | Toggle Plan mode |
| `Ctrl+S` | Inject a message mid-stream without waiting for the current response to finish |
| `Ctrl+O` | Collapse / expand tool output and compaction summaries |

For the full list, type `/help` or visit [Slash commands reference](../reference/slash-commands.md) and [Keyboard shortcuts](../reference/keyboard.md).

## Where data is stored

Kimi Code CLI stores its local data under `~/.kimi-code/` by default — config files, session records, logs, and the update cache. To move it elsewhere, point to a new path via the `KIMI_CODE_HOME` environment variable. For the full directory layout, see [Data locations](../configuration/data-locations.md) and [Environment variables](../configuration/env-vars.md).

## Upgrade and uninstall

[Save any installer backup you need](#install-script-recommended) before checking the version, reinstalling, or switching back to an older release.

Check the installed version.

```sh
kimi --version
```

**Upgrade**: run `kimi upgrade` — the CLI checks for the latest version and presents update options. Choose `Install update now` to upgrade based on your current install source. You can also upgrade directly with npm.

If you replaced npm’s `bin/kimi` with your own file or link, back it up first. A direct npm upgrade can overwrite it.

```sh
npm install -g @moonshot-ai/kimi-code@latest
```

**Uninstall**: if you installed via the script, delete the `kimi` executable. If you installed via npm:

```sh
npm uninstall -g @moonshot-ai/kimi-code
```

### Check the npm command

npm may have skipped the script that migrates the Python launcher. Even after a successful migration, Bash may remember the old path.

In Bash or Zsh on macOS or Linux, paste both lines together. This runs the [path check](../reference/kimi-command.md#kimi-doctor) directly from the npm package. It saves a single standard user-wide Python launcher as `kimi-legacy` only if the npm installation is next and the backup name is free. It then prints the new version.

```sh
hash -r && node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs" doctor path --fix \
  "$(command -v kimi)" "$(command -v kimi-legacy)" && hash -r && kimi --version
```

For conflicts, use `type -a kimi kimi-legacy` to check for aliases, functions and other executables. Leave any active Python virtual environment and try again.

If your shell finds a native installation such as `~/.kimi-code/bin/kimi` first, the check leaves it in place. To start the npm version immediately, run `node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs"`. This also works with older versions that lack `doctor path`.

## Next steps

- [Interaction and input](./interaction.md) — input box operations, approval flow, Plan mode, and Ask When Needed mode explained
- [Sessions and context](./sessions.md) — resuming sessions, compressing context, exporting sessions
- [Common use cases](./use-cases.md) — prompt examples for typical tasks
