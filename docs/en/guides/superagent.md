# SuperAgent mode (experimental)

SuperAgent is an experimental resident mode: external events arrive, a deterministic gate and a model assessment decide whether the work is taken, and accepted work runs as a durable ticket in its own worker session. You are only interrupted when a decision is required.

This is not a subagent call and not a scheduled job. The runtime lives inside the open Kimi Code window by default (in-process); the first window also starts a minimal background host (Rust) that stays up while any Kimi Code window is open and exits on its own once the last one closes. `kimi web` (or `kimi server`) is an optional host rather than a prerequisite. Its state survives a restart, but the runtime only runs while a host is up with the experiment on.

::: warning
A worker runs in its own Git worktree, but as your current OS user and outside any sandbox. Treat SuperAgent like a colleague with shell access to the repository. For untrusted input, run it inside a container or VM.
:::

## How a ticket is created

1. A source delivers new events: the local inbox directory and GitHub poll, while Feishu pushes them to a webhook. Each event carries a stable external id, so consuming the same event twice does not create a second ticket.
2. The gate admits the event as an `explicit` request (an allowlisted person addressed the agent, or a participating thread continues) or as an `inferred` candidate.
3. Only an admitted candidate reaches the model assessment. The assessment judges every enabled policy rule exactly once and either accepts, ignores, or reports the candidate as unavailable.
4. Accepting creates an immutable mandate, a ticket, a subscription, and the first assignment. A worker session and worktree start from that assignment.
5. The worker reports `progress`, `waiting`, `ready`, `blocked`, `failed`, or `dropped`. `ready` completes the ticket by default; with `review_ready` on, the ticket instead waits in review for the coordinator's acceptance. When the report names a pull request, the ticket instead follows that pull request until it is merged or closed. `blocked` and `failed` raise one concrete question and wait for an answer.

The router answers a candidate with one of four decisions: `accept` takes the work, `attach` sends a message that explicitly points at an existing ticket to that ticket (resuming it when it ended and its mandate still revalidates), `ignore` declines, and `unavailable` means the candidate could not be read. A follow-up the executor already owns is not assessed: the message goes to the executor, and the router session receives a notice that allows only stopping that ticket with `SuperAgentStop` when the person asked to stop.

In the default `observe` mode, an `inferred` candidate that would be accepted is recorded as "would accept" and no ticket is created. Explicit requests are unaffected by `observe`.

## Enable SuperAgent

SuperAgent is off by default. Enable the experiment and restart Kimi Code; the runtime then starts inside the window:

```toml
# ~/.kimi-code/config.toml
[experimental]
superagent = true
```

The per-process alternative is `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`. `/experiments` toggles the same flag interactively. The flag decides at process start whether the runtime exists, so turning it on mid-session takes effect after a restart of Kimi Code.

The flag alone does not guarantee a started runtime. At startup a project must also resolve: `workspace_id` when set, otherwise a project containing the working directory, materialized from that directory when no record exists yet. Enabling the experiment where no project resolves starts nothing. `/superagent` retries the start and reports why it still failed; `GET /status` and the event stream try once more but still answer when the start fails (`started: false`).

Start `kimi web` only when you want the runtime to outlive the window, or when you need the Feishu webhook callback:

```sh
KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1 kimi web
```

The background host (Rust) is started by the first window. It supervises an HTTP-free engine process that holds the store lock, stays up while any Kimi Code window is open, and exits within seconds after the last window closes. Windows reach it over a local pipe (Windows named pipe / POSIX socket); when it is unavailable (for example the binary is missing) a window falls back to the in-process runtime, and then to the REST API of `kimi web`.

Enabling the flag is not the same as taking work. The runtime reports what setup is still missing: `setup.problems` on `GET /api/v1/superagent/status`, `/superagent status` and the panel Overview in the TUI, and `kimi superagent status` (exit code `3` while setup waits) each list what is missing and the setting that fixes it. The cheapest path is to let a coding agent walk you through [SuperAgent setup](./superagent-setup.md).

## Run without the TUI

`kimi superagent` runs and inspects the same server from a plain terminal, so the runtime can stay up without a TUI window attached:

