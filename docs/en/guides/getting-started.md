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

Requires Node.js 22.19.0 or later:

```sh
node --version
```

In Bash or Zsh on macOS or Linux, copy the entire npm block. It checks npm’s `bin/kimi` before installing, then verifies which `kimi` your shell runs. If a standard Python launcher in your user tools directory takes precedence, the command saves it as `kimi-legacy` and prints the new version. `--ignore-scripts` skips install scripts for this operation only. Your npm settings stay unchanged.

::: code-group

```sh [npm (Bash / Zsh)]
( prefix=$(npm prefix -g) || exit 1;
  bin="$prefix/bin/kimi"; cli="$prefix/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs";
  [[ ! -e $bin && ! -L $bin || -L $bin && $bin -ef $cli ]] ||
    { echo "Refusing to replace $bin. Check the existing command first." >&2; exit 1; };
  npm install -g @moonshot-ai/kimi-code --ignore-scripts && hash -r &&
    node "$cli" doctor path --fix "$(command -v kimi)" "$(command -v kimi-legacy)"
) && hash -r && kimi --version
```

```powershell [npm (PowerShell)]
npm install -g @moonshot-ai/kimi-code
```

```sh [pnpm]
pnpm add -g @moonshot-ai/kimi-code
```

:::

#### Check the npm command

If you are switching from Python on macOS or Linux, use the npm block above. pnpm can skip the install script and leave the old command first.

If you see `Refusing to replace`, installation stopped before npm could overwrite a file or link. Inspect the reported path with `ls -l`. Keep the existing command and use a separate npm prefix on your PATH, or resolve the name conflict before retrying. Running `npm install -g` alone skips this check and can replace the command during an upgrade.

If a custom launcher or a different program takes precedence or the old launcher belongs to a project environment, the check explains why it stopped and shows how to launch the new CLI directly. It leaves existing backups intact. Deactivate the environment or use `type -a kimi` to check aliases and functions, then run the block again.

If you previously ran only `npm install -g`, you can also start the [read-only check](../reference/kimi-command.md#kimi-doctor) from the npm installation directory.

```sh
node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs" doctor path
```

If you installed an earlier release without `doctor path`, run `node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs"` directly.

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

```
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

Kimi Code CLI automatically calls file-reading, search, and other tools to browse the relevant content before responding. Read-only operations are executed automatically by default without requiring confirmation. For operations that modify files or run shell commands, it asks for your confirmation before proceeding.

You can also describe a more concrete task directly:

```
Add a function in src/utils that converts any string to kebab-case, and add a unit test for it.
```

Kimi Code CLI plans the steps, modifies the code, runs the tests, and tells you what it did at each step.

::: tip Not sure what to do? Type `/help`
Type `/help` at any time to open the built-in command and keyboard shortcut panel. Use `↑`/`↓` to browse and `Esc` to close. To exit, type `/exit`, press `Ctrl-C` twice, or press `Ctrl-D` with the input box empty.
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
| `Ctrl-C` | Interrupt output; press twice while idle to exit |
| `Shift-Tab` | Toggle Plan mode |
| `Ctrl-S` | Inject a message mid-stream without waiting for the current response to finish |
| `Ctrl-O` | Collapse / expand tool output and compaction summaries |

For the full list, type `/help` or visit [Slash commands reference](../reference/slash-commands.md) and [Keyboard shortcuts](../reference/keyboard.md).

## Where data is stored

Kimi Code CLI stores its local data under `~/.kimi-code/` by default — config files, session records, logs, and the update cache. To move it elsewhere, point to a new path via the `KIMI_CODE_HOME` environment variable. For the full directory layout, see [Data locations](../configuration/data-locations.md) and [Environment variables](../configuration/env-vars.md).

## Upgrade and uninstall

After installation, verify that the executable is ready:

```sh
kimi --version
```

**Upgrade**: run `kimi upgrade` — the CLI checks for the latest version and presents update options. Choose `Install update now` to upgrade based on your current install source. You can also upgrade directly via the package manager:

::: code-group

```sh [npm (Bash / Zsh)]
( prefix=$(npm prefix -g) || exit 1;
  bin="$prefix/bin/kimi"; cli="$prefix/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs";
  [[ ! -e $bin && ! -L $bin || -L $bin && $bin -ef $cli ]] ||
    { echo "Refusing to replace $bin. Check the existing command first." >&2; exit 1; };
  npm install -g @moonshot-ai/kimi-code@latest --ignore-scripts && hash -r &&
    node "$cli" doctor path --fix "$(command -v kimi)" "$(command -v kimi-legacy)"
) && hash -r && kimi --version
```

```powershell [npm (PowerShell)]
npm install -g @moonshot-ai/kimi-code@latest
```

:::

**Uninstall**: if you installed via the script, delete the `kimi` executable. If you installed via npm:

```sh
npm uninstall -g @moonshot-ai/kimi-code
```

## Next steps

- [Interaction and input](./interaction.md) — input box operations, approval flow, Plan mode, and Ask When Needed mode explained
- [Sessions and context](./sessions.md) — resuming sessions, compressing context, exporting sessions
- [Common use cases](./use-cases.md) — prompt examples for typical tasks
