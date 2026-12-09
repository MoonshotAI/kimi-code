# Repository-level Agent Guide

Reply in the same language as the user.

This is a TypeScript monorepo built for agent-assisted development. This file is the project's reference: what it is made of and how to build, run, and navigate it. The rules a change must obey live in [`CONVENTIONS.md`](CONVENTIONS.md); the always-loaded entry point is [`AGENTS.md`](AGENTS.md). See "Keeping this documentation honest" at the end for how the three stay from drifting into each other.

## Project Overview

**Kimi Code CLI** is an AI coding agent that runs in the terminal — it can read and edit code, run shell commands, search files, fetch web pages, and choose the next step based on the feedback it receives. It works out of the box with Moonshot AI's Kimi models and can also be configured to use other compatible providers.

- **Author**: Moonshot AI
- **License**: MIT
- **Homepage**: https://github.com/MoonshotAI/kimi-code
- **Version**: `@moonshot-ai/kimi-code` 2.9.0 (the main CLI app — upstream 2.9.0 plus this fork's own patch stream)

> **Note**: This repository is a personal experimental fork of MoonshotAI/kimi-code. Not affiliated with Moonshot AI. Use at your own risk — do not submit PRs from this fork to upstream.

### Fork-specific additions vs upstream

- **i18n / Multi-language support** — Complete Chinese-English bilingual support across TUI, CLI, and Web UI. All hardcoded English strings replaced with `t()` calls. Switch locale via the `/settings` dialog (aliased as `/config`), locale selector inside.
- **Windows launchers** — `start-native.bat` runs the CLI via `bun run dev:cli` (which delegates to `apps/kimi-code/scripts/dev.mjs`, starting the local plugin-marketplace server first); `start-desktop.bat` builds the native CLI and launches the Electron desktop app in `apps/desktop` (merged from the code-app repository in #5079).
- **Bun toolchain & packaging** — Bun is both the package manager (hoisted workspace, `bun.lock`) and the sole native-binary packaging engine (`bun build --compile` via `apps/kimi-code/scripts/native/build-bun.mjs`); the former pnpm workspace setup and the Node SEA build chain were retired. Install, build, lint, typecheck, the native build pipeline, and the test suites (`bun run test`) all run on Bun, and no CI job installs Node; the Nix build path (`flake.nix`, `nix-build.yml`) still requires Node. Self-update remains engine-aware for legacy SEA installs.
- **DeepSeek Harness capability fusion** — Selected capabilities ported from [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) (MIT): subagent delegation-depth accounting (`session/agentLifecycle/subagentMetadata.ts`), the eval-mode code-runtime worker (`features/codeRuntime/codeWorkerSource.ts`), and the session-query record types (`features/sessionQuery/types.ts`). Ported modules carry a source note in their header; capability selection and comparison notes live in the session report.
- **hello-world staged dev-run mode** — `/hello-world` runs a 7-stage development workflow (requirements→design→implement→test→review→docs→deliver) with evidence-driven stage gates; run artifacts land in `specs/<id>/` (see `docs/{zh,en}/guides/hello-world.md`).
- **Operation Log** — Experimental jj-style operation history backed by isolated Git plumbing records foreground tool calls as immutable before/after repository views. `/operation` (`/op`) lists, undoes, redoes, and restores operations; `/undo` keeps turn semantics and delegates repository restoration to the same service. The `operation_log` flag is off by default.

> For a user-facing summary of these additions, see `README.md` → "What's Different in This Fork" (and its Chinese mirror `README.zh-CN.md` → "本 Fork 新增特性").

---

## Instruction Ownership and Precedence

Three project files carry agent guidance, and each owns one job. Only the first is injected into a session automatically.

| File | Injected automatically | Owns |
| --- | --- | --- |
| `AGENTS.md` | Yes, as `${agents_md}` | The entry pointer and the hard constraints every task needs. Keep it short — every line is a per-turn cost. |
| `DEVELOP.md` (this file) | No — read on demand | Project facts: structure, packages, commands, gates, ownership maps, and the `specs/` convention. |
| `CONVENTIONS.md` | No — read on demand | The rules a change must obey: style, i18n, testing, workflow, review. |

Precedence when they disagree: `DEVELOP.md` and `CONVENTIONS.md` describe the same repository and must not contradict each other; when a document is stale, the code wins and the document is fixed in the same change. A subdirectory `DEVELOP.md` narrows this file for its subtree; it cannot widen permissions or override the runtime system prompt.

User-level global instructions (`~/.kimi-code/AGENTS.md`) and a local `SYSTEM.md` override are separate surfaces: they belong to the user, are never committed here, and are not part of any repository fixture. The runtime composition is the authority for both — `packages/agent-core-v2/src/app/agentProfileCatalog/behaviorContract.ts` owns the five core behavior rules, and `profile-shared.ts` decides what each profile receives in the system prompt, in a reminder, or intentionally omits.

---

## Technology Stack

### Languages & Runtimes

| Layer | Technology |
|-------|-----------|
| Primary language | **TypeScript** 6.0.2 (strict mode) — the JavaScript-API compiler the desktop test preload loads via `createRequire`; the `typescript-legacy` alias pins the same version for `scripts/check-no-comments.mjs`, which parses with the TS 6 compiler API |
| Module system | ESM (`"type": "module"` in every package) |
| Dev runtime | **Bun** >= 1.4.5 — install, build, lint, typecheck, and the test suites (`bun run test`) all run through bun |
| Published CLI runtime | **Bun** >= 1.4.5 (`engines` floor of the published package) |
| Web UIs | **Vue 3.5** + **Vite** — the `apps/desktop` renderer and the shared `app-*` packages; **React 19** + **Vite** — `apps/vis/web` and the VS Code webview |
| VS Code extension | **React 19** + **TailwindCSS 4** + **shadcn/ui** |

### Package Management & Build

| Tool | Purpose |
|------|---------|
| **Bun** >= 1.4 | Package manager and script runner (hoisted workspace via root package.json; `bun.lock` is the lockfile). Also compiles the release binary (`build-bun.mjs`) |
| **tsdown** 0.23.1 | ESM bundler for TypeScript packages |
| **vite** 6.x | Web app bundler (desktop renderer/web build, vis-web, vscode webview) |
| **Nix flake** | Reproducible builds for Linux/macOS |

### Quality Tooling

| Tool | Purpose |
|------|---------|
| **oxlint** 1.59.0 | Linter — correctness (error), suspicious (warn), pedantic (warn), perf (warn) |
| **oxfmt** | Formatter — 100 print width, single quotes, trailing commas, sorted imports |
| **bun:test** (Bun 1.4.5) | Test runner and coverage (`bun test --coverage`, lcov) |
| **simple-git-hooks** | Pre-commit hooks (runs `lint-staged`) |
| **lint-staged** | Lint staged files with `check-no-comments`, `anti-shell`, and `oxlint --type-aware --deny-warnings` |
| **changesets** | Version management and changelog generation |
| **sherif** 1.11.1 | Monorepo correctness checker |
| **publint** + **attw** | Package publishing lint and type-checking |
| **tsc** | Local and CI typechecking; upgrade the root `typescript` devDependency and regenerate `bun.lock` |

`scripts/checks/anti-shell.mjs` covers the gap a normal linter leaves: it reads added lines (staged files through `lint-staged`, the PR diff through CI) and rejects TODO or placeholder comments, lint/type suppressions, empty function bodies, `_`-prefixed parameters that silence an unused-input check, and function bodies that only return a constant while ignoring their parameters. Test files skip the structural rules so a test double may pass an inert callback; comments and suppressions are still checked there.

---

## Project Structure

### Apps

```
apps/
  kimi-code/        — Main CLI / TUI application (entry point, incl. dist-web web bundle)
  desktop/          — Electron desktop app (Vue 3 renderer + standalone KAP backend)
  vscode/           — VS Code extension (React 19 webview)
  vis/              — Session replay & debugging visualizer
```

#### `apps/kimi-code` — CLI / TUI Application

The main application. Consumes core capabilities through `@moonshot-ai/kimi-code-sdk` and must **not** depend directly on `@moonshot-ai/agent-core-v2` outside the `cli/v2` runner. When writing or modifying its terminal UI, use the `write-tui` skill (`.agents/skills/write-tui/SKILL.md`).

**Source layout:**

```
src/
  main.ts             — Entry point
  cli/                — CLI mode (headless)
    commands.ts       — CLI command definitions
    options.ts        — CLI option parsing
    sub/              — Subcommands (acp, doctor, export, fork, install-desktop, login, provider, session, upgrade, vis, web)
    v2/               — V2 command implementation
    update/           — Self-update mechanism
  tui/                — Terminal UI mode
    kimi-tui.ts       — TUI initialization and main loop
    config.ts         — TUI configuration
    banner/           — Startup banner
    commands/         — Slash command handlers (54 built-in commands)
    components/       — UI components (panes, messages, dialogs, editor, media)
    controllers/      — UI controllers (auth-flow, session, streaming, keyboard, etc.)
    theme/            — Theme system
    reverse-rpc/      — Reverse RPC for ACP communication
  i18n/               — Localization setup
  native/             — Native module integration
  migration/          — Data migration
  feedback/           — User feedback collection
  utils/              — Shared utilities
  constant/           — Constants
  generated/          — Generated asset references
```

**CLI subcommands:** `acp`, `app`, `doctor`, `export`, `fork`, `import-sessions`, `install-desktop`, `login`, `migrate`, `provider`, `rc` (alias `remote`), `session`, `shells`, `upgrade` (alias `update`), `vis`, `web` (plus the deprecated `server` shim and the hidden `install-app`, `__update_download`, `__plugin_run_node`)

**TUI slash commands (54 built-in, see `src/tui/commands/registry.ts`):** `yolo`, `auto`, `permission`, `settings`, `plan`, `spec`, `swarm`, `hello-world`, `workflow`, `tower`, `model`, `secondary-model`, `advisor`, `effort`, `provider`, `btw`, `help`, `find`, `new`, `sessions`, `worktree`, `tasks`, `superagent`, `mcp`, `plugins`, `add-dir`, `experiments`, `reload`, `reload-tui`, `compact`, `goal`, `init`, `fork`, `title`, `usage`, `status`, `workspace`, `feedback`, `undo`, `operation`, `editor`, `theme`, `logout`, `login`, `export-md`, `export-debug-zip`, `copy`, `clipboard`, `import-sessions`, `web`, `desktop`, `remote-control`, `exit`, `version`

Three of them are hidden until their experimental flag is on (`tower`, `superagent`, `operation`), and `find` is only visible in fullscreen mode.

**Build output:**
| Output | Path |
|--------|------|
| CLI entry (ESM) | `apps/kimi-code/dist/main.mjs` |
| Web UI assets | `apps/kimi-code/dist-web/` |
| Native prebuilds | `apps/kimi-code/native/` |
| Native binary (Bun single-file) | `apps/kimi-code/dist-native/bin/` |

#### Web UI (`apps/kimi-code/dist-web`)

The shipped `apps/kimi-code/dist-web` bundle is a committed, prebuilt bundle synced from the code-app repo. To hack on the web UI against this repo's server, run `bun run dev:server` here and point the web UI dev server at it via `KIMI_SERVER_URL`.

**Sync convention: replace, never overlay.** A Vite build emits content-hashed filenames, so copying a new bundle over the old one leaves every previous generation behind — the directory once accumulated 616 files / 44 MB across a dozen stale entry chunks, and nothing in the repo detected it because `scripts/check-web-assets.mjs` only verifies that the assets `index.html` names still exist. Delete `apps/kimi-code/dist-web/` first, then copy the fresh bundle in, then commit; the diff should show the old generation removed, not merely a new one added. To audit an existing directory, walk reachability from `index.html` (and `boot.js`) and delete what the walk cannot reach — a reference *count* is not enough, since a whole dead generation cross-references itself.

#### `apps/vscode` — VS Code Extension

Full-featured VS Code extension (`kimi-code` in marketplace). React 19 webview UI with TailwindCSS 4. The extension host builds an **in-process** SDK harness (`createKimiHarness` in `src/runtime/kimi-runtime.ts`) rather than connecting to a `kimi web` server, so it needs no local REST/WS endpoint; `kap-server` is not a dependency of this package.

Key contributions:
- Sidebar webview panel
- Commands: `kimi.focusInput`, `kimi.insertMention`, `kimi.newConversation`, `kimi.showLogs`, etc.
- Settings: `kimi.yoloMode`, `kimi.autosave`, `kimi.editorContext`, etc.
- Packaging: vsix via `@vscode/vsce`, published to both VS Code Marketplace and OpenVSX

#### `apps/desktop` — Desktop App

Electron desktop client (`kimi-code-app`), merged from the code-app repository in #5079. Its source is tracked here: `src/main` is the Electron main process, `src/renderer` is the Vue 3 UI shared by the Electron window and the browser build (`vite.web.config.ts` → `web-dist/`), `src/backend` is a standalone KAP backend process bundled to `build/backend/kimi-desktop-backend`, and `src/shared` / `src/types` hold the cross-process contracts. It depends directly on `agent-core-v2`, `kap-server`, `kimi-code-sdk`, and the `app-*` packages below.

Build: `tsdown` (main/preload) + `vite build --config vite.renderer.config.ts` (renderer) + `bun run backend:build`. Tests run through `scripts/test.mjs`: Vitest 4 for the main-process and composable suites, and the Bun compatibility preload for the Vue/web suites. Root aliases: `bun run dev:desktop`, `bun run dev:web`, `bun run build:web`, `bun run e2e:desktop`.

#### `apps/vis` — Session Visualizer

Debug visualization tool for kimi-code sessions. Composed of `vis/server` (backend) and `vis/web` (frontend). Sessions and replays can be inspected via a web UI.

### Packages

```
packages/
  acp-server/          — Agent Client Protocol (ACP) host over the v2 engine
  agent-core-v2/       — Agent engine v2 (DI × Scope architecture)
  app-client/          — Shared client logic for the desktop/web UIs (stores, panel API, icons)
  app-components/      — Vue UI components shared by the desktop and web builds
  app-composer/        — Composer (prompt input) component with its model and runtime
  app-core/            — Client API, conversation, preview and native-menu logic shared by the UIs
  app-i18n/            — Locale trees for the desktop and web UIs
  app-markdown/        — Markdown rendering components
  app-ui/              — Base UI components and styles
  core/                — Loop / LLM / tool / store runtime without DI
  i18n/                — Shared i18n infrastructure (t() with en/zh support)
  i18n-shared/         — Shared i18n core (types, locale detection, web-safe)
  kap-server/          — Kimi Code local server (REST + WebSocket)
  klient/              — Client SDK (contract-driven facade over agent-core-v2)
  kosong/              — Frozen legacy LLM / provider kernel (published SDK + oauth only)
  migration-legacy/    — Data migration from kimi-cli (~/.kimi/) to kimi-code (~/.kimi-code/)
  minidb/              — Embedded JSON document store (snapshot + WAL, full-text index)
  node-sdk/            — Public TypeScript SDK (@moonshot-ai/kimi-code-sdk)
  oauth/               — Kimi OAuth and managed auth utilities
  pi-tui/              — Terminal UI framework (upstream dependency, bun:test suite)
  product/             — Product-surface policy shared by server and tools (client configs, session-rating engine)
  remote-control/      — Kimi Remote Control tunnel client (relay registration + HTTP/WS forwarding)
  runtime-shared/      — Shared value guards, fetch and error helpers
  session-import/      — Import sessions from other agent CLIs (Claude Code JSONL → kimi-code session)
  telemetry/           — Shared client-side telemetry infrastructure
  testkit/             — Shared test toolkit (fake model, KAP driver, fixtures)
  transcript/          — Isomorphic transcript rendering data layer
  tree-sitter-bash/    — Pure-TypeScript bash parser (deterministic budget)
  vite-preset/         — Shared Vite preset for the app builds
```

#### Key Package Details

**`agent-core-v2`** (v0.7.0) — Next-gen agent engine with DI × Scope architecture. Service interfaces, DI containers, scope-bound session management. Consumed by `kap-server`, `klient`, `acp-server`, `product`, `remote-control`, `migration-legacy`, and directly by the `apps/desktop` backend. Includes dependency graph analysis, domain layer linting, and contract type generation scripts.

  - **Three** `LifecycleScope` tiers — `App` / `Session` / `Agent` (`app/scopes.ts`, mirrored in `SCOPE_TOPOLOGY`). The persisted project entity lives under `app/project/` and `app/projectSessions/`; `Workspace` remains a **directory namespace prefix** in `app/workspaceLifecycle/`, **not** a fourth tier: there is no `LifecycleScope.Workspace`, and adding one is not a valid change.
  - There is no App-level session lifecycle facade. Callers compose `ISessionIndex` → `IWorkspaceLifecycleService.handlerFor` → the handler.
  - `bootstrap()` (`src/app/bootstrap/bootstrap.ts`) is the only composition root; `kap-server`, `acp-server` and `node-sdk` call it and receive an App `Scope`.

**`kosong`** (v0.5.6) — The frozen legacy LLM / provider kernel. Owns the contract types (`Message` / `ChatProvider` / `Tool` / `TokenUsage` / `ModelCapability`), the coded-error infrastructure (`Error2` + provider error taxonomy), and the pure-function layer (`generate()`, token estimation, error classification, provider wire helpers). It is retained for the published SDK and `oauth`; `agent-core-v2` **does not import it** — provider and request code lives in `packages/agent-core-v2/src/human/llm/`, and the v2 compatibility boundary is `packages/agent-core-v2/src/llm-adapter/`. The import path is rejected outright by `packages/agent-core-v2/scripts/check-import-boundaries.mjs`; see `docs/en/llm.md` for the layering rules. Because both packages carry a copy of the wire rules, `packages/kosong/test/cache-field-parity.test.ts` is the only thing keeping the two copies honest. Supports Anthropic, Google Gemini, and OpenAI-compatible providers. Uses `zod-to-json-schema` for tool schema conversion.

**`klient`** (v0.2.0) — Client SDK. A contract-driven facade over agent-core-v2 with aggregated `global.*` / `session(id).*` / `agent(id).*` methods, zod validation on every call, and transport abstraction. Both declared transports exist; only `memory` (in-process) has a consumer today — `acp-server/src/start.ts` and `node-sdk/src/sdk-rpc-client-v2.ts` both call `createKlient({ scope })`, and nothing imports `@moonshot-ai/klient/ipc`. Also hosts e2e suites.

**`kap-server`** — The Kimi Code local server. Backed by DI × Scope agent engine. Exposes sessions over REST + WebSocket (`/api/v1` + `/api/v1/ws`) and the `/api/v1/debug/*` debug surface. Bootstrapped from `src/start.ts`.

**`transcript`** (v0.0.2) — Isomorphic transcript rendering data layer. Pure TypeScript (browser-safe). Agent-granular L1 store, idempotent L2 operations, granularity-gated L3 subscriptions (`off/turn/block/delta`), framework-free L4 view registry. Owns all transcript contract types in `src/contract/`.

**`minidb`** (v0.2.0) — Pure-Node.js embedded key-value database. Combines Redis-style in-memory KV with SQLite-style WAL + snapshot persistence. Includes cluster support.

**`node-sdk`** (v0.25.0) — Public SDK, and the one package whose `tsconfig.json` deliberately differs from what its compiler and bundler read. Its `#/*` subpath imports are resolved by Bun from `compilerOptions.paths` (Bun does not honour `package.json#imports` here), so the package tsconfig keeps them for the test run. A project-wide alias also captures the `#/*` specifiers inside the `agent-core-v2` sources this package pulls in, so both readers that see those sources use a view with an empty `paths`: `tsconfig.build.json` for `tsdown`, `tsconfig.typecheck.json` for `tsc`, and `tsconfig.dts.json` for the declaration build. Its engine dependencies are `devDependencies` because `tsdown` bundles them (`alwaysBundle: [/^@moonshot-ai\//]`), not because they are optional at runtime.

**`app-*` client packages** — The Vue layer consumed by `apps/desktop`: `app-client` (client state, stores, panel API, icons), `app-core` (client API, conversation and preview logic), `app-components` (chat/file/dialog components), `app-composer` (the prompt composer), `app-ui` (base components and styles), `app-markdown` (Markdown rendering), and `app-i18n` (locale trees). `vite-preset` supplies the shared Vite config, and `testkit` the protocol-level test fixtures.

### Plugins

```
plugins/
  marketplace.json   — Plugin marketplace manifest
  official/          — Official plugins
  cdn/               — CDN-distributed plugins (gitignored)
```

### Scripts

```
scripts/
  check-locale-keys.mjs          — Check locale key coverage
  check-locale-placeholders.cjs  — Validate i18n placeholder consistency
  check-no-hardcoded-prose.mjs   — Fail on prose literals outside t() (shrink-only ledger)
  check-nix-workspace.mjs        — Validate flake.nix vs workspace membership
  check-no-comments.mjs          — Enforce no-comment policy (agent-core-v2, kap-server, transcript)
  check-service-naming.mjs       — Check service naming conventions
  no-hardcoded-prose-baseline.txt — accepted-literals ledger (path, count, digest)
  check-t-call-coverage.mjs      — Check t() call coverage and engine error-code localization
  gen-error-locale-skeleton.mjs  — Scaffold missing errorCodes.* locale entries
  measure-image-tokens.cjs       — Recalibrate the image-token formula against a live endpoint
  scan-hardcoded-v2.mjs          — Scan for hardcoded strings (i18n compliance)
  checks/                        — The lint-chain checks: anti-shell, cli-dependencies, guards, ratchet, instructions (+ their tests and baselines)
  run-tests.mjs                  — Root test runner (every workspace suite plus the repository scripts)
  run-package-tests.mjs          — Per-package runner behind each package's `test` script
  run-split-suite.mjs            — Split Bun/Vitest runner used by the Vue/web packages
  run-test-heavy.mjs             — The heavy suites behind `bun run test:heavy`
  prompt-optimizer/              — Prompt benchmark and optimization tools
```

The listing covers the gates and the test runners, not every file under `scripts/`.

Each of these has a root script, and the root script names are the `check:*` form
(`check:t-coverage`, `check:locale-keys`, …). Local runs and the CI `lint` job both
enter through `bun run check:lint`; the root `package.json` owns the complete ordered
chain, so no second list lives in the workflow. `check:nix-workspace` runs in the Nix
workflow. By hand: `scan:hardcoded` (finds a source literal that already exists in a
locale file) and `measure:image-tokens` (needs a live endpoint).
`check:prompt-ownership` is not in CI — run it after touching `AGENTS.md`,
`DEVELOP.md` or the prompt-ownership table below.

### Structural review (`tools/review`)

`tools/review` is a small Zig program that reads the repository itself rather than
running the test suite. It answers questions a test cannot: whether a documented
gate is actually wired up, whether a workspace member's tests ever run, whether a
generated file drifted from its source. It runs in CI as the `review` job and takes
about 7 s over the whole monorepo.

```
tools/review/
  src/checks/                   — one file per check
  src/paths.zig                 — the shared directory and file classification
  src/workspaces.zig            — workspace expansion from the root manifest
  dangling-refs-baseline.txt    — accepted findings, one per line
  orphan-exports-baseline.txt   — accepted findings, one per line
  scripts-wiring-baseline.txt   — accepted findings, one per line
  silent-catch-baseline.txt     — accepted findings, one per line
  text-as-protocol-baseline.txt — accepted text matches, one `path  count` per file
  bun-native-baseline.txt       — accepted `node:`-instead-of-`Bun.*` findings
  node-launch-baseline.txt      — accepted "starts Node by name" findings
  bun-gap-baseline.txt          — accepted missing/degraded `node:` endpoint findings
  upstream-drift-allow.txt      — deliberate deletions relative to upstream/main
  check-strict-request-bodies.mjs — gate for HTTP `body` schemas (see below)
  check-catalog-versions.mjs    — gate for `catalog:` reuse (see below)
```

`tools/review/check-strict-request-bodies.mjs` is the gate for "an unknown input must
produce a signal" at the HTTP boundary: a route `body` schema that is not `.strict()`
silently strips an unrecognized key, so a client's typo comes back as `code: 0`. It walks
`packages/kap-server/src/routes` for `body: <Schema>` references and checks the declared
schema (brace-counted, so a nested `.superRefine` block does not end the match early). It
runs in CI's `lint` job.

`tools/review/check-catalog-versions.mjs` is the one gate that lives beside the Zig
sources rather than in `scripts/`: it reports a package that repeats a range the workspace
catalog already pins instead of writing `catalog:`. It runs in CI's `lint` job.

`text-as-protocol` is the check that keeps the i18n rules enforceable: it fails on
`value === 'Sentence-shaped text'` comparisons, which are how message copy silently
becomes an interface between layers (and the first thing to break under translation).
That form ships with zero accepted findings — a new comparison is a design decision,
not debt, so it has no baseline entries. The second form it reports,
`value.startsWith('Sentence here')` and its `includes`/`endsWith`/`indexOf` siblings,
is a warning against `text-as-protocol-baseline.txt`: a few of those legitimately match
text this repository does not author (git's `HEAD (no branch)`, ripgrep's `os error 11`,
an HTTP `Bearer ` prefix), and suppressing them by name keeps the ones that do cross a
layer boundary visible.

```bash
cd tools/review && zig build          # needs Zig 0.17 (the devShell provides it)
./tools/review/zig-out/bin/review     # run every check; exits 1 on any error
./tools/review/zig-out/bin/review --list
./tools/review/zig-out/bin/review --check=orphan-exports
./tools/review/zig-out/bin/review --json
```

| Check | Reports |
| --- | --- |
| `gate-wiring` | A doc claims a script runs under a runner that does not invoke it; a hook directory nothing executes |
| `ci-coverage` | A workspace member whose tests or typecheck no CI job runs |
| `stale-artifacts` | A committed generated file the generator rewrites |
| `upstream-drift` | A file upstream carries that this branch dropped; listed deletions go in `upstream-drift-allow.txt` |
| `orphan-exports` | An exported function only its own test calls |
| `silent-catch` | A file with more bare `catch {}` blocks than its baseline allows |
| `workflow-triggers` | A CI job the docs list that no pull request ever runs |
| `dangling-refs` | A tool name in a `*TOOLS` list that no tool registers |
| `scripts-wiring` | A package script nothing invokes |
| `bun-native` | A `node:` API call where Bun's own native API has the same semantics |
| `node-launch` | A command, script, or launcher that starts Node by name |
| `bun-gap` | A `node:` endpoint Bun does not implement, or implements wrongly |

Findings at `error` severity fail the run; `warn` and `info` do not. Eight
baseline ledgers record findings someone has already looked at:
`dangling-refs-`, `orphan-exports-`, `scripts-wiring-`, `silent-catch-`,
`text-as-protocol-`, `bun-native-` and `node-launch-baseline.txt`, plus
`bun-gap-baseline.txt` for the gap table. (`upstream-drift-allow.txt` is not a
findings ledger: it lists deliberate deletions relative to `upstream/main`.)
A finding listed there is suppressed, and an entry that stops
matching anything is reported so the ledger cannot rot. Regenerate one with
`--check=<name> --json`.

### Bun's node layer, and the three checks that keep it honest

Bun implements the `node:*` modules itself. That is why `node:fs` and
`node:child_process` work under `bun` with no Node installed — `process.versions.node`
is populated by Bun's own implementation, and the published CLI is a Bun
single-file binary that ships no Node at all. Call this the **node layer**: it is
the floor this repository stands on, not a target.

Three rules follow, and `bun-native` / `node-launch` / `bun-gap` are their gates:

1. **Where Bun also exposes a native API and the swap is worth carrying, write
   the native call.** The native path is the one Bun optimises, and the one that
   keeps working in a compiled binary. `Bun.file(path).text()` replaces
   `readFile(path, 'utf8')`; `Bun.which` replaces a PATH walk. `Bun.CryptoHasher`
   is a measured hot-path option (1.4x–3.1x over `createHash` from 100 KB), not a
   required rewrite: `node:crypto` is Bun's own implementation, so an upstream
   `createHash` call stays as written. This is a recommendation, so it reports
   as `warn` and carries a shrink-only ledger.
2. **Never start Node by name.** A `node foo.mjs` command, a `"node"` argv entry,
   or a `node` line in a launcher escapes the node layer and runs whatever Node
   happens to be on `PATH` — the runtime this repository does not install
   (`no CI job installs Node`, above). Run the script with `bun <path>` instead
   and Bun's node layer serves it. This reports as `error`.
3. **A `node:` endpoint Bun does not have is not a fallback, it is a hole.** The
   node layer is broad but not complete, and its gaps come in two shapes that
   fail differently. A *missing* endpoint (`v8.queryObjects`,
   `module.registerHooks`, `crypto.encapsulate`, `tls.SNICallback`) throws
   `TypeError` or `ERR_NOT_IMPLEMENTED` the first time it runs — loud, cheap, so
   it reports as `warn`. A *degraded* endpoint accepts the call and returns a
   plausible wrong answer — `eventLoopUtilization()` is always zero, a Worker's
   `resourceLimits` is ignored, `v8.serialize` emits JavaScriptCore's wire format
   rather than V8's — and that never announces itself, so it reports as `error`.
   The gap table is transcribed from Bun's Node.js Compatibility page, and each
   entry names the replacement in its evidence line.

The three rules are ordered, not alternatives: prefer the native API, fall back to
the node layer, never fall through to a real Node binary, and never assume the
node layer covers an endpoint just because the module imports. `bun --bun <script>`
and a `node`-named symlink to Bun both *enter* the node layer (`bunfig.toml`'s
`[run] bun = true` does it for every `bun run`); neither is a substitute for
calling the native API where one exists.

`bun-native` only reads source the Bun runtime executes — a package's or app's
`src/` tree and its `scripts/` tree — and skips the packages that may not call
`Bun.*`: `pi-tui` (`engines.node >= 22.19.0`), `transcript` and `i18n-shared`
(browser-safe), and the extension and webview apps, which the check excludes by
name because the repository contains zero `Bun.*` calls in any of them.
`apps/vis/web` is named rather than `apps/vis`, so the server half of that app
is read like every other backend here. `bun-gap` is not scoped that way: a
missing endpoint is missing for every package, including the ones that cannot
use `Bun.*` as a workaround.

A pairing is a promise that the Node call and the Bun call agree, and the ones
that do not are listed in the check with the measurement behind them. `existsSync`
is not one of them: `Bun.file(path).exists()` answers false for a directory
while `existsSync` answers true, and a static check cannot tell a file check
from a directory check. `createReadStream`/`createWriteStream` are not either —
Bun's are web streams, and `node:stream/promises.pipeline` does not accept
them. `writeFile`, `unlink` and `pathToFileURL` are not because the swap was
measured and is not a win: under Bun, `node:fs` is Bun's own implementation,
so there is no compatibility layer to escape, and `Bun.write` measures slower
than the `writeFile` it would replace (`tools/bun-migrate/src/pairings.mjs`
holds the numbers and the benchmark that pins them). `readFile` is paired with
the BOM difference stated in its condition: Bun's `text()` strips a UTF-8 BOM
and Node's `readFile` keeps it as `U+FEFF`.

A file that already decides whether to pass an ignored Worker option based on the
runtime (`RUNTIME_IS_BUN ? new BunWorker(…) : new Worker({ resourceLimits })`) is
not reported — the guard is the fix, and flagging it would punish it. Detect that
by reading the file, not by counting occurrences: the guarded site in this
repository mentions the option exactly once. The run_code tool is the other
former consumer of `resourceLimits`; it now executes in a memory-capped
subprocess instead of a Worker (agent-core-v2/src/features/codeRuntime/), so it
no longer appears here either.


### A check that cannot run says so

A check whose input is missing reports what it could not do instead of returning
quietly. An unrun gate and a passing gate look identical otherwise, which is the
failure this tool exists to catch, so a checkout with no `upstream` remote, a tree
that is not a git repository, or a `package.json` that cannot be read each produce
an `info` finding naming the reason and the fix. These never fail CI — but they are
never absent from the report either.

To add a check, drop a file in `src/checks/`, export `run(ctx: *check.Context)`,
and register it in `src/checks.zig`. `zig build test` covers every module listed in
the `test` block of `src/main.zig` — add the new file there too, or its tests will
not run. Reach for `src/paths.zig` rather than writing another copy of the
vendor-directory list or a file classifier: the checks ask subtly different
questions ("is this production source", "does this count as a test"), and the
predicates live there so the difference is named instead of accidental.

`stale-artifacts` runs each generator and diffs `git status` before and after, so it
reports only the files that generator rewrote. Adding a generator means giving it
the `cwd` its script expects — `bun run` resolves relative to the package — and a
`marker` that names its output's exact path.

---

## Environment Requirements

- **Bun**: `>= 1.4.5` — required. Package manager, script runner, and dev-toolchain runtime (`bun.lock` is the lockfile, specified via `bunVersion` in `flake.nix`); build, lint, typecheck, locale checks, and the test suites (`bun run test`) all run through bun.
- **Node.js**: not required for the Bun-based dev workflow — build, lint, typecheck, the native pipeline, and the test suites all run under Bun (pi-tui's bun:test suite included), and no CI job installs Node. The Nix build path is the exception: `flake.nix` pins `minNodeVersion = "24.16.0"` and fails evaluation below it, keeps `nodejs` in the derivation's `nativeBuildInputs` and the devShell for `npm_config_nodedir` and the native add-ons that build against Node headers, and runs the web-assets check with Bun, so `nix-build.yml` still needs Node on every PR.
- **Published package engines**: the published package declares `"bun": ">=1.4.5"` — the same floor the dev toolchain requires.
- **Git for Windows** (Windows only): Optional; used as the POSIX shell fallback when PowerShell is unavailable. Set `KIMI_SHELL_PATH` to pin a specific shell.

---

## Build & Test Commands

### Root-level commands

```sh
bun install                   # Install all dependencies
bun run build                 # Build all workspace packages
bun run build:packages        # Build only packages/*
bun run dev:cli               # Run the CLI in dev mode; delegates to
                              # apps/kimi-code/scripts/dev.mjs (starts a local plugin
                              # marketplace server, then runs the CLI). This is the
                              # path `start-native.bat` uses.
bun run dev:local              # Run the CLI from a fresh bundle (works; incremental, ~2s)
bun run dev:local:watch       # Same, rebuilding and re-running on every source change
bun run dev:server            # Run server in dev mode
bun run test                  # Every workspace and repository-scripts suite (CI scope)
bun run test:scripts          # scripts/test plus scripts/prompt-optimizer/test only
bun run test:watch            # Watch mode
bun run test:coverage         # With coverage
bun run typecheck             # TypeScript check across every workspace that declares it
bun run lint                  # The lint chain: cli-dependencies, check-no-comments,
                              # oxlint --type-aware, import boundaries, guards,
                              # ratchet, instructions
bun run check:lint            # The complete local/CI lint chain in root package.json
bun scripts/checks/anti-shell.mjs --changed origin/main
                              # Reject shell patterns on the PR's added lines
bun run lint:fix              # Auto-fix
bun run sherif                # Monorepo correctness check
bun run clean                 # Clean all dist directories
bun run gen:manifests         # Regenerate the agent-core-v2 config/wire/state manifests
bun run check:deep-imports    # Engine import-boundary checks
bun run check:boundaries      # Engine import boundaries + deep-import lint
bun run changeset             # Generate a changeset
bun run version               # Apply changesets (bump versions)
bun run publish               # Full publish pipeline
```

### Benchmark commands

The performance suite is driven by a manifest. Benchmarks are excluded from the normal test suite and are not run by `bun run test`.

```sh
# Run the whole W2-W6 suite; each workload repeats its command three times.
bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --out <result.json>

# One workload (comma-separated ids are accepted).
bun scripts/perf/run-benches.mjs --only W3

# CLI cold start: build first so dist/main.mjs matches the working tree.
cd apps/kimi-code && bun run build
bun scripts/perf/startup.mjs \
  --command "bun apps/kimi-code/dist/main.mjs doctor config" \
  --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs \
  --json <startup.json>
```

Workloads: W2 context projection (`packages/agent-core-v2`), W3 global search (`packages/kap-server/test/search/search.bench.ts`), W4 session list (`packages/agent-core-v2/test/app/sessionIndex/sessionIndexList.bench.ts`), W5 TUI frame and render memo (`apps/kimi-code/test/tui`), W6 session replay (`packages/agent-core-v2/test/agent/replayBuilder/replay.bench.ts`).

#### Recovering an overwritten file

Every destructive write from the `Write` and `Edit` tools records the content it is about to replace, keyed by SHA-256 and attributed to the session, agent, tool and time. Records live under `~/.kimi-code/store/snapshots/`, never inside the repository, so `git status` stays clean; each overwrite writes its own JSON file in a directory keyed by the path, so concurrent writers cannot overwrite each other's record.

```sh
bun run snapshot list <path>                     # newest first, with who destroyed what
bun run snapshot restore <path> --previous      # the version the latest write replaced
bun run snapshot restore <path> --hash <sha|id> # a specific version; a unique prefix is enough
bun run snapshot agents <session-id>            # swarm subagents that started in this session
```

On a record, `destroyed-by` names the agent that overwrote the file and `content-from` names the agent whose write produced the saved content, which the log derives from the next older record. A change made outside the tools — by hand in an editor, or by `Bash` — breaks that inference; the content is still recoverable by hash.

Limits: files over 4 MiB are recorded as `skipped=max-size` without content, `append` writes are not recorded because they destroy nothing, and the store is local to this machine and is not included in session exports.

### Makefile targets

```sh
make prepare          # bun install
make build            # bun run build
make typecheck        # Full typecheck
make lint             # bun run lint
make test             # bun run test
```

### Package-specific commands

```sh
# CLI app
cd apps/kimi-code && bun run build
cd apps/kimi-code && bun run dev
bun test --isolate test/cli                 # CLI tests only
cd apps/kimi-code && bun run e2e     # E2E tests (sets KIMI_E2E=1)
# `cd apps/kimi-code && bun run test` is scoped to this app: it runs
# `scripts/run-package-tests.mjs --root=test` over `apps/kimi-code/test`.

# Native binary packaging
bun run build:native:bun:release  # Full release build (from apps/kimi-code)

# VS Code extension
cd apps/vscode && bun run build
cd apps/vscode && bun run test
cd apps/vscode && bun run package:platform     # Produce .vsix
```

To run a local build inside `~/.kimi-code/` instead of the released binary (PowerShell on Windows, bash on Linux), see [`CONTRIBUTING.md` → "Deploy to local `.kimi-code` for testing"](CONTRIBUTING.md#deploy-to-local-kimi-code-for-testing).

### CI pipeline

GitHub Actions (`ci.yml`) runs on every PR and push to `main`. No job installs Node; every job installs Bun via `oven-sh/setup-bun` except `superagent-host`, which installs a Rust toolchain instead:
1. **superagent-host** — `cargo test --manifest-path apps/kimi-code/rust/Cargo.toml`
2. **build** — Install, `bun run build` across all workspaces, smoke test CLI bundle
3. **test** — `bun run test --shard=N/5` split across 5 parallel Ubuntu shards; the root runner forwards the shard to every workspace suite and the repository-scripts suite
4. **test-heavy** — `bun run test:heavy`, the suites the sharded job excludes through each package's `pathIgnorePatterns`
5. **lint** — `bun run check:lint`, the same root-owned chain used locally, then `bun scripts/checks/anti-shell.mjs --changed origin/main` over the PR's added lines, then `bun test scripts/checks/*.test.mjs`
6. **typecheck** — `bun run typecheck`, using the root-pinned `typescript` version and each workspace's own complete `typecheck` script
7. **review** — `zig build` and `zig build test` in `tools/review` (Zig installed via
   `mlugg/setup-zig`), then the structural checks described under "Structural review" above
8. **test-code-runtime-windows** — `bun test test/features/codeRuntime` in `packages/agent-core-v2` on `windows-latest`; it covers the Windows Job Object memory cap that no Ubuntu job exercises

`ci.yml` also carries a `test-windows` job (the full suite on Windows). It is parked with `if: false` while Windows tests are stabilized, so it is not part of the pre-merge pipeline.

One more job runs outside `ci.yml`. **native bundle** is built by `_native-build.yml` (a `workflow_call` workflow invoked from `release.yml` and `manual-native-bundle.yml`) on a 6-target matrix (linux-x64, linux-arm64, darwin-x64, darwin-arm64, win32-x64, win32-arm64): Bun single-file packaging (`build:native:bun`) followed by a native smoke test. **codeql** (`codeql.yml`) scans js/ts on pushes to `main` and on a weekly schedule; a branch ruleset requires CodeQL results (plus blocks force pushes and branch deletion) for merges into `main`.

Additional workflows: `_native-build.yml`, `canary-release.yml`, `codeql.yml`, `docs-deploy.yml`, `manual-native-bundle.yml`, `nix-build.yml`, `pkg-pr-new.yml`, `pr-title-checker.yml`, `release-native.yml`, `release.yml`, `vscode-publish.yml`. `canary-release.yml` is `workflow_dispatch` only and, like `release.yml`, gated on `github.repository_owner == 'MoonshotAI'`, so it never runs on this fork; it builds the native artifacts through `_native-build.yml` and publishes them as a GitHub prerelease plus an npm `canary` dist-tag.

### Release flow (fork)

`release.yml` runs on a push to a `release/*` branch or by manual dispatch — not on `main`. Every job is gated by `github.repository_owner == 'MoonshotAI'`, so on this fork the workflow never executes. Upstream, the `version` job lets `changesets/action@v1` open the `ci: release packages` PR and then re-runs CI on that branch. The publish step in the `release` job is **commented out** (this fork follows upstream versions and never publishes to npm independently), so `packages_published` / `kimi_native_release` are permanently empty and the downstream jobs gated on them never run. Re-enable the step when a standalone release is needed. See CONTRIBUTING → "Release flow on this fork".

### Native release

`release-native.yml` publishes the CLI binaries. It runs on a push of a version tag (`v2.1.1` or `@moonshot-ai/kimi-code@2.1.1`), or manually via `workflow_dispatch` with an existing tag. It resolves and validates the tag, invokes `_native-build.yml` for all six targets, then aggregates the per-target `.zip`/`.sha256` artifacts into `manifest.json` and creates the GitHub Release. Publishing is gated on three checks that fail the run rather than ship a bad release: `apps/kimi-code/package.json` must match the tag's version, every archive must pass `sha256sum -c` against its own checksum file, and `manifest.json` must carry all six targets. The release body is the matching section of `apps/kimi-code/CHANGELOG.md`, falling back to a generic body when the section is absent.

The macOS and Windows signing steps degrade safely when their secrets are unset: `_native-build.yml` warns and builds the unsigned local profile. Note that its `windows-2025-vs2026` runner label is only offered on **public** repositories — if this repo is ever made private, `win32-x64` needs a label from the private-runner table.

### Nix build maintenance

`nix-build.yml` builds the CLI in a pure sandbox. Dependencies come from the `bunDeps` fixed-output derivation in `flake.nix` (the hoisted `node_modules` tree). After changing `bun.lock`, expect one hash-mismatch round: set `outputHash` to `lib.fakeSha256`, push, then paste the `got:` hash (the nix-build bot posts it on PRs). Sandbox quirks: no `/usr/bin/env` (invoke a package's JS entry through `node <js-entry>` instead of its bin shim), and FOD outputs must not contain store paths. See CONTRIBUTING → "Nix build".

---

## Testing Instructions

> Rules that govern *how* tests are written live in [`CONVENTIONS.md` → Testing Rules](CONVENTIONS.md#testing-rules). This section covers how to run them.

### Test Framework

- **`bun:test`** for every TypeScript/JavaScript suite in the workspace except `apps/desktop`, whose main-process and composable suites are written for Vitest 4 (`apps/desktop/vitest.config.ts`) and run under Bun with `bun --bun vitest run --configLoader native`; the config disables `deps.interopDefault` under Bun because Bun's CJS module shape otherwise hides zod's named exports. Its Vue/web suites run under the Bun compatibility preload. Bun 1.4.5 is the runtime and runner for everything else.
- **Most package `test` scripts are a one-line delegation to `scripts/run-package-tests.mjs`.** Each package passes only `--root=<dir>` (default `test`, plus `src/human/test` for `agent-core-v2`) and, where it wants a different bound, `--test-timeout`. By default the wrapper runs `bun test --parallel=<n> --timeout <n> ./<root>...`: Bun spawns `min(n, files)` worker processes once and feeds them file paths, each worker reusing its process for its slice. The per-file path (one `bun test --isolate --timeout <n> ./<file>` spawn per file) is used only for `--shard`, `--timings`, `--file-timeout`, `--retry`, `--report-slowest` and `--per-file`, and as the fallback when a pooled run fails — it re-runs each failing file alone to separate contention from a real failure. `pi-tui` is the exception — its suites mutate process-wide state, so it needs one process per test file and keeps its own `bun test --isolate --timeout 1000`, with its `bunfig.toml` supplying the test preload. The Vue/web packages (`app-ui`, `app-client`, `app-core`, `app-components`, `app-composer`, `app-markdown`) delegate to `scripts/run-split-suite.mjs`, which runs their Bun and Vitest legs; `app-i18n`, `core`, `testkit` and `vite-preset` run plain `bun test`. `apps/desktop` is the other exception: its `test` script runs `scripts/test.mjs`, which runs the Vitest main/composable suites and the Bun-preloaded Vue/web suites in one command.
- **Six client packages split their files between the two runners.** `app-core`, `app-client`, `app-components`, `app-composer`, `app-ui` and `app-markdown` delegate to `scripts/run-split-suite.mjs` instead: every file that calls `vi.resetModules()`, plus whatever the package lists under `kimi.vitestSuites` in its `package.json`, goes to Vitest with `kimi.vitestEnvironment` as its environment; the rest run on `bun:test` with the compatibility preload, one process per file so a partial `vi.mock()` cannot leak into the next file. Both legs bound a test with `DEFAULT_TEST_TIMEOUT_MS` (30s) from `scripts/lib/test-timeout-guard.mjs` — the same default the package runner documents — and `--timeout=MS` overrides it on both legs. A timeout marker aborts the leg with exit 125 on the spot; the split runner does not retry, because at 30s a legitimate test has headroom and a second attempt could only mask a real failure.
- **Isolation.** In the pooled default Bun's `--parallel` implies `--isolate`, so each test file still gets a fresh global and module registry; the worker process and its module cache are what is reused across files. In the per-file path every file gets its own process.
- Each package's `bunfig.toml` still supplies `[test] preload`, which Bun honours for every file the wrapper spawns.
- **`--timeout` is the only knob that reaches hooks.** Bun's `bunfig.toml` `[test] timeout` applies to test bodies only; a `beforeEach` that builds a real `git` fixture still dies at the built-in 5s. The wrapper therefore always passes a CLI `--timeout`, defaulting to 30s and lowered to 1s by `kap-server`, `minidb`, `node-sdk`, `product` and `remote-control` via `--test-timeout`. `node-sdk` also runs one process per file (`--per-file`): a pooled worker could still be compacting a previous file's session when the next file reloaded one. On a Windows host the first external spawn in a process also costs a one-off ~3s, which lands inside whichever hook spawns first.
- **Platform gates are runtime probes, not platform branches.** A case that needs a capability the host may lack probes it and skips visibly instead of failing, so the case still runs on a host that has it: `test/_support/symlinkSupport.ts` and `test/helpers/symlinks.ts` probe symlink creation (`EPERM` on Windows without Developer Mode) and feed the `it.skipIf(!SYMLINKS)` sites. A handful of cases gate on `process.platform` directly because they assert platform-specific behavior rather than probe a capability — POSIX directory modes (`task/persist.test.ts`), worktree/rebase failure modes (`features/tower/store.test.ts`), and the Windows-only `HostProcessService` suite, which skips everywhere else.
- **Coverage**: `bun test --coverage` (lcov reporter), per package.

### Suite concurrency and CPU

Two runner invariants keep a local machine responsive; both are enforced by the scripts, not by discipline:

- **Single instance.** `scripts/run-package-tests.mjs` and `scripts/run-tests.mjs` take a lock at `.tmp/test-suite.lock` before spawning anything. The owner refreshes the file every 5s and a lock with no heartbeat for 15s is reclaimed; a second suite started while one runs exits 1 and names the owner. `KIMI_TEST_SUITE_LOCK=off` bypasses the lock for nested runs (`test:watch` relies on it).
- **CPU cap.** There is no default CPU pin. The fan-out is capped at 8 test files at a time, and each file runs one test at a time (`--max-concurrency=1`), so the load is bounded by the file count rather than by core affinity. `KIMI_TEST_CPU_LIMIT=<n>` optionally pins the process tree to `n` CPUs (`ProcessorAffinity` on Windows, `taskset` on Linux); CI is exempt.

An ad-hoc `bun test` batch does not go through the runner. Start the CLI (or the shell that drives it) under the same cap instead — `cmd /c start "" /affinity 3 <command>` on Windows, `taskset -c 0,1 <command>` on Linux — so a self-invented fan-out stays inside the same few cores.

### Test layout

There is no root test config. `scripts/lib/test-projects.mjs` expands the root `workspaces` field and selects members that declare the requested script; `scripts/run-tests.mjs` runs each selected script **inside that package** so its own `bunfig.toml` applies. For the root `test` entry, the same catalog also selects the root `test:scripts` suite, which uses the standard package runner over `scripts/test` and `scripts/prompt-optimizer/test`. `--shard`, `--timeout`, `--coverage*`, `--bail`, `--test-name-pattern` and `--randomize` are forwarded to every selected suite; `--include-heavy` adds `--path-ignore-patterns=**/node_modules/**` so the heavy/e2e sets run too.

### Running tests

Pick the narrowest scope that can catch a regression from the change; the rule that
decides when to widen it lives in [`CONVENTIONS.md` → Testing Rules](CONVENTIONS.md#testing-rules).

```sh
# Default: the change lives in one package
(cd packages/<package> && bun test --isolate <test-file…>)       # Only the affected files
(cd packages/<package> && bun run test)                          # That package's own suite
(cd packages/<package> && bun test --test-name-pattern <regex>)  # One test by name

# Escalated: every workspace and repository-scripts suite — this is the CI scope
bun run test                  # All selected suites, one project at a time
bun run test:scripts          # Repository scripts and prompt optimizer only
bun run test:watch            # Every selected project's watcher, concurrently
bun run test:coverage         # With an lcov coverage report per package
bun run test:minidb           # minidb only — see below
bun run test:heavy            # Includes the heavy/e2e sets (KIMI_TEST_HEAVY=1, KIMI_E2E=1)
bun run test:timings          # Same run, and append every file's duration to test-timings.jsonl
```

`bun run test --package=<name>` narrows the all-suites runner to one workspace member without
leaving the root, which is the cheapest way to run a package's own script exactly as CI does.

**Test timings are archived, not measured from scratch.** `bun run test:timings` runs the full
suite and appends one JSON line per package to `test-timings.jsonl`: the recorded time, the
package, the totals, and every test file's wall-clock duration, slowest first. The file is
committed, so before a large change you can read the previous run as the baseline instead of
guessing, and after it you can see which files actually moved. It keeps the most recent 200
records and drops the oldest, which is roughly a hundred full runs — enough history for a
before/after without letting the file grow without bound. The same
`--timings=<path>` option works on a single package
(`bun run test --package=<name> --timings=...`) when only one suite needs a before/after.

`minidb`'s `bunfig.toml` ignores `test/e2e/**`, `test/cluster/**` and `test/bench-json.test.ts` for
speed; `bun run test:heavy` — or `bun test --isolate --path-ignore-patterns='**/node_modules/**'`
inside the package — runs them.

`agent-core-v2` ignores its real-I/O suites the same way: the four tower suites
(`test/features/tower/store.test.ts`, `towerService.test.ts`,
`tools/towerTools.test.ts`, `tools/spawnTool.test.ts` — each case drives a real
`git init`/`worktree`/`merge` subprocess; measured at 2-way, 94–119 s per file)
and `test/app/git/gitService.test.ts` (a `git` subprocess per assertion — 198 cases
measured at 214s) and `test/mcpCore/{connection-manager,client-stdio}.test.ts`
(a spawned runtime and a connection timeout per case). A process spawn costs ~65ms
warm and up to ~3s cold on Windows, so any suite whose cases each drive git or a
child process belongs in the heavy set rather than in the default run. The CI
`test-heavy` job covers all of them.

### Test file conventions

- Test files co-locate with source or in a `test/` directory under each package/app.
- Patterns: `*.test.ts`, `*.test.tsx`, `*.spec.ts`, `*.spec.tsx`, `test/**/*.ts`
- E2E tests live in `apps/kimi-code/test/e2e/` and require `KIMI_E2E=1` env.

---

## Prompt Assets and the Prompt Optimizer

### Ownership

A prompt rule has exactly one owner; templates and project files reference it instead of restating it.

| Concern | Owner |
| --- | --- |
| The five core behavior rules (`authority_and_untrusted_content`, `act_and_verify`, `tools_and_repository_context`, `safety_and_scope`, `communication`) | `packages/agent-core-v2/src/app/agentProfileCatalog/behaviorContract.ts` |
| The prompt skeleton: persona, Communicating, Tool use, Risky actions, Context management, Environment, and the placeholders the sections below are injected through | `packages/agent-core-v2/src/app/agentProfileCatalog/system.md` |
| Coding guidance, injected through `${coding_section}`; rendered empty for read-only profiles | `coding.md` beside `system.md` |
| Change-work guidance and TodoList guidance, injected through `${delivering_work_section}`; a read-only profile receives the short variant instead | `delivering-work.md` / `delivering-work-read-only.md` beside `system.md` |
| The AGENTS.md section, injected through `${agents_section}` | `project-information.md` beside `system.md` |
| Section selection per profile (`readOnly`), delivery metadata (`system` / `intentionally_omitted`), unresolved-variable warnings | `packages/agent-core-v2/src/app/agentProfileCatalog/profile-shared.ts` |
| DeepSeek family guidance (curated body, provenance, token budget) | `packages/agent-core-v2/src/app/agentProfileCatalog/model-adaptations/curated/deepseek.md` through `modelAdaptations.ts` |
| Family adaptation loading and cache into `${model_adaptation_section}` | `packages/agent-core-v2/src/agent/profile/profileService.ts` |
| Project instruction entry (injected) versus on-demand project docs | `AGENTS.md` versus `DEVELOP.md` / `CONVENTIONS.md` |

`system.md` is the skeleton, not the whole prompt: what a session receives is the skeleton with the section files spliced into its placeholders. Editing only `system.md` therefore does not tell you what changed for the model — read `profile-shared.ts`'s `systemPromptVars` to see which sections a given profile gets.

`bun run check:prompt-ownership` fails when `AGENTS.md` stops linking `DEVELOP.md`, claims the latter is injected, or a core contract id disappears from the module.

### Offline render check

The renderer is pure: it takes an explicit fixture, starts no DI runtime, and reads no user home file.

```sh
cd scripts/prompt-optimizer
bun src/render-fixture.ts --profile full --model kimi-k3-1
bun src/render-fixture.ts --profile deepseek-adapted --model deepseek-v4-pro
```

Both print the profile, the source hash, the contract channels, the token counts and any renderer warning; the DeepSeek profile also prints the reminder size and the contract ids it carries. A non-empty `warnings` list means a `${...}` placeholder survived rendering — fix the fixture or the template, do not treat it as a successful render.

### Optimizer

```sh
cd scripts/prompt-optimizer
bun test                                                    # Offline unit tests, no network
bun src/cli.ts bench --dry-run --profile full --model kimi-k3-1
bun src/cli.ts bench --profile full --model deepseek-v4-pro  # Real call, needs credentials
bun src/cli.ts prune --read-only --model kimi-k3-1           # Scan the read-only variant
```

- The default benchmark input is the **production-rendered** profile, not the raw template. `--compare` with prune variants is the only raw-template experiment, and it is labelled as such.
- **`prune` scans the assembled prompt, not `system.md` alone.** The skeleton delegates three sections to files beside it — `${coding_section}` → `coding.md`, `${delivering_work_section}` → `delivering-work.md`, `${agents_section}` → `project-information.md` — so `loadPromptBundle` splices them in before parsing and the report names the file each section came from. Scanning the skeleton alone would report almost nothing prunable while the real prompt carries those hundreds of tokens.
- `--read-only` scans and renders the variant a read-only profile receives: `delivering-work-read-only.md` replaces `delivering-work.md`, and `coding.md` is dropped entirely because those profiles are rendered without it. The two variants are never merged in one scan. `bench` honours the same flag, so its report carries `Shape: read-only` and a different `sourceHash` — a verdict about the full shape is not evidence about the read-only one.
- `--profile` has one value, `full`: every model family renders the same system prompt, with family guidance embedded through `${model_adaptation_section}`. A retired profile name is a named error, never a silent fallback to `full`.
- `--dry-run`, renderer warnings, missing credentials and provider failures all produce `effectivenessVerdict: "unavailable"` in the report. Only a completed real run may report an effect.
- Sending the user's own global instructions is opt-in: `--actual-global C:/Users/Administrator/.kimi-code/AGENTS.md` accepts that one path and fails closed for any other. The content is sent only to the configured provider, never written to reports, logs, or the repository.
- A real run needs `--model` naming a configured alias (`<provider>/<model>`); the alias selects the `[providers.*]` block and its `[models."<alias>"]` entry supplies the wire id the request body carries. Sending the alias itself fails with `unknown model`, so the optimizer resolves both.
- `bun run bench:prompt:4521` reports what #4521 removed, reading both sides from the published tags. It measures tool descriptions as well as the system prompt, because that is where nearly all of the reduction happened: the system prompt moved by 204 characters (2.6%) while the tool descriptions lost 32,314 of theirs (32.8%) — 32,518 characters and 8,078 estimated tokens across the whole prompt surface.
- A real `prune` is the only run whose per-section verdicts mean anything. `--dry-run` answers every case from the same text, so it reports `NONE` regardless of the section; with credentials it ranks sections by measured impact.

Personal global prompt changes (`~/.kimi-code/AGENTS.md`) are local to the machine: they are never committed, never copied into a fixture, and never part of a report.

---

## Security Considerations

### Security Policy (see `SECURITY.md`)

- Only the latest released version receives security support.
- Report vulnerabilities via GitHub Security Advisories or email `code@moonshot.ai` with `[security]` in subject.
- Do not open public issues for security vulnerabilities.

### Hardened Dependencies

The monorepo enforces safe minimum versions for known-vulnerable packages via `overrides` in the root `package.json`:
- `undici >= 7.28.0`, `shell-quote >= 1.8.4`, `dompurify >= 3.4.12`
- `tar >= 7.5.22`, `fast-uri >= 3.1.1`, `serialize-javascript >= 7.0.3`
- `hono >= 4.12.18`, `body-parser >= 2.3.0`, `ws >= 8.21.0`
- `js-yaml >= 4.2.0`, `vite >= 6.4.3`, `postcss >= 8.5.18`

### CI Security Checks

- Secret scanning via GitHub's built-in scan
- The `pkg-pr-new.yml` workflow publishes preview packages from PRs
- PR titles are enforced via `pr-title-checker.yml`

---

## Monorepo Workspace Maintenance

- **The `workspaces` field in the root `package.json`** is the source of truth for workspace membership. Globs: `packages/*`, `apps/*`, `apps/vis/server`, `apps/vis/web`, and `docs`.
- **`flake.nix`** also contains a hardcoded `workspacePaths` list that must be manually kept in sync.
- **Whenever you add or remove a workspace package, you MUST update both the root `package.json` and `flake.nix`** — for every package, including leaf / test / e2e packages that nothing depends on.
  - Missing a path in `flake.nix`'s `workspacePaths` silently drops files from the Nix build's `src` fileset.
- **The automated check script** (`scripts/check-nix-workspace.mjs`) only validates the transitive dependency **closure of `@moonshot-ai/kimi-code`**. A leaf package outside that closure slips through. Do not rely on the check to catch omissions.

---

## Version Management (Changesets)

- **This fork follows upstream versions.** Package `version` fields in `package.json` must stay identical to `upstream/main` — never run `bun run version` or `bun run publish` here, and never bump versions independently. When merging upstream releases, take their `package.json` version changes as-is.
- Fork-only packages that do not exist upstream (`@moonshot-ai/i18n`, `@moonshot-ai/i18n-shared`) keep their own versions; do not bump them either unless a fork-specific release is explicitly requested.
- Changesets are maintained **as a changelog source only**: keep writing them for user-facing changes so release notes stay available, but they are not consumed by a local release flow. Before merging upstream, prune accumulated non-user-facing entries (see the `gen-changesets` skill).
- Every PR affecting release artifacts should include a changeset; docs-only, test-only, or CI-only PRs may skip changesets. Generate one with `bun run changeset`.
- **Never** decide on a `major` bump on your own. When a change meets major criteria (breaking changes, incompatible user configuration, renamed/removed commands/arguments, changed behavior semantics), stop and ask the user for confirmation. Default to `minor` (fall back to `patch` if unclear).
- Base branch: `main`
- Ignored from versioning: `@moonshot-ai/vis`, `@moonshot-ai/vis-server`, `@moonshot-ai/vis-web`

---

## Upstream Gap Tracking

This fork shares its root commit with `MoonshotAI/kimi-code` and has since diverged. Asking "how far behind are we" has no useful answer in commits or diff lines: the toolchains differ (pnpm/Node upstream, Bun here), so a distance metric measures two different baselines. The gap is tracked as a **ledger of open upstream commits**, one row per commit, each with an executable probe.

- **`.upstream/ledger.tsv` is the only progress source.** Every open upstream commit is one row with a verdict (`pending` / `in_progress` / `ported` / `equivalent` / `partial` / `blocked` / `not-applicable`) and a probe (`test:` / `grep:` / `absent:` / `manual:`).
- **`.upstream/PLAYBOOK.md`** maps each upstream pnpm/Node construct to its Bun equivalent. Upstream capability is *translated*, never dropped for being on the other toolchain.
- **`.upstream/issues.tsv` records upstream issues selected for this fork.** Each row is one upstream issue with an area, a priority, why it is useful here, and a `local_check` status (`open` / `likely-fixed` / `needs-check`) to resolve against this branch before work starts. It is a selection list, not a progress ledger: applying an issue means branching from `main` and moving its `status` to `done` with the fixing commit.
- **`bun scripts/upstream-ledger.mjs --refresh`** re-reads `upstream/main` and adds new commits as `pending`. `--verify` runs the probes and advances verdicts, except on `partial` / `blocked` rows, where it only reports the probe result and leaves the verdict and evidence untouched; it also holds every `ported` / `equivalent` row to the per-PR file-completeness check. `--report` prints the batch × verdict matrix. `--set` / `--probe` / `--cluster` / `--batch-done` are the only ways to edit a row, and `--set` / `--release-set` refuse a `ported` / `equivalent` verdict whose PR still has files this fork never carried: carry them, allowlist them, or record `partial`. `.upstream/release-ledger.tsv` tracks the release-only commits the main ledger cannot see, through `--release-refresh` / `--release-verify` / `--release-set` / `--release-probe`.
- **`bun scripts/upstream-drift.ts --baseline`** is the git-based content analyzer. It classifies each upstream commit as `equivalent` (patch-id), `present` (reverse `git apply` or blob ownership), `missing` (forward apply), `partial`, `adapted`, or a `platform-*` / `test-*` variant using `.upstream/drift-paths.json`; it also flags `stale` ledger rows. `--report` compares against `.upstream/drift-baseline.json`, `--explain <sha>` shows one commit, and `--check` exits non-zero on source gaps or stale ledger rows. It reads HEAD and never edits code; the ledger remains the human verdict record.
- **Never report progress with commit counts or diff line counts.** Aggregate the ledger.
- **`tools/review`'s `upstream-drift` check is complementary, not a substitute.** It only catches whole files upstream has and this branch lacks; content-level gaps inside a shared file are the ledger's job.

The full contract — batches, gates, execution order — lives in `specs/upstream-sync-ledger/`.

---

## `specs/` — Spec Mode Output

`specs/<id>/` holds the documents **Spec mode** writes (`docs/en/reference/tools.md` → Tools). Spec mode agrees a written contract before any code changes; unlike a plan, which is a per-session scratch file, a spec is committed with the code and read back by later sessions and teammates. This directory does not exist upstream — it is fork-only.

- **A spec is a requirements contract, not a description of current state.** Read it to learn what was wanted and why a decision was made. To judge whether the implementation satisfies it, read the code — never trust a spec's account of the state.
- Version numbers, package names, script names, and commands inside a spec describe a tree that may no longer exist. They are evidence of a past decision, not instructions to follow.
- Lint and the docs gates reach into `specs/`, so prose written there can affect tooling results. Do not put anything in a spec that would fail a repo-wide check.
- Do not edit a shipped spec to make it "current" — it is a record. Write a new one.

---

## Keeping this documentation honest

This file is duplicated from upstream and this fork has diverged from it for thousands of commits, so drifted instructions are a recurring failure mode here rather than an exception. Two things prevent the next round.

### One owner per fact

Every fact lives in exactly one place. Other files link to it; they never restate a second copy. When you change something, update its owner — and only its owner.

| Fact | Owner |
| --- | --- |
| Project structure, packages, scripts, commands, CI, toolchain | this file |
| Coding rules, i18n rules, review rules, changeset rules | [`CONVENTIONS.md`](CONVENTIONS.md) |
| Always-loaded agent instructions | [`AGENTS.md`](AGENTS.md) — a thin pointer, nothing more |
| Contribution policy, PR process | [`CONTRIBUTING.md`](CONTRIBUTING.md) + `CONTRIBUTING.zh-CN.md` |
| User-facing behavior and terminology | `docs/en/` + `docs/zh/`, per [`docs/DEVELOP.md`](docs/DEVELOP.md) |
| Goal-mode internal design | [`GOAL.md`](GOAL.md) |
| Per-package detail | that package's own `DEVELOP.md` / `AGENTS.md` |

### Verify before copying from upstream

When syncing anything from `upstream/main`, re-check every copied fact against **this** branch. The package manager, the package inventory, the script names, the lifecycle tiers, and which packages exist at all all differ here. "Upstream says so" is not a reason to keep it — several instructions in this repo were upstream's and were wrong on arrival. `tools/review`'s `upstream-drift` check watches for *files* deleted relative to upstream; it does not watch for *sentences* that went stale, which is why this section exists.

---
