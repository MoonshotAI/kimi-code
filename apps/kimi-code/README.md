# @moonshot-ai/kimi-code

> The Starting Point for Next-Gen Agents

[![npm](https://img.shields.io/npm/v/@moonshot-ai/kimi-code)](https://www.npmjs.com/package/@moonshot-ai/kimi-code) [![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)  [![Docs](https://img.shields.io/badge/docs-online-blue)](https://moonshotai.github.io/kimi-code/en/)

## What is Kimi Code CLI

Kimi Code CLI is an AI coding agent that runs in your terminal. It can read and edit code, run shell commands, search files, fetch web pages, and choose the next step based on the feedback it receives. It works out of the box with Moonshot AI's Kimi models and can also be configured to use other compatible providers.

## Install

The recommended install path is the official script. It does not require Node.js to be installed first.

- **macOS / Linux**:

```sh
curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash
```

- **Windows (PowerShell)**:

```powershell
irm https://code.kimi.com/kimi-code/install.ps1 | iex
```

> On Windows, install [Git for Windows](https://gitforwindows.org/) before first launch because Kimi Code CLI uses the bundled Git Bash as its shell environment. If Git Bash is installed in a custom location, set `KIMI_SHELL_PATH` to the absolute path of `bash.exe`.

Then run it with a new Terminal session:

```sh
kimi --version
```

### Alternative: npm

If you prefer npm, use Node.js 22.19.0 or later:

In Bash or Zsh on macOS or Linux, copy the whole block. It stops before installation if another command occupies npm’s `bin/kimi`. After installation, it checks which `kimi` your shell runs. If a single standard Python launcher blocks the new CLI, the command saves it as `kimi-legacy` before switching. For other conflicts, see [Check the npm command](https://moonshotai.github.io/kimi-code/en/guides/getting-started.html#check-the-npm-command).

```sh
( prefix=$(npm prefix -g) || exit 1;
  bin="$prefix/bin/kimi"; cli="$prefix/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs";
  [[ ! -e $bin && ! -L $bin || -L $bin && $bin -ef $cli ]] ||
    { echo "Refusing to replace $bin. Check the existing command first." >&2; exit 1; };
  npm install -g @moonshot-ai/kimi-code --ignore-scripts && hash -r &&
    node "$cli" doctor path --fix "$(command -v kimi)" "$(command -v kimi-legacy)"
) && hash -r && kimi --version
```

In PowerShell, use the npm global install command.

```powershell
npm install -g @moonshot-ai/kimi-code
```

For a clean install, you can also use pnpm. If you are switching from Python, use the Bash or Zsh block above on macOS or Linux. pnpm can skip the install script and leave the old command first.

```sh
pnpm add -g @moonshot-ai/kimi-code
```

For upgrade and uninstall instructions, see the [Getting Started guide](https://moonshotai.github.io/kimi-code/en/guides/getting-started).

## Quick Start

Open a project and start the interactive UI:

```sh
cd your-project
kimi
```

On first launch, run `/login` inside Kimi Code CLI and choose either Kimi Code OAuth or a Kimi Platform API key. After login, try a first task:

```
Take a look at this project and explain the main directories.
```

## Key Features

- **Single-binary distribution.** Install with one command — no Node.js setup, no PATH gymnastics, no global module conflicts.
- **Blazing-fast startup.** The TUI is ready in milliseconds, so opening a session never feels heavy.
- **Polished TUI.** A carefully tuned interface designed for long, focused agent sessions.
- **Video input.** Drop a screen recording or demo clip into the chat — let the agent watch instead of typing out what's hard to describe in words.
- **AI-native MCP configuration.** Add, edit, and authenticate Model Context Protocol servers conversationally via `/mcp-config` — no hand-editing JSON.
- **Subagents for focused, parallel work.** Dispatch built-in `coder`, `explore`, and `plan` subagents in isolated context windows; the main conversation stays clean.
- **Lifecycle hooks.** Run local commands at key points — gate risky tool calls, audit decisions, fire desktop notifications, wire into your own automation.

## Documentation

- Full docs: https://moonshotai.github.io/kimi-code/en/
- 中文文档: https://moonshotai.github.io/kimi-code/zh/
- Getting Started: https://moonshotai.github.io/kimi-code/en/guides/getting-started

## Repository & Issues

- Source: https://github.com/MoonshotAI/kimi-code
- Issues: https://github.com/MoonshotAI/kimi-code/issues
- Security: see SECURITY.md in the main repository

## License

MIT
