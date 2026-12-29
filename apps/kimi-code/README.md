# @moonshot-ai/kimi-code

> The Starting Point for Next-Gen Agents

[![npm](https://img.shields.io/npm/v/@moonshot-ai/kimi-code)](https://www.npmjs.com/package/@moonshot-ai/kimi-code) [![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)  [![Docs](https://img.shields.io/badge/docs-online-blue)](https://moonshotai.github.io/kimi-code/en/)

## What is Kimi Code CLI

Kimi Code CLI is an AI coding agent that runs in your terminal. It can read and edit code, run shell commands, search files, fetch web pages, and choose the next step based on the feedback it receives. It works out of the box with Moonshot AI's Kimi models and can also be configured to use other compatible providers.

## Install

The recommended install path is the official script. It does not require Node.js to be installed first.

Reinstalling can overwrite the installer’s `.bak` file. If you need a rollback copy, save the old backup elsewhere before reinstalling and the new one **before running `kimi`**. In some versions, including 2.11.0 and 2.11.1, even `kimi --version` can delete it.

- **macOS 13.5+ or Linux with glibc 2.28+** (x64 or arm64):

```sh
curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash
```

- **Windows (PowerShell)**:

```powershell
irm https://code.kimi.com/kimi-code/install.ps1 | iex
```

> On Windows, install [Git for Windows](https://gitforwindows.org/) before first launch because Kimi Code CLI uses the bundled Git Bash as its shell environment. If Git Bash is installed in a custom location, set `KIMI_SHELL_PATH` to the absolute path of `bash.exe`.

Open a new terminal and check the version.

```sh
kimi --version
```

### Alternative: npm

The npm package requires Node.js 24.15.0 or later. On Windows, we recommend the latest Node.js 24.x LTS release (at least 24.16.0) to avoid a crash in 24.15.0.

```sh
npm install -g @moonshot-ai/kimi-code
```

Or with pnpm:

```sh
pnpm add -g @moonshot-ai/kimi-code
```

On macOS or Linux, if npm reports success but `kimi --version` shows an older version, a retirement notice, `command not found`, or `No such file or directory`, [check the npm command](https://moonshotai.github.io/kimi-code/en/guides/getting-started.html#check-the-npm-command) without reinstalling.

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
- **Subagents for focused, parallel work.** Dispatch subagents — or your own Markdown-defined custom agents — in isolated context windows; the main conversation stays clean.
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
