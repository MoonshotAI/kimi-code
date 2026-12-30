# @moonshot-ai/klient

Contract-driven client SDK for the agent-core-v2 engine. One facade, two
transports — you pick the transport **once** at creation; everything after
that is byte-identical:

```ts
import { bootstrap, logSeed, resolveLoggingConfig } from '@moonshot-ai/agent-core-v2';
import { createKlient } from '@moonshot-ai/klient/memory';   // or '/ipc'

const { app } = bootstrap({ homeDir }, [
  ...logSeed(resolveLoggingConfig({ homeDir, env: process.env })),
]);
const klient = createKlient({ scope: app });

const env = await klient.global.env();
const sessions = await klient.global.sessions.list({ limit: 20 });

const session = await klient.global.sessions.create({ workDir: process.cwd() });
const agent = klient.session(session.id).agent('main');
agent.events.on('assistant.delta', (e) => process.stdout.write(e.delta));
agent.events.on('agent.loop.event', ({ event }) => {
  if (event.type === 'turn.ended') console.log('\ndone');
});
await agent.prompt({ input: [{ type: 'text', text: 'Say OK.' }] });

await klient.close();
```

## Architecture

```
facade (klient.global.*, klient.session(id).*, session.agent(id).*, *.events.*)
   ↓ single-object params, zod-validated
contract (procedure schemas, shared by all transports)
   ↓
KlientChannel { call, listen }   ← the only transport SPI
   ↓
ipc │ memory
```

- **Facade** — aggregated methods, no engine service tokens, no
  `onDid*`/`onWill*` event names. There is no escape hatch to raw services:
  the facade is the public contract.
  - `klient.global.*` — `sessions.*` (incl. `create`), `workspaces.*`,
    `config.*`, `providers.*`, `models.*`, `catalog.*`, `auth.*`, `flags.*`,
    `plugins.*`, `hostFs.*`, `env()`.
  - `klient.session(id).*` — `get/setTitle/update/status/close/archive/
    restore/fork/createChild`, `approvals.*`, `questions.*`,
    `interactions.*`, `agents()`.
  - `session.agent(id).*` — `prompt/steer/cancel/runShellCommand/
    cancelShellCommand/getModel/setModel/setPermission/getUsage/getContext/
    getPlan*/getTasks*/stopTask/getTaskOutput`.
- **Contract** — every method has a zod input tuple + output schema, validated
  on the client before send / after receive (default on; `validate: false` to
  disable). Validation is sub-µs for typical payloads — cheaper than the JSON
  serialization the wire already pays.
- **Events** — `klient.events.on(...)` for the global bus
  (`config.changed`, `kosong.models.changed`, `session.archived`, …),
  `session(id).events.on('metadata.changed' | 'interactions.changed' |
  'interactions.resolved')`, and `agent(id).events.on('turn.started' |
  'assistant.delta' | 'tool.call.started' | 'agent.loop.event' | …)`.
  Underlying subscriptions are shared and ref-counted; payloads are
  validated; bad payloads drop to `events.onError`.

## Transports

| entry | options | events |
|---|---|---|
| `@moonshot-ai/klient/ipc` | `{ socketPath, token? }` | same socket |
| `@moonshot-ai/klient/memory` | `{ scope }` (a bootstrapped engine app scope) | direct emitter/bus subscription |

`ipc` and `memory` share one in-process dispatcher, so they behave identically
by construction; `memory` additionally JSON round-trips every value so results
cross the same JSON boundary a socket transport would impose. The IPC host
ships with the transport: `serveKlientIpc({ scope, socketPath })`.

The same conformance suite runs against both transports in this
package's tests (`test/helpers/conformance.ts` — one test file per transport).

## KAP v1 regression cases

Run `pnpm -C packages/klient test:v1` from the repository root. The same
[protocol cases](../../tests/scenarios/v1-compatibility.test.ts) run in regular
Vitest shards. Each case starts a real server with an isolated testkit home,
a scripted model and a fresh workspace. No developer daemon is probed.

To check a dedicated local server, explicitly set `KIMI_SERVER_URL` for the
`test:v1` command. Supply `KIMI_SERVER_TOKEN` for token authentication and
`KIMI_SERVER_E2E_CWD` for a directory the server can use. This mode creates
and archives sessions, uploads files and may incur model charges. Use a
disposable test account and workspace. An unreachable server fails the run.
The ordinary test command never opts into a live server.

Each run writes an HTML timeline and structured JSON under a unique directory
in `reports/kap-v1` or `KIMI_SERVER_E2E_REPORT_DIR`. Events contain protocol
fields and identifiers. Headers, file bytes and message contents are omitted.

`pnpm -C packages/klient docker:e2e` builds from tracked files and runs both
the facade tests and the isolated v1 cases in a container with no external
network. It needs no user home or credentials. Reports go to
`reports/docker-kap` or `KIMI_SERVER_E2E_REPORT_DIR_HOST`.

## Scope

The facade covers the global (app), session, and agent surfaces shown above.
What it deliberately leaves out (for now): onWill/hook-style interception
(engine hooks are in-process `createHookRegistry` participants and not wire-exposable), file
upload (v1 multipart REST only), and the terminal surface (v1 REST + WS
only).

## Smoke check

```sh
pnpm -C packages/klient smoke
```

`examples/smoke.ts` boots an in-process engine (memory transport) and asserts
the `global` facade end-to-end — no server needed. `examples/basic.ts` is a
shorter narrated tour; `examples/context-usage.ts` traces context-size
readings through a real prompt (requires `KIMI_EXAMPLE_MODEL` +
`KIMI_EXAMPLE_API_KEY`).
