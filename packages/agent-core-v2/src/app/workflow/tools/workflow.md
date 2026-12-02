Run multi-phase orchestrated agent workflows in the background.

## Operations

- **`run`** — Launch a built-in workflow (`name`) or inline script (`script`) and return `run_id` immediately (result arrives as a notification). Default deadline is 30 minutes (`deadline_ms` overrides for a single run); tight synchronous loops with no `await` abort at 30s.
  - `Workflow({ operation: "run", name: "deep-research", args: "..." })`
  - `Workflow({ operation: "run", script: "export const meta = { name: 'quick', description: '...' };\nphase('search');\nreturn await agent('Search...');", args: "..." })`
- **`status`** — Check progress: `Workflow({ operation: "status", run_id: "wf_1" })`
- **`wait`** — Block until done: `Workflow({ operation: "wait", run_id: "wf_1", timeout_ms: 60000 })`
- **`cancel`** — Cancel a run: `Workflow({ operation: "cancel", run_id: "wf_1" })`

## Built-in workflows (when to use)

- **`deep-research`** — Thorough, multi-source cited research with adversarial 3-juror fact-checking.
- **`code-review`** — Multi-dimensional parallel review (security, performance, correctness, maintainability).
- **`test-generator`** — Analyze code, plan cases, generate tests with mocks, and validate.
- **`refactor-planner`** — Impact analysis and phased refactoring plan with rollback steps.
- **`bug-triage`** — Parse logs/traces, inspect suspect code, identify root cause, and generate fixes/repro.
- **`pr-description`** — Analyze diffs and generate PR body, changelog entries, and reviewer guidance.
- **`architecture-review`** — Detect circular dependencies, coupling, and layer violations.
- **`security-audit`** — Scan for OWASP Top 10, secrets, injection, and auth flaws with prioritized fixes.
- **`migration-planner`** — Plan dependency/framework upgrades with compatibility shims.

## In-script globals

Inline scripts run JavaScript in a workspace-jailed sandbox with:
- `agent(prompt, opts?)` — Spawn subagent (`opts`: `agentType` default `'coder'`, `schema`, `label`); returns parsed JSON/text or `null` (never throws).
- `parallel(thunks)` — Run thunks concurrently and return results array.
- `pipeline(items, ...stages)` — Stream each item independently through stages (no barrier).
- `phase(title)` / `log(message)` — Update progress phase / write log.
- `readFile(path)` / `writeFile(path, content)` / `glob(pattern)` / `exists(path)` — Workspace-jailed file IO.
- `args` — Input `args` string.
- `fetch(url, opts?)` — HTTP request (`method`, `headers`, `body`; 15s timeout); returns `{ ok, status, body }`, never throws.
- `search(query)` — Web search returning `{ title, url, snippet }[]` (`[]` on failure, never throws).
- `exec(command, opts?)` — Run shell command in workspace (`opts`: `timeoutMs` default 30s, `cwd` relative); returns `{ stdout, stderr, exitCode }`, never throws.