```sh
kimi superagent start --daemon
kimi superagent status
kimi superagent logs --lines 100
kimi superagent stop
```

`start --daemon` launches `kimi web` detached with `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1` in the current directory, writes its server logs to `<KIMI_CODE_HOME>/superagent/daemon.log`, records the pid in `<KIMI_CODE_HOME>/superagent/daemon.pid`, and returns once `GET /api/v1/superagent/status` reports `started`. When that does not happen in time, it prints the log tail and exits non-zero. `start` without `--daemon` runs the server in the foreground.

`stop` pauses dispatch and new evaluations (`POST /api/v1/superagent/pause`) and leaves the server running. Add `--server` to also shut down the detached server; that only happens when this command started it, so a `kimi web` you started yourself is never stopped.

If a live server is already registered, `start` and `status` report its status instead of starting a second one. The commands use the same instance registry and `server.token` as the TUI's `/superagent` command, so both surfaces address the same runtime.

## Configure sources and policy

The `[superagent]` section sets the workspace, accept mode, worker slots, poll intervals, attention timing, inbox directory, and the optional GitHub and Feishu sources. See [Config files](../configuration/config-files.md#superagent).

```toml
[superagent]
accept_mode = "observe"
max_workers = 3
allowed = ["alice"]
inbox_dir = "/home/me/superagent-inbox"

[superagent.github]
repo = "owner/name"
token_env = "SUPERAGENT_GITHUB_TOKEN"
mention = "@kimi-agent"
```

`router_model` and `worker_model` bind the assessment and execution sessions to different model aliases; unset, both follow the default model. The change applies only to sessions created afterwards; an existing router or worker keeps its original binding.

`allowed` is required. It names the people whose messages may become explicit work, both from the local inbox and from GitHub unless `[superagent.github] allowed` overrides the list. With an empty list no sender is on the allowlist, but an explicitly configured admission cell still admits work, and unless `accept_mode` is `off`, a listed bot or a non-direct follow-up in a participating thread also reaches the gate.

The token itself is read from the named environment variable; it never enters a prompt, a ticket, or a log.

Every source has its own cursor. A restart resumes from the cursor instead of replaying old events.

The local inbox reads request files from `<inbox_dir>/inbox/*.json` and moves each file to `processed/` once it has been read; malformed files go to `failed/`. One file is one request:

```json
{
  "actor": { "id": "alice" },
  "text": "Fix the failing checkout test",
  "threadKey": "inbox:checkout"
}
```

`actor.id` and `text` are required; `name`, `threadKey`, `externalId`, and `addressed` are optional. `threadKey` groups follow-ups into one thread, and the file name supplies the external id when `externalId` is omitted.

::: warning
The inbox directory is a trust boundary. A request file names its own `actor.id`, defaults `addressed` to `direct`, and is not authenticated, so anyone who can write a file into `<inbox_dir>/inbox/` speaks as an allowlisted person. `inbox_dir` defaults to the state directory; keep that directory writable only by you, and treat a custom `inbox_dir` — and every program that drops files into it — as trusted.
:::

Replies to inbox requests are written to `<inbox_dir>/outbox/` as one JSON file per reply, named after the SHA-256 of the delivery's idempotency key. Each record carries `idempotencyKey`, `threadKey`, `body`, and `at`; a retried delivery with the same key leaves the existing record untouched, so a crash cannot post the same reply twice. SuperAgent never reads the outbox back; a host-side consumer watches the directory and delivers the records.

### Rules and the observe-to-auto flow

Proactive rules are what turn an inferred candidate into work. Each rule carries an `id`, a `name`, an optional `enabled` flag (default `true`), and an `instruction` the assessment applies to the candidate. In `auto` mode a candidate is accepted only when at least one enabled rule matches and the assessment has settled direction and intent evidence; in `observe` mode the same run is recorded under "would accept" instead.

Define rules in `[superagent]`:

```toml
[[superagent.rules]]
id = "triage"
name = "Triage new issues"
instruction = "Label and route new issue reports without changing code"
```

Or create them from the TUI Policy tab: press <kbd>N</kbd> and type `id | name | instruction`. The panel validates the slug, rejects an empty field or a duplicate id, and PATCHes `/policy` with the new rule appended, which makes the policy API-owned. Either path works; the config path keeps the policy under config ownership.

The flow is the same in both cases. Start in `observe`, let candidates accumulate in the Policy tab's `would accept` list, adjust the rule instructions until the right candidates match, then switch `accept_mode` to `auto` (config) or press <kbd>M</kbd> in the panel (or `PATCH /policy`) to let matched inferred candidates become tickets. The [`superagent`](../configuration/config-files.md#superagent) reference lists the rule fields and their limits.

### GitHub

`[superagent.github]` polls one repository: issue comments, new issues and pull requests, pull request state, and — for every tracked pull request thread, when `comments` is on — its review comments and reviews, plus head-commit check runs.

- A review comment or review becomes a trigger on the pull request thread. A review's body summarises the review state (`approved`, `changes_requested`, …) and carries its summary, and a reviewer is treated like a commenter: `addressed` is `mention` only when the text names the agent. Bot reviewers (`type: Bot`, a `[bot]` login, or a listed `bots` entry) are machine senders, so they become inferred candidates only when listed as bots.
- Check runs on the pull request head commit are reported as machine events from the `github-actions` actor. The first poll that sees an aggregate `failure`, `cancelled`, or `timed_out` emits one trigger listing the failed checks; the same commit and conclusion is not reported again, and a passing rerun after a failure is reported once. Add `github-actions` to `bots` if these events should reach the assessment.
- An issue or pull request assigned to `me` is addressed (`direct`) even when it never mentions the agent.
- `timeout_ms` sets the per-request HTTP timeout in milliseconds; the default is `30000`.

### Feishu

`[superagent.feishu]` adds a Feishu (Lark) event source. It supports two inbound transports, and the runtime never polls Feishu:

- **Long connection (WebSocket)**: the background host connects to Feishu directly, so no `kimi web` and no public callback URL are needed. Pick "receive events/callbacks through a persistent connection" under Events and Callbacks → subscription mode in the Feishu developer console. The background host owns the connection, heartbeat, fragment merging, and acknowledgements; mapping, allowlist filtering, dedupe, and the cursor stay in the engine.
- **Webhook callback**: `kimi web` serves `POST /api/v1/superagent/sources/feishu/events`, which needs a reachable address or a reverse proxy.

```toml
[superagent.feishu]
app_id = "cli_xxxxxxxxxxxx"
app_secret_env = "FEISHU_APP_SECRET"
verification_token_env = "FEISHU_VERIFICATION_TOKEN"
mention = "@kimi-agent"
allowed_users = ["ou_xxxxxxxxxxxxxxxx"]
```

Create a custom app on the Feishu open platform, enable its bot, and subscribe it to the `im.message.receive_v1` event. The callback URL is:

```text
http://<host>:<port>/api/v1/superagent/sources/feishu/events
```

Feishu calls the URL with a `url_verification` request when you save it; the route answers its `challenge` when the `token` matches the verification token read from the variable named by `verification_token_env` (or `FEISHU_VERIFICATION_TOKEN`). Every message callback must carry the same token, otherwise it is rejected.

`allowed_chats` and `allowed_users` are hard filters applied before the gate: an event from any other `chat_id` (`oc_...`) or sender `open_id` (`ou_...`) is acknowledged with `code: 0` and discarded. `allowed_users` also becomes `sources.feishu.allowed` in the policy; when it is unset, the source inherits `superagent.allowed`. A direct (p2p) message is addressed; a group message is addressed only when it mentions the bot, matched by the `mention` name or id, or by any mention when `mention` is unset. Bot and app senders are ignored.

The KAP server protects every REST route with its bearer token, and Feishu cannot add one to its callback. Put the webhook behind a small reverse proxy that injects `Authorization: Bearer <server.token>`, or run the server with `--dangerous-bypass-auth` on a trusted network only. Keep the server bound to loopback otherwise; message text becomes worker input, so untrusted senders should stay outside the allowlists.

`encrypt_key_env` (or `FEISHU_ENCRYPT_KEY`) enables request signing and payload decryption. The route requires `X-Lark-Signature` to equal `sha256(timestamp + nonce + encrypt_key + raw body)`, computed over the body as received, and rejects a request whose `X-Lark-Request-Timestamp` (seconds) is more than five minutes away from the server clock; set `timestamp_tolerance_ms` in this table (or `FEISHU_TIMESTAMP_TOLERANCE_MS` in the environment) to change the window. When an Encrypt Key is configured, Feishu sends `{"encrypt": "<base64>"}`, which the route decrypts as AES-256-CBC with a key of `sha256(encrypt_key)`, the first 16 bytes as the IV and PKCS#7 padding. Encrypted message events and encrypted `url_verification` challenges both work; a payload that cannot be decrypted (wrong key, broken padding, invalid JSON) is rejected with `40001`, and the key is never echoed back. The verification token inside the decrypted payload is still checked, so keep it configured.

::: warning
Without an Encrypt Key the webhook checks the static verification token only: the signature headers are not verified, so anyone who learns that token, or who captures one delivery, can replay or forge message events — only a repeated message id is deduplicated. The server logs a one-time warning the first time it accepts an event without signature verification. Configure an Encrypt Key so every callback must carry `X-Lark-Signature` inside the timestamp window.
:::

When the runtime cannot start, or intake fails, the route answers HTTP `500` with the `50001` envelope and does not keep the message id, so Feishu retries the delivery and the retry is processed; a delivery that was accepted is still deduplicated, and the source cursor records only accepted message ids.

Replies go to the originating chat as a text message whose `uuid` is derived from the delivery id. Feishu has no reply marker in the message body, so a retry after a crash can post the same reply twice inside Feishu's deduplication window; deliveries stay at-least-once.

### Policy

`GET /api/v1/superagent/policy` returns the current policy; `PATCH` replaces the fields it carries (`accept_mode`, `rules`, `sources`) and keeps the rest. Each source policy holds:

- `allowed`: people whose messages may become explicit work.
- `bots`: bot accounts whose messages may become inferred candidates.
- `admission`: per-row cells (`listed_unaddressed`, `unlisted_addressed`, `unlisted_unaddressed`) that decide which messages the gate admits, as `ignore`, `inferred`, or `explicit`.

A `PATCH` makes the policy API-owned: from then on the `[superagent]` config no longer overrides it, even across restarts. `POST /api/v1/superagent/policy:reset` rebuilds the policy from the config file and hands ownership back to it, so later config changes apply again. The response carries the same `policy`, `version`, `affected`, and `evaluations` fields as `PATCH`. Resetting a policy that already matches the config is idempotent: the version does not change.

Policy changes bump the version and notify affected tickets. A live mandate is not revoked immediately: it is revalidated before the ticket resumes, so removing a sender or disabling a rule can refuse a resume.

## Work with tickets

Each ticket keeps its own state independent of the worker session. A ticket can have several assignments over its life; only the worker's final report — or, with the review gate on, the coordinator's acceptance — ends it. A `ready` report completes the ticket on its own; with `review_ready = true`, a ready ticket without a pull request waits in review until the coordinator accepts it with `SuperAgentAccept`. When the report names a pull request, that pull request is bound to the ticket and the ticket waits for its outcome. A merge or close observed while the worker is still running is stored on the ticket and applied as soon as the ticket becomes ready.

- Worker slots default to 3. A human message can take one extra slot and has priority over new work.
- An idle worker session is reclaimed like any other session and resumes on the next input.
- `stop` withdraws the mandate immediately. `retry` opens a new assignment for a blocked or failed ticket. `pause` stops dispatch and new evaluations without ending anything.
- When a ticket ends, the next health sweep offers its worktree for cleanup and removes it only when the worktree is clean and its branch has no commits beyond the base; a dirty worktree or a branch with unique commits stays, and the branch is never deleted.

## Spaces (worklines)

A space is a named workline that groups related tickets and their durable context; it does not change execution isolation — every ticket still runs in its own git worktree.

- `SuperAgentSpace` with `list` or `get` reads worklines; `create` needs a name and accepts `goal`, `projects`, and `context`; `update` changes one by id or name. Names are unique, compared case-insensitively.
- `SuperAgentDispatch` accepts a space id or name in `space`; the ticket is recorded under that space. A dispatch into an unknown space is refused and creates no ticket.
- The space `goal` and `context` are injected into every worker assignment for that space; `SuperAgentRemember` with `scope: "space"` records a constraint that applies only to that workline.
- `SuperAgentSpace` with `context` reads the current context and its revision; `context-write` must carry the revision from that read, and a stale write is refused. Context changes reach later assignments and resumes, not a turn that is already running.
- The coordination-mode state block shows space names and each space's open-ticket count; the `SuperAgentRead` overview lists spaces too.
- Deleting or archiving a space is not offered yet; space records and ticket membership persist with the state.

## Control from the TUI

`/superagent` prefers the in-process runtime of the current window and only falls back to REST when there is none: it reads `server.token` from the Kimi data directory and finds a live loopback instance; when neither is available it says how to enable it.

| Command | Action |
| --- | --- |
| `/superagent` or `/superagent status` | Show workspace, run state, accept mode, ticket counts, and health |
| `/superagent tickets` | List open tickets with their stage and id |
| `/superagent spaces` | List spaces with each one's open-ticket count and goal |
| `/superagent ticket <ticket-id>` | Show one ticket's mandate, worker session, latest report, pull request, and end state |
| `/superagent sources` | List sources with enabled state, failures, and last error |
| `/superagent poll <source-id>` | Poll one source now |
| `/superagent policy` | Show the policy version, accept mode, enabled rules, and sources |
| `/superagent policy reset` | Rebuild the policy from the config file and hand ownership back to config |
| `/superagent stop <ticket-id>` | Stop one ticket and withdraw its mandate |
| `/superagent pause` | Stop dispatch and new evaluations |
| `/superagent resume` | Resume dispatch and evaluations |
| `/superagent panel` | Open the full-screen panel |
| `/superagent start` | Report whether the runtime is reachable, or how to enable and start it |

The panel has six tabs — Overview, Tickets, Spaces, Sources, Policy, and Health. Use <kbd>Tab</kbd> to switch tabs and <kbd>↑</kbd>/<kbd>↓</kbd> to move the selection. <kbd>S</kbd> stops the selected ticket, <kbd>R</kbd> retries it, <kbd>A</kbd> types an answer to its pending question, <kbd>O</kbd> shows its worker session id, <kbd>P</kbd> pauses or resumes the runtime, <kbd>F</kbd> polls the selected source now, <kbd>C</kbd> resets the policy to the config file, <kbd>M</kbd> cycles the accept mode, <kbd>Space</kbd> toggles a rule or cycles the selected admission cell, <kbd>E</kbd> edits a rule instruction, <kbd>N</kbd> creates an entry, <kbd>X</kbd> removes the selected allowlist actor, bot, or admission row, <kbd>Ctrl+R</kbd> refreshes, and <kbd>Esc</kbd> closes the panel. The Tickets tab shows the selected ticket's mandate, latest report, pull request, and end state above the list; the Spaces tab shows each space's open/ended ticket counts and the selected space's goal, projects, and context revision.

On the Policy tab the selection walks rules first, then each source's allowlist actors, bots, and admission cells. <kbd>N</kbd> accepts `rule <id> | <name> | <instruction>` (or the bare `id | name | instruction`), `allow <source> | <id> [| <name>]`, `bot <source> | <id> [| <name>]`, and `row <source> | <row>`. Every source change PATCHes `/policy` with the full `sources` map, which makes the policy API-owned.

## REST API

All routes live under `/api/v1/superagent`, use snake_case bodies, and answer with the standard `{ code, msg, data, request_id }` envelope. The event stream below is the one exception: it answers with Server-Sent Events once the stream starts.

| Method and path | Action |
| --- | --- |
| `GET /status` | Runtime status and ticket counts |
| `GET /events` | Server-Sent Events stream of live snapshots (see [Web and desktop event stream](#web-and-desktop-event-stream)) |
| `GET /tickets?state=` | List tickets, optionally filtered by stage (`person`, `working`, `idle`, `ended`), `action`, `attention_only`, `space_id`, or `limit` |
| `GET /tickets/{id}` | Read one ticket |
| `GET /spaces` | List spaces with their open/ended ticket counts and context |
| `POST /spaces` | Create a space (`name` required; optional `goal`, `projects`, `context`) |
| `PATCH /spaces/{id}` | Update a space's name, goal, projects, or context |
| `POST /spaces/{id}/context` | Write the context with the revision from a read; a stale revision returns `40903` |
| `POST /tickets/{id}:stop` | Stop a ticket; body `{ "reason": "..." }` is optional |
| `POST /tickets/{id}:retry` | Open a new assignment for a blocked or failed ticket |
| `POST /tickets/{id}:resume` | Resume a ticket after revalidating its mandate |
| `POST /tickets/{id}:answer` | Answer the pending question; body `{ "answer": "..." }` |
| `GET /policy` | Read the policy |
| `PATCH /policy` | Replace `accept_mode`, `rules`, or `sources` |
| `POST /policy:reset` | Rebuild the policy from `[superagent]` and let the config own it again |
| `POST /pause` / `POST /resume` | Pause or resume dispatch and evaluations |
| `GET /sources` | List sources and cursors |
| `POST /sources/{id}:poll` | Poll one source now |
| `GET /health` | Health entries |

When the experiment is off, every route answers `40423` instead of failing. Unknown tickets answer `40424` and unknown sources answer `40425`.

`POST /sources/feishu/events` is the Feishu callback endpoint, not a client API: it accepts a Feishu challenge or a message event, verifies the optional signature and the token, decrypts an encrypted payload, and hands the mapped trigger to `intake`. It is hidden from the OpenAPI document.

Router and worker sessions stay out of the normal session list: `GET /api/v1/sessions` hides any session whose metadata carries `superagentRole`, and `include_superagent=true` lists them again.

## Web and desktop event stream

This repository defines the event-stream contract for web and desktop panels; the shipped web bundle is external and is wired to it separately. The endpoint replaces polling the status, ticket, source, and health routes:

```text
GET /api/v1/superagent/events
```

The route uses the same KAP bearer token as every other `/api/*` route. `EventSource` cannot attach an `Authorization` header, so a browser client keeps the stream on `fetch` and reads `response.body`, or uses a client that lets it add headers.

The server sends `event: superagent.snapshot` immediately when the stream opens, then once per second while the connection stays open. Each frame's `data:` line is one JSON snapshot:

```text
event: superagent.snapshot
data: {"generated_at":1764384000000,"status":{...},"policy":{...},"tickets":[...],"sources":[...],"health":{...}}

```

The payload is a complete snapshot, not a delta:

```json
{
  "generated_at": 1764384000000,
  "status": {
    "workspace_id": "ws_01",
    "started": true,
    "paused": false,
    "policy_version": "p_7",
    "accept_mode": "observe",
    "tickets": { "open": 2, "ended": 4, "attention": 1, "review": 1, "working": 0, "idle": 0 },
    "evaluations": 3,
    "effects": 2,
    "sources": 2,
    "health": { "ok": false, "errors": 1 },
    "last_event_seq": 128,
    "updated_at": 1764384000000
  },
  "policy": { "version": "p_7", "accept_mode": "observe" },
  "tickets": [
    {
      "id": "ticket_01",
      "title": "Fix the flaky checkout test",
      "stage": "person",
      "action": "answer",
      "worker_session_id": "superagent-worker-ticket_01",
      "attention_id": "attention_01",
      "attention_question": "Which major version?"
    }
  ],
  "sources": [
    { "id": "inbox", "state": "ready", "failures": 0 },
    { "id": "github", "state": "error", "failures": 3 }
  ],
  "health": {
    "ok": false,
    "entries": [
      { "key": "source:github", "state": "error", "detail": "rate limited", "at": 1764384000000 }
    ]
  }
}
```

| Field | Meaning |
| --- | --- |
| `generated_at` | Snapshot time in Unix milliseconds |
| `status` | The `GET /status` object: workspace, run state, ticket counts, evaluation/effect/source totals, health summary, `last_event_seq`, and `updated_at` |
| `policy` | Current `version` and `accept_mode` (`off`, `observe`, or `auto`) |
| `tickets` | Open tickets only, most recently updated first, capped at 100. Each entry carries `id`, `title`, `stage`, `action` when the stage has one, `worker_session_id` from the latest assignment, and `attention_id` plus `attention_question` while an attention is pending |
| `sources` | Every source as `id`, `state` (`ready`, `error`, or `disabled`), and `failures` |
| `health` | `ok` plus health `entries` (`key`, `state`, `detail`, `at`) |

A client replaces its state with every frame: there is no `Last-Event-ID` replay and no event history. An `EventSource` reconnects on its own; a `fetch`-based client reconnects with its own backoff. Either way the first frame after reconnecting is a full snapshot, so nothing needs to be replayed. A stream that starts before the runtime is ready still connects and reports `started: false` until the runtime comes up.

When the experiment is off, the request answers the standard JSON envelope with code `40423` instead of switching to SSE, so a client checks the response content type before reading frames.

Commands stay on REST: `POST /tickets/{id}:stop`, `POST /tickets/{id}:retry`, `POST /tickets/{id}:resume`, `POST /tickets/{id}:answer`, `PATCH /policy`, `POST /policy:reset`, and `POST /pause` / `POST /resume`. The stream only reports state; the effect of a command appears in a later snapshot.

The web UI bundle shipped with `kimi web` is built outside this repository. This endpoint is the live-state contract that bundle consumes.

### WebSocket transport

Clients that can open a WebSocket receive the same snapshots without SSE framing:

```text
ws://<host>:<port>/api/v1/superagent/ws
```

The upgrade carries the same KAP bearer token as every other `/api/*` route, either as an `Authorization: Bearer <server.token>` header or as a `Sec-WebSocket-Protocol: kimi-code.bearer.<server.token>` entry. A browser cannot set headers on `WebSocket`, so it uses the subprotocol form; the server echoes the `kimi-code.bearer.<token>` value back as the selected protocol. A missing or invalid token fails the upgrade with `401`, and any other path is destroyed before the protocol switch.

The endpoint is served on both listeners. A server started with `kimi web --socket <path>` exposes the same WebSocket on the socket's JSONL RPC transport instead of an HTTP upgrade: send `{"type":"ws.open","id":"<id>","path":"/api/v1/superagent/ws"}`, read each frame from `{"type":"ws.msg","id":"<id>","data":"<frame JSON>"}`, and close with `{"type":"ws.close","id":"<id>"}`. Socket mode runs without the bearer token, as it does for REST, and has no HTTP upgrade, so the Host, Origin, and token checks above do not apply there; the owner-only (`0600`) socket file is the access boundary.

Each message is one JSON frame. The first frame arrives immediately after the upgrade with the same payload as the SSE `data:` line, then a new frame follows every second:

```json
{"type":"superagent.snapshot","data":{"generated_at":1764384000000,"status":{...},"policy":{...},"tickets":[...],"sources":[...],"health":{...}}}
```

| Frame | Meaning |
| --- | --- |
| `superagent.snapshot` | A complete snapshot; replace the client state with `data` |
| `superagent.attention` | An attention that became pending after this connection started: `data` carries `attention_id`, `ticket_id`, `title`, and `question`. Sent once per attention; the first snapshot is the baseline, so reconnecting never replays an attention that was already pending |
| `superagent.unavailable` | SuperAgent is disabled; `code` is `40423`. The server sends this single frame and closes with `1011` |

The server pings every 10 seconds and terminates a connection that has stayed silent for 20 seconds. A browser answers pings on its own and owes the server no other frame; the only client frame with an effect is `{"type":"ping"}`, answered with `{"type":"pong"}`, and every other frame is ignored. The transport accepts no commands.

A reconnect replaces the client state with the first frame it receives: there is no cursor, no replay, and no answer to a `Last-Event-ID` header. Each connection is independent, so a client that reconnects must close the old socket itself. As with SSE, commands stay on REST: `POST /tickets/{id}:stop`, `:retry`, `:resume`, `:answer`, `PATCH /policy`, `POST /policy:reset`, and `POST /pause` / `POST /resume`.

## Coordination mode (the main agent only coordinates)

Besides the resident runtime, the main agent of the current window can enter **coordination mode**: after `/superagent mode on` the main agent only coordinates — it turns requests into tickets, organizes worklines, follows tickets, answers a ticket's question and stops tickets; it no longer reads, edits or runs anything itself. `/superagent mode off` restores its normal tools.

- Entry requires the experiment flag, an assembled feature, enabled coordination tools and a startable SuperAgent runtime; any missing prerequisite refuses entry with a reason.
- Tools available in the mode: `SuperAgentDispatch`, `SuperAgentRead`, `SuperAgentRemember`, `SuperAgentSpace`, `SuperAgentAccept`, `SuperAgentAnswer`, `SuperAgentStopTicket`, `SuperAgentModeExit`, plus `AskUserQuestion` and `NotifyUser` for talking to the person. Every other tool is denied on both the disclosure and the execution side.
- A dispatch is **explicit**: it passes no gate, no model assessment, and is not subject to `superagent.allowed` or `accept_mode` — the person at the keyboard is the authority. It is refused while the runtime is paused.
- Execution still happens in `superagent-worker-*` sessions and their worktrees; the mode only changes the main agent's stance in this session, not the ticket lifecycle or policy ownership.
- The mode is mutually exclusive with plan / spec / swarm / tower: entering evicts them, and entering them exits this mode.
- Candidates from remote sources (inbox / GitHub / Feishu) are still assessed by the `superagent-router-*` session and are unaffected.

## Data and recovery

State lives under `<KIMI_CODE_HOME>/superagent/<workspace-id>/`:

- `state.json` — sources, policy, tickets, assignments, attentions, effects, health.
- `events.jsonl` — append-only journal; a torn tail is tolerated. The active file rotates into `events.<n>.jsonl` at 8 MiB, and archives already covered by `state.json` are pruned beyond the newest eight.
- `lock` — the single-writer lock; a stale lock is reclaimed.
- `worktrees/` — one Git worktree per ticket. Once a ticket ends, the next health sweep offers its worktree for cleanup and removes it only when the worktree is clean and its branch has no commits beyond the base. A dirty worktree, a branch with unique commits, or a worktree that is not on disk is left in place, and the branch itself is never deleted.

Every side effect is recorded before it runs. After a restart, running assignments turn into a resume with a recovery note, pending effects are replayed in order, and open attentions are still waiting. The seen-trigger index is durable too: a trigger that was already admitted or rejected stays deduplicated across a restart, and the Feishu webhook seeds its in-memory message set from the persisted source cursor. A reply carries an unpredictable idempotency marker; on retry, a marker only counts when it was authored by the agent account or a listed bot, so another user's comment cannot suppress a reply. Feishu replies are at-least-once because Feishu has no body marker.

## Safety defaults

- One repository, one workspace, one instance; no multi-tenant hosting.
- Two low-risk proactive rules ship enabled (`copy` and `bug-report`), and the default accept mode is `observe`, so they only record would-accept until you switch to `auto`; set `rules = []` or disable them in the panel to start from none. No automatic merge.
- Worker branches use the `agent/` prefix; the pull request is the real merge gate.
- Secrets come from environment variables or the existing provider configuration.
- Router and worker sessions use the dedicated `superagent-router` and `superagent-worker` profiles; the worker profile excludes the tools that ask a person, enter Plan mode, or start subagents.

## Next steps

- [Slash Commands](../reference/slash-commands.md) — the full `/superagent` grammar and other commands
- [Built-in Tools](../reference/tools.md#superagent) — the tools the router and worker profiles receive
- [Config files](../configuration/config-files.md#superagent) — every `[superagent]` field
- [Environment variables](../configuration/env-vars.md) — the experimental flag and `KIMI_SUPERAGENT_*` overrides
