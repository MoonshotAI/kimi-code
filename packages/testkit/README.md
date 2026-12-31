# @moonshot-ai/testkit

Shared test infrastructure for this repository: a protocol-level fake model, fake Kimi managed services, a driver for the Kimi Agent Protocol (KAP), and the fixtures around them. The package depends on no `@moonshot-ai/*` package, so the tests of any package can use it. Code that needs a product package, such as the server, is passed in by the caller.

| Import | What it provides |
|---|---|
| `@moonshot-ai/testkit/model` | the fake model, the step DSL, tool-call builders, and the provider config that points the product at the fake model |
| `@moonshot-ai/testkit/services` | fake Kimi managed services: session titles, feedback with signed uploads, client configs and the plugin marketplace with its archives, scripted and recorded like the fake model; a fake HTTP CONNECT proxy and a fake models.dev-format model catalog |
| `@moonshot-ai/testkit/kap` | `startKap`: an in-process KAP server backed by the fake model; `KapProcess`: the CLI's `web --json` server in a child process; `KapClient`: the session operations both of them share, with REST and WebSocket clients and a turn reducer |
| `@moonshot-ai/testkit/fixtures` | a loopback browser site with server-side save/upload records, temporary homes, a `config.toml` writer, git repositories with a linked worktree, environment isolation, the network guard, child processes that stay offline, the CLI command and environment, repository paths, directory snapshots, waits, timeouts, media samples, normalizers, zip archives, and fake MCP servers over stdio, streamable HTTP and SSE, and an Electron preload that stands in for the system browser |
| `@moonshot-ai/testkit/contract` | a field-per-line summary of OpenAPI and AsyncAPI documents, a check that lists contract changes as breaking, non-breaking or unclassified, and a digest that ignores wording, for pinning an API level |
| `@moonshot-ai/testkit/vitest` | fixture definitions for `test.extend` and the network guard hooks |
| `@moonshot-ai/testkit/vitest/preset` | `useIsolatedTestProcess` and `useNetworkGuard` alone, for setup files: every test file runs its setup, so this entry leaves out the KAP harness and the fake model |
| `@moonshot-ai/testkit/vitest/global-setup` | `warmModuleGraph(project, entries)`, for a project's `globalSetup`: Vite transforms every module the entries reach, statically or dynamically, before any test file starts, so the first test that imports a large module graph does not spend its timeout waiting for transforms that every file shares. It runs no module code. It fails when an entry itself cannot be transformed, with Vite's own error as the cause, and skips the modules it reaches that cannot |
| `@moonshot-ai/testkit/vitest/failures` | `checkReportedFailures()` checks errors a listener, UI or logger received even if its caller caught them |
| `@moonshot-ai/testkit/vitest/timers` | `nextTimeout(ms)`, which resolves once the code under test schedules a `setTimeout` of exactly that delay, so a test on fake timers advances the clock only after the timer it means to fire exists; `holdTimeout(ms)`, which keeps that one timer from running until the test fires it and leaves every other timer real, for tests that also use real `fetch` |

## Writing a test

This is a private workspace package. When adopting it in another package, add `"@moonshot-ai/testkit": "workspace:^"` to that package's `devDependencies` and run `pnpm install` at the repository root. Choose a guide by what the test needs to observe.

| What you want to test | Guide |
|---|---|
| What a provider client sends and how it parses the reply | [假模型与 SDK 测试](docs/model.md) |
| How the product uses the session title or feedback service, or installs from the plugin marketplace | [The fake Kimi services](#the-fake-kimi-services) |
| How the product signs in to a Kimi account, refreshes its token and chats with the account's model | [The fake Kimi services](#the-fake-kimi-services) |
| What the product sends through `HTTP_PROXY` or `HTTPS_PROXY` | [The fake HTTP proxy](#the-fake-http-proxy) |
| How the product reads models.dev or a custom model registry | [The fake model catalog](#the-fake-model-catalog) |
| What a KAP client sees during tool use, approval, cancellation or restart | [编写 KAP 场景测试](docs/kap-scenarios.md) |
| Code that reads configuration, uses a workspace or produces snapshots | [夹具、隔离与快照](docs/fixtures.md) |
| A Playwright test that drives Kimi Code Desktop against a scripted provider | [在桌面端接入假模型](docs/model.md#在桌面端接入假模型) |

To try the tool-call example or run both suites, use these commands from the repository root.

```sh
pnpm exec vitest run --reporter=agent tests/scenarios/conversation.test.ts -t 'runs a tool call'
pnpm exec vitest run --reporter=agent packages/testkit tests/scenarios
```

### Errors reported during a test

Call `checkReportedFailures()` inside a test or its `beforeEach`. Pass the returned `report(operation, error)` to the error channel you own and keep its usual behavior. Register the listener's cleanup with `onTestFinished` after creating the check. Vitest runs these callbacks in reverse order, so teardown stays observable. Await the actual operation before the test returns.

If a test deliberately triggers a failure, declare it with `expectFailure(operation, error)`. The check compares the reports in order, including the number of occurrences and the identity of each error object. For a text-only channel use the exact reported string. The helper does not replace console methods or classify unrelated output.

## Released session corpora

The [corpus directory](corpus/) contains sessions written by published `@moonshot-ai/kimi-code` versions. Import the helpers from `@moonshot-ai/testkit/fixtures`: `releasedCorpora()` lists them, `releasedCorpus(version)` selects one or reports the available versions, and `latestRichCorpus()` selects the highest numeric version with the rich recipe. `installCorpus(corpus, home)` copies its product data into a test home and replaces captured paths, including the workspace folder name under `sessions/` and the project name in `projects.json`; expected snapshots stay in the corpus.

Run `pnpm qa:capture-released <version>` from the repository root to add a corpus. Pass `--interactive` for a single-turn session with a title and last prompt, `--tools` for a Web-server session with `TodoList` and `ReadMediaFile`, `--undo-and-steer` for a Web-server session with an undone exchange and a message steered into a running answer, `--everyday` for a KAP-driven session with an ordinary day in it (tool calls, an undone exchange, a typed skill, a steered message and a stopped answer), or `--interactive-tools` (recent npm versions with KAP server support) for a KAP-driven session with ~20 real tool calls across Bash (foreground/background `disable_timeout`/`timeout`), task stop/wait/output/list, file write/read/edit, search, TodoList, Skill, CronCreate/CronDelete, plan mode and ExitPlanMode, ReadMediaFile (`full_resolution`), FetchURL (loopback), Agent subagents, AskUserQuestion, ExitPlanMode approvals and GetGoal, with interactions answered through `/interactions` and a title and last prompt. Published corpora are never rewritten.

## A scenario test

```ts
import { createServerLogger, startServer, type RunningServer } from '@moonshot-ai/kap-server';
import { bash, say } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { test as base, expect } from 'vitest';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({ startServer, createServerLogger, config: { defaultPermissionMode: 'yolo' } }));

test('runs a tool and answers', async ({ kap, model }) => {
  model.script(bash('echo hi'), say('done'));
  const session = await kap.createSession();

  await kap.prompt(session.id, 'run it');
  await kap.waitIdle(session.id);

  expect(model.request(1).view.messages.at(-1)).toMatchObject({ role: 'tool', text: 'hi\n' });
});
```

Define `test` in the test file itself with `base.extend(...)`. The repository's `vitest/no-standalone-expect` lint rule recognizes only `extend` chains of vitest's own `test` in the same file, so a `test` imported from a helper module fails lint.

The `model` fixture calls `model.verify()` after the test and prints a request summary on failure. The `kap` fixture runs verification before shutdown so an unreleased hold stays visible. It then stops the server and removes the temporary home. A fixture that owns another driver of the model, such as the engine harness's `testkitAgentFixtures()`, calls `verifyModelOnce(model)` before tearing that driver down; the `model` fixture then skips its own verification.

For models created by hand through `@moonshot-ai/testkit/model`, call `verify()` after your assertions and close the model in `finally`. The Vitest preset checks outstanding work when a passing test finishes. It checks a shared model in the test that scripts it and checks scripts from `beforeAll` at suite teardown. Adding work after `verifyModelOnce()` requires another check. When the model closes first, the preset saves verification errors before shutdown releases held requests. A failed test keeps its original error. Outside Vitest the caller owns verification and cleanup.

Make assertions that need `kap` or `model` while the fixture is active. Teardown removes each instance from the Vitest task context so completed tests can release their servers and request histories. Failure hooks still print the saved diagnostics.

With `verifyInvariants: true`, the `kap` fixture also calls `verifyKapInvariants(kap)` after a test that passed, then verifies the model again so a request sent while the sessions settle is checked too. It looks at every session the test created with `kap.createSession()` or `kap.fork()` or saw on a WebSocket, and fails the test when:

- the session is not idle, without a pending interaction and with an empty prompt queue, by the deadline (`TIMEOUTS.wait` for the whole check, `timeoutMs` to change it); background work counts;
- once it is idle, a turn or item of its main agent, of an agent a client subscribed to, or of a subagent a tool call refers to in `agent_refs` is still `running`;
- a client's frames for an agent it subscribed to, including one whose stream ended when that agent finished, fold into other turns than REST returns; after a paged snapshot (`has_more`), the turns before that page are left out unless they started after it, as after an undo;
- a client's latest `session` frame disagrees with REST on `activity`, `pending_interaction`, `last_turn_outcome` or `archived`; a frame without `pending_interaction`, like an `archived` frame, counts as `none`;
- a client got a `session` frame saying nothing is pending while an `interaction` frame it was sent was still pending; that ends once the client stops receiving the session, because it unsubscribed or the last subagent it subscribed to ended, and on an `archived` or `deleted` frame.

Sessions and agents REST no longer knows (HTTP 404 or a `404xx` code), such as a deleted session or a closed side agent, are skipped. `tests/scenarios` turns this on for every scenario.

The fixture then calls `verifyKapSchemas(kap)`. It reads the contract the server under test publishes at `/openapi.json` and `/asyncapi.json` and checks with Ajv every JSON response of an `/api/` route the test or the invariant check requested through `kap.rest`, and every WebSocket frame a client of `kap` received. A response fails when its route, method or HTTP status is not declared or its body does not match the declared schema; a frame fails when its `type` is not a server message or it does not match that message's payload. Frames that are not JSON objects fail too. Each kind of problem is listed once, with how often it happened and the first offending value. The published schemas come from the server's zod schemas, so a check zod expresses as a refinement, such as the ISO date format, is not checked.

Last, the fixture verifies the model and calls `verifyKapRestart(kap, model)`, which checks that every session still answers after a server restart. It takes the sessions the invariant check looked at that REST still knows, that are not archived and that have a turn. It sends each of them one message, restarts the server and sends each of them one more message; the fake model answers these messages with a plain reply, whatever the test scripted. The request before the restart only sets the baseline, so a session the test left right after a rewrite, such as an undo, needs no declaration. The main request after the restart must stay under the same cache key, model and protocol and extend it, so a product that rebuilds a resumed session's request differently, or sends it under a new cache key, fails every scenario that touched such a session, not only the tests that restart. Afterwards the invariant check runs again and the model is verified. The check fails when a message does not end in a completed turn with a main request, and when several sessions send their main requests to the same model over the same protocol under the same cache key or without one, because the ledger could not tell their conversations apart; give each session its own model.

The restart check reuses the two history reads to compare failed turns’ end reasons, error codes and HTTP statuses, and the duration of each completed turn’s visible reasoning. It matches turns by kind, number and available prompt IDs, using the turn ID and start time for unnumbered turns. It matches reasoning by item ID, step and start time. A mid-reply instruction can interrupt a step even when the turn completes. A missing thought is allowed only if that step matches uniquely by index and start time and is interrupted on replay. Retained thoughts are still checked. Both views use the same timestamps, so measured durations must agree exactly, including zero. Two absent durations give no measurement. A missing counterpart, ambiguous match or invalid duration is reported separately from a cache failure.

A test whose sessions cannot take another message, for example because it removed the provider from the configuration, calls `kap.skipRestartCheck(reason)`. A test whose product rewrites the request on purpose when a session resumes calls `kap.expectRestartBreak(reason, { at, keepsBefore })`. It takes the options of `model.expectCacheBreak()`, and the check declares the break on the model right after the restart, so it explains only a break in a request sent after the restart. Both need a reason. The check fails when breaks are declared but no session is resumed, and the model check fails when no request after the restart makes a declared break.

Call `verifyKapInvariants(kap)`, `verifyKapSchemas(kap)`, `model.verify()` and `verifyKapRestart(kap, model)` yourself when you start KAP with `startKap()`. A test that calls the `kap` fixture function directly passes its test context with the model: `fixtures.kap({ ...context, model }, run)`.

The network guard allows local TCP connections. It checks both numeric ports and port strings accepted by Node, and passes Unix socket paths and Windows named pipes through to Node. For IPv4, use a valid address in the loopback range (`127.0.0.0/8`). When guards overlap, their `allowHosts` lists combine. Uninstalling one guard removes its list.

The [KAP v1 cases](../../tests/scenarios/v1-compatibility.test.ts) use `KapClient.uploadFile(name, bytes, mediaType, expiresInSec?)` and `deleteFile(id)` for multipart uploads. A case can attach a new `KapTrace` to `client.trace` before its first request. Share that trace only between clients in the same case. Call `client.closeSockets()` to drain connections, including pending opens. `writeKapReport(directory, traces)` writes JSON and an HTML timeline in a fresh subdirectory for each run. The [runner](../klient/README.md#kap-v1-regression-cases) shows how to check a dedicated local server.

Failed KAP tests also print summaries of the most recent 32 WebSocket frames and 32 server log entries. Pass the server package’s `createServerLogger` to collect info-level logs in memory for that test. The scenario suite does this by default. Frames show their type, IDs and error code. Logs show their level, message and request ID. The fixture respects an explicit `serverOptions.logger` or `serverOptions.logLevel` and reports when the diagnostic log stream is unavailable.

## The fake model

`createFakeModel(options)` returns a model that answers like a provider:

- `model.fetch` serves requests in process. `await model.listen()` also serves them on `127.0.0.1` with a random port; then `model.baseUrl` is `http://127.0.0.1:<port>/v1` and `model.origin` has no path.
- The request path picks the protocol: OpenAI chat completions (`kimi` and `openai` providers), OpenAI Responses (`…/responses`, the `openai_responses` provider and Kimi's Responses protocol), Anthropic messages, or Google GenAI. `GET …/models` lists `options.models`, or the models Kimi users get.
- `fakeModelConfig(model, { type })` produces the provider and model entries for `config.toml`. `startKap` adds them for you. New tests should use the default, the Kimi model `k3.1-pro` with everything the product knows about it: a window of 1,048,576 tokens, thinking, images, video and tools it loads on demand. `kimiModelOptions(id)` gives another model of `KIMI_MODELS`, such as `k3.2-flash`. Set a smaller window only when a test cannot reach the real one, and say why. Only the `kimi` type sends the request metadata that routes subagent and compaction requests (see Lanes). The other provider types get `testkit-model` with 262,144 tokens.
- `alias` names the configured model, `providerAlias` names its provider (defaults to `alias`), and `modelName` is sent to the provider. For example, the desktop fixture registers `e2e/stub` under provider `e2e` and sends `stub` on the wire.

### Answers of a Kimi model

A request for a model of `KIMI_MODELS` is answered the way the real service answers it:

- Every reply that says or does something starts with thinking. When the step scripts none, the fake model adds a short one. It is not a unit, so holds and pacing count as before. Script `think(text, step)` when the test is about the thinking.
- Text, thinking and tool arguments arrive in pieces of the size the model sends: a few letters from `k3.1-pro`, a sentence from `k3.2-flash`. `k3.1-pro` packs pieces of parallel calls into one chunk.
- The usage counts the thinking and the tokens of the prompt that the last request already had, unless the step scripts its own usage.
- Errors have the types and texts of the service. The 429 and 5xx ones come from its public documentation, the others were recorded.

`test/kimi-answers.test.ts` compares these answers with recordings of the service in `test/recordings`, so the fake model cannot drift from them. When the service changes, record again and let that test show the difference. A model with another name, such as `testkit-model`, answers with exactly what the step says.

### Scripts and steps

`model.script(...steps)` queues replies for the main lane. Each request takes the next step. A step can also be an async function `(request, { lane, call, signal }) => step`. Its `AbortSignal` fires when the client cancels the request or the model closes while a reply is pending. Pass it to work the script should cancel. The model records the request as aborted and discards a reply that arrives after cancellation. With `model.fetch`, the signal carries the caller's cancellation reason. Over HTTP it signals the disconnect.

| Step | Reply |
|---|---|
| `say(text \| chunks)` | text, one chunk per array entry |
| `saySigned(text, signature)` | text followed by an empty text part that carries the signature, as Gemini 3 ends an answer without tool calls. Only Google supports it |
| `{ ...say('ok'), headers: { 'x-request-id': 'example-request' } }` | response headers on a streamed or JSON reply |
| `think(text, then?)`, `thinkSigned(text, signature, then?)` | reasoning before the next step. For OpenAI chat completions, signed reasoning includes the signature in `reasoning_details` in both streaming and non-streaming replies |
| `call(name, args, { text, id, rawArguments, argumentChunks, invalid, extras, extensions })` | one tool call. OpenAI and streaming Anthropic can preserve raw argument text. Google and non-streaming Anthropic require a JSON object. `extras` rides on the OpenAI tool call as `extras`; its `thought_signature_b64` becomes a Google `thoughtSignature`. `extensions` adds fields next to `id`, `type` and `function` on the OpenAI chat tool call, the way some OpenAI-compatible gateways return vendor fields such as `extra_content` |
| `reply(...)`, `batch(...)` | several parts in one reply; `batch` reads as parallel calls |
| `interleave(step)` | interleaves argument pieces of parallel calls in an OpenAI stream |
| `finishWith(reason, step)`, `withUsage(usage, step)` | finish reason and token usage, including cache reads and writes |
| `withResponseId(id, step)` | the reply's ID: OpenAI and OpenAI Responses `id`, Anthropic message `id`, Google `responseId`. Unscripted replies get `testkit-<requestIndex>` |
| `paced(ms, step)`, `after(ms, step)` | delay between chunks, or before the reply |
| `held(name, step, beforeUnit?)` | pauses before a chunk until the test releases it |
| `httpError(status, options)` | an HTTP error with body, headers, `retry-after`, request and trace ids |
| `chatChunks(deltas, { finish, error })` | an OpenAI chat stream with these deltas as given, for the shapes only some gateways send; `error` goes into the last chunk |
| `cutShort(step)` | ends the response normally after the step's chunks, without the finish reason, usage or closing event |
| `streamError(step, options)`, `disconnect(step, { afterUsage })` | fails or drops the stream after the step's chunks; `afterUsage` sends the usage chunk before the drop |
| `networkError()`, `rawResponse({ status, headers, chunks })` | a connection reset, or a custom response body built from UTF-8 string chunks |

Tool calls get deterministic ids, `call_<requestIndex>_<callIndex>`; `model.callId(r, c)` returns them.

The model also answers the Kimi files API: `POST …/files` stores the upload and returns a ready file object with ID `file-<uploadIndex>`, and `GET …/files/<id>` returns it again. `model.uploads()` lists each upload's filename, purpose, content types and raw body. Use `await upload.fileBytes()` to read the binary file part without converting it to text. Match the upload ID to the URL in the model request first. After `model.holdUploads()`, uploads stay open until the client gives up, and are then recorded as `aborted`.

`await model.goOffline()` drops every connection and refuses new ones, as an outage or a wrong address does. `await model.goOnline()` answers again at the same address. Requests sent in between never arrive, so they are not in `model.requests()`. Both need a listening model, not `model.fetch`.

For OpenAI Responses history, each reasoning item contributes its summary to the assistant's `reasoning` in `request.view.messages`. If the summary has no text, the view joins the item's `reasoning_text` content parts in order. To check which field was sent, inspect `request.body`.

When inspecting Google request history, use the IDs in `request.view.messages` to match results to calls. The view preserves explicit wire IDs. Each call with an omitted ID gets its own ID, and results with omitted IDs match pending calls of the same name in order.

A Google user content opens with its function responses when it starts with tool results; following user messages, such as a compaction instruction or reminder after a tool call, stay in a separate user content. User parts anywhere else in a content, such as between two results, keep their wire position and are still checked. Media right after a function response, which the engine sends for a tool result with images on models before Gemini 3, belongs to that result's tool message.

The tool builders write calls in the wire shape of the engine's tools: `bash`, `read`, `write`, `edit`, `glob`, `grep`, `agent`, `waitFor`, `taskOutput`, `taskStop`, `todoList`, `askUserQuestion`, `exitPlanMode`, `createGoal`, `updateGoal` and `skill`. Their argument types mirror the engine's schemas, and `tests/scenarios/tool-builders.test.ts` checks every argument against the schemas a real engine offers. `writePlan(content)` is a step function for plan mode: it writes `content` with `Write` to the plan file that the latest `Plan file: <path>` line of the request's user messages names, and throws when no such line is there.

### Lanes

Requests are sorted into lanes, and each lane has its own script:

- With the `kimi` provider type, the `X-Msh-Client-Metadata` header gives the role: `main`, `subagent` or `compaction`. `model.lane('subagent').script(...)` scripts a subagent.
- Other provider types send no metadata: requests with tools go to `main`, requests without tools go to `side`. `createFakeModel({ roleOf })` lets a test name the role of such a request from its content, such as a compaction request by its instruction; it returns a built-in lane, or `undefined` to keep the default. The role it names also counts for the prompt cache check. Metadata, where a request has it, wins.
- `model.route(name, match)` and `model.scriptFor(firstUserTextIncludes, ...)` take requests before the built-in lanes. `model.route(name, match, role)` also sets the role these requests have in the prompt cache check.
- `predictionLane(model)` takes the next-prompt predictions the product sends after a finished turn; script it with `suggest(message)`. Without it they count as main requests. The prompt cache check skips them, so the next main request is compared with the last main one.

### Strict by default

An unscripted request on `main`, `subagent` or `compaction` gets HTTP 400, which the engine does not retry, and the test fails. `lane.unscripted('hang')` holds such requests instead, and `lane.unscripted({ reply })` answers them. Unscripted `side` requests get `options.sideReply`, `OK` by default.

`model.verify()` fails the test when any of these happened:

- a lane with the `fail` policy received a request with no scripted step;
- a step was never used, or a request is still paused at a named hold;
- a message was empty, two adjacent user messages had the same nonempty text, or a tool result was missing, unknown or out of order;
- two tool calls used the same ID while the first call was still awaiting a result;
- a request used the wrong API key or an unknown endpoint;
- a scripted call names a tool the request did not offer, or its arguments break the offered schema: a missing required argument, an unknown argument, or a top-level type or enum mismatch. Pass `{ invalid: true }` to send such a call on purpose. Calls with unparseable `rawArguments` are not checked;
- a main or compaction request does not extend the prompt cache prefix of the previous main request, and the test did not declare the break (see Prompt cache);
- the real provider would reject the request (see Provider acceptance).

`checkMessages: false` disables message sequence checks. `checkCalls: false` disables checks on scripted tool calls. `checkPromptCache: false` disables the prompt cache check. `checkRequests: false` disables the provider acceptance checks. These options apply to the whole model.

When the testkit itself cannot answer (a step function or a route matcher throws, or a step asks for a status or header the transport cannot send), the request gets HTTP 400, which the engine does not retry, and `verify()` reports why.

### Provider acceptance

Each protocol checks the request body against what its real provider rejects. A request that breaks a rule is refused the way the provider refuses it: HTTP 400 in the protocol's error shape (404 for a Kimi file that is not there), with the provider's own message where one is known. The refusal does not use a scripted step and repeats on every request that still carries the bad content, so a product that keeps the content in its history stays stuck, as it would with the real service. `verify()` also fails. Requests to `/chat/completions` follow Kimi's rules when they carry the `X-Msh-Client-Metadata` header (the `kimi` provider type sends it) or Kimi's dynamic tool messages, and the OpenAI rules otherwise.

| Protocol | `verify()` fails when |
|---|---|
| Kimi | a tool name does not match `^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$`; the parameters of a function are a list or a plain value (`null` is fine); the parameters of a function in the list of tools do not declare `type: "object"` at the root (no parameters and `{}` are fine), are longer than 120,000 bytes, or hold an `enum` without a `type`, a `$ref` to nothing in the same schema, or a property whose schema is not an object; a system message that loads tools has content; `unload_tools` names a tool that is not declared; a tool is declared while an earlier declaration of the same name is still active; a user or system message, or an assistant message without tool calls or reasoning, has no content (blank content is fine); a text part is empty; a tool call has no tool name; an `image_url` is not `data:` or `ms:`, or its data is not base64 (line breaks are fine, missing padding is not) or none of the image formats Kimi reads (it goes by the bytes and ignores the type in the URL); the videos of all messages last more than 500 seconds together |
| OpenAI chat | a function tool name does not match `^[a-zA-Z0-9_-]{1,64}$`; function tool parameters, when present, do not have an object root; an assistant message has no content (`null` counts as none), no tool calls and no `function_call`; an `image_url` is not `http(s):` or `data:`, or has no data |
| OpenAI Responses | a `function_call_output` has a `call_id` that is not 1 to 64 characters |
| Anthropic | a message other than a final assistant message has no content; two tools have the same name; a custom tool name does not match `^[a-zA-Z0-9_-]{1,128}$`; an `input_schema` root is not an object or has `oneOf`, `allOf` or `anyOf` next to its type; a `tool_use` input is not an object; a thinking block is in a user message, sets `cache_control`, or has no signature on a model whose name contains `claude`; the data of a `redacted_thinking` block comes back as a signature; a `tool_use` id or `tool_use_id` does not match `^[a-zA-Z0-9_-]+$`; a text block in a message's content has no non-whitespace text, or one in a tool result is empty; more than four blocks set a non-null `cache_control`; an image URL is not `https:`, or an image has no data; the last message is an assistant message or `thinking.type` is one the Claude model does not take; for a model whose name contains `claude`, a base64 image is not JPEG, PNG, GIF or WebP, or its bytes are another of these than `media_type` says, also inside a tool result; `max_tokens` is above what a Claude model from 4.5 on can write |
| Google | a function name does not match `^[a-zA-Z0-9_:.-]{1,128}$`; a `fileUri` is not `http(s):` or `gs:`; a content has no parts; a model content with a function call follows another model content; function responses do not follow the content that makes the calls, or name another function; `thinkingLevel` comes with `thinkingBudget` or on Gemini 2.5; Gemini 3.5 Flash-Lite, 3.6 and later get a request that ends with a model content; on `gemini-4-neon` (observed on Vertex AI), the final user content has text parts after its function responses; a declaration sets both `parameters` and `parametersJsonSchema` (`null` counts as unset); on Gemini 3 and later, a PNG, JPEG or WebP image sits beside a function response instead of in its `parts` (known from a user report, not from Google's documentation), or an image of another type is in those `parts` |

A missing tool result and a result for an unknown call are refused in the same way, unless `checkMessages` is `false`; Google refuses them only when the numbers of calls and results differ. The other message checks only fail `verify()`.

Some rules break what the documentation asks for without a refusal. They fail `verify()`, and the request is answered as usual. For Kimi these are the other limits of its Moonshot flavored JSON Schema (a `type` array, `enum` values of several types or of another type than `type`, a `required` name missing from `properties`), the same limits on a schema that a message loads (but not its size), `reasoning_content` that does not come back with its tool call, empty content next to the tools a message loads, and blank text or an empty tool result, which the product cleans up for every service.

**The Kimi rules were asked of the real service.** `test/recordings/kimi-requests.ts` holds about 150 requests that are right or wrong in one place each, `kimi-verdicts-2026-12-31.json` holds the answers of `k3.2-flash` and `k3.1-pro`, and `kimi-refusals.test.ts` compares the fake with them: same status, same type, same words. To add or change a Kimi rule, add the request there, in every place of the request where the rule may hold, and record the answer. The text of an error in an issue is not enough: it does not say where the bad part was, or under which condition the service refuses it. Not recorded, and so only as good as their documentation: the content and the seconds of a video, the errors 403, 429 and 5xx, and everything about the other providers.

For the other providers, add a rule only with a source: the provider's documentation or the text of a real refusal.

The checks also follow what the fake model returned. A later request to the same model must send back:

- the text of an Anthropic thinking block whose signature the model returned, unchanged;
- the `thinking` and `redacted_thinking` blocks of an Anthropic assistant message complete, in their order and before the tool calls they led to. Older messages may leave them out. The messages of a turn that is still running tools may not;
- for Claude models that check the prefix of a thinking block (Fable 5.2, Mythos 5.1 and 5.2, Opus 5.6, Sonnet 5.6), the same system prompt, tools and earlier messages as when the block was produced;
- the `extensions` of an OpenAI chat tool call;
- the `reasoning_content` of a Kimi tool call unchanged, unless the request turns thinking off (Kimi asks for it, but answers without it);
- on Gemini 3 and later, the `thoughtSignature` that came with a Google function call (`call(..., { extras: { thought_signature_b64 } })`), or one of the two placeholders Google documents. When the same model and call ID move from OpenAI chat to native Gemini, the fake also checks the signature sent in `extensions.extra_content.google.thought_signature` or `extensions.provider_specific_fields.thought_signature`. Like Gemini, the check covers only the first function call of each model step in the current turn, which starts at the last user content that is not only function responses. A call the fake model did not return needs a signature there too;
- parallel Google function calls together in one content.

If the same model returned a call ID or signature twice with different values, the fake skips the exact comparison. For a reused Gemini call ID, it still requires a signature when every reply with that ID was signed. If any reply omitted the signature, replaying the unsigned call is allowed.

`checkFileReferences: true` also refuses a Kimi `ms://` file that this fake model never stored, a Kimi `video_url` that is not `data:` or `ms:` or has no data, and an `ms://` image on an OpenAI chat request. It is off by default, because engine tests seed histories with files nobody uploaded and with videos on the web; the E2E scenarios turn it on.

`spacedArguments: true` writes the arguments of OpenAI and Kimi tool calls with spaces, `{ "path": "a.txt" }`, as models do. A product that parses and re-serializes them then breaks its own prompt cache prefix, which the prompt cache check reports. `rawArguments` are sent as given. The E2E scenarios turn it on.

`serviceStreams: true` streams the replies of models that are not from Kimi in the chunks the services send, instead of one chunk for each unit. The E2E scenarios turn it on. Units, holds and pacing stay the same. Text, thinking and tool arguments arrive in up to three pieces.

- OpenAI chat: a comment line and a chunk with only the role come first, ordinary chunks carry `usage: null`, and the usage comes after the finish reason in a chunk without choices.
- Anthropic: a `ping` follows the first block start, and tool arguments start with an empty piece.
- Google: every chunk has usage metadata, the last one has an empty text part, and thinking tokens are counted apart from the answer.

OpenAI Responses streams do not change.

`model.refuseWhile(reason, matches, { message, status })` refuses, 400 by default, every request that `matches` accepts, without using a scripted step or failing `verify()`. Use it for what only the service can know, such as an image it cannot decode, with a refusal that was really recorded for the same request, and check that the product gets past it. `verify()` fails when it never refused a request.

`acceptanceProblems(protocol, body, { dialect, model, checkFileReferences })` runs the same stateless checks on a request body without a fake model, for example on what a protocol encoder produces. `dialect` is `'kimi'` or `'openai'` (the default) for `openai` bodies, and `model` enables model-scoped checks.

### Prompt cache

The model keeps a ledger that imitates a provider's prefix cache. `model.promptCache()` returns one entry per request with:

- `lane`, and `role`: the built-in lane that the request's metadata or tools point to, even when a custom route took the request. The one difference is a subagent's compaction: it is scripted on the `compaction` lane, but its role is `subagent`, because it compacts the subagent's own history and is not checked against the main agent;
- `cacheKey`: `prompt_cache_key` for OpenAI chat completions and Responses, `metadata.user_id` for Anthropic, none for Google; and `model`, the model name the request was sent to. Requests without a key carry nothing that tells conversations apart, so all of them to one model count as one conversation: a test that runs several Google sessions gives each its own model;
- `rejected`: whether the request ended with an HTTP or network error, including a hold that failed before the response headers or reset the connection. The provider caches nothing for such a request, so it is never checked or a baseline. Baselines and breaks are worked out when you read them, so a request that arrived while an earlier one was still waiting for its step is compared as if that earlier request had never been sent once it is rejected;
- `totalTokens` and `reusedTokens`, estimated at four characters per token, and `reusedFrom`, the earlier request under the same key and model that shares the longest prefix. These are fixed when the request arrives, because the reused tokens go into its usage;
- for main and compaction requests, `baseline`, the latest main request under the same key and model, and `break`, the first difference from it. A request to another model starts its own baseline, because every model has its own cache. A subagent request that continues a run after tool results (`step_reason: tool_results`) takes as `baseline` that subagent's previous request. The candidates are the earlier subagent requests under the same key and model with the same agent role and parent request that nothing has continued yet, because a run is a chain and each step is continued once. Among them it takes the latest one it extends in full, and otherwise the one whose history shares the most leading segments with it, the latest one on a tie. A request that starts a turn continues the latest candidate it extends strictly, as a `/btw` follow-up does with the previous answer. A step therefore cannot fall back to an older step of its own run and hide a rewrite of the one before it, while two subagents that a parent starts with the same task each continue one of the identical opening requests. The request metadata carries no subagent id, the main agent and its subagents share one key, and forks such as `/btw` open with the main agent's history, so a run's next step is matched by its history rather than by its opening message;
- for a subagent request that starts a turn, such as a fork like `/btw` or a resumed subagent's next turn, `baseline` is the request that produced the last reply in its history. That reply is the last run of model output in the history: assistant messages, Google `model` contents, and Responses reasoning items and items whose type ends in `_call`. The request that produced it is the latest main or subagent request under the same key and model, compactions aside, whose history is exactly the history before that reply, so a fork is compared with the main request that produced the answer it opens with, and a resumed subagent with its own step that answered last. When that request went to another model under the same key, the turn has no `baseline`, because the model it goes to now never cached that prefix. When no request sent that history, as after the product rebuilt it, `baseline` is the main or subagent request under the same key and model whose history shares the most leading segments with it, and when none shares even the first one, the latest such request with the same model settings, system and tools, so a rebuild that changed the first message, such as a subagent's task, still fails. A subagent's first request, whose history holds no reply, and a subagent's compaction have no `baseline`.

Each request is split into segments in the order the provider caches them. The first segment holds the model, the thinking settings and the structured output schema (`response_format`, the Responses `text` settings, Anthropic `output_config`, Google `responseMimeType` and its response schema), which providers put ahead of the prompt. Then come system, tools and messages for OpenAI and Google, and tools, system and messages for Anthropic. An Anthropic message or a Google content is one segment for its role and one per content block or part, because those providers merge consecutive user messages by appending blocks: an appended block extends the prefix, while a changed block or one put in front still breaks it. Segments are compared as the JSON text that was sent, so a schema whose keys changed order counts as changed. Anthropic `cache_control` markers are ignored, and string content equals a single text block. Reuse stops at the first segment that differs, so the estimate is conservative: everything after a difference counts as uncached.

`verify()` fails when a request does not extend its `baseline`, unless the test declared the break. A compaction request extends its `baseline` with the latest assistant reply, any settled tool results, and the summary instruction; a retry that shrinks the summarized history after an overflow drops leading messages and must declare a history break. One break is allowed without a declaration: after a compaction the history may start anew, but the model settings, system and tools must stay the same. This applies to a main or compaction request when a compaction request under the same key came after its `baseline`, whichever model that compaction went to, because the compaction starts the history anew for every model the conversation uses, and to a subagent's new turn compared by shared history when that conversation was compacted after that `baseline`: a compaction request under the same key and model whose history starts with all of the baseline's history, such as the subagent's own compaction or the main agent's compaction of the conversation a side question forks from. A compaction by another agent under the same key does not count. Only the `kimi` provider type sends the metadata that marks compaction and subagent requests. With other types, every request with tools counts as a main request unless the test names the compaction requests with `roleOf`, so declare the break after a compaction or pass `roleOf`, and prefer the `kimi` type for tests whose agents start subagents. `model.promptCacheProblems()` returns what the check would report now, for harnesses that report problems without `verify()`. `model.promptDifference(first, second)` compares the prompts of any two requests the check recorded, such as a turn and the same turn done again after undo, and names the first difference, or returns `undefined` when the second sends the same prompt or extends it. With `{ keepsBefore }` it names only a difference before the last history message of the first request that contains the text, so a test can accept what follows a message and still check everything before it. `checkPromptCache: false` turns the check off for the whole model.

Declare every intended break with `model.expectCacheBreak(reason, { at, keepsBefore })` before the request that makes it, for example undo, clearing the context or media recovery rewriting the history. A declaration explains only a break in a request that arrives after it, so a declaration written after the break, or one that sits next to an earlier unintended break, does not hide that break. `at` is `header` (model settings, system or tools) or `history` (messages), and leaving it out accepts either. `keepsBefore` names text from a history message of the baseline, such as the prompt that undo withdraws: the last history message whose JSON contains the text is where the break may start at the earliest, so a product that also rewrites an earlier message fails. Breaks consume declarations in request order, and `verify()` also fails on a declaration that no later break used. A later request whose break has the same `baseline`, part and first difference as a break a declaration explained needs no second declaration, so when a compaction request and the next main request both compare with the request before a header change, one declaration covers both. With `checkPromptCache: false`, `expectCacheBreak` throws.

For a tool result, use `keepsBefore: { toolResultFor: callId }` with the exact call ID from the request view. This protects everything before that result, including preceding results in the same message. For example, a result for `call_10` and a later user message mentioning `call_1` cannot stand in for the result of `call_1`.

`requirePromptCacheKey: true` also fails on a main request without a cache key, except on Google, which has no key. Providers that cache per key cannot reuse the prefix of such a request. It is off by default; the E2E scenarios turn it on.

`reportCachedTokens: true` also reports the reused tokens as cache reads in the usage of steps that do not script their own usage (`cached_tokens`, `cache_read_input_tokens` or `cachedContentTokenCount`). The prompt token total stays the same. By default only Kimi models report them, as the service does.

The check leaves some cases to the test: side requests, a subagent's first request, a subagent's compaction and a subagent's new turn whose last reply came from another model are recorded but not checked, and a main request under a new cache key starts a new baseline without failing.

### Holds and requests

```ts
model.script(held('slow', say('late answer')));
await kap.prompt(session.id, 'go');
const request = await model.hold('slow').reached();
model.hold('slow').release();
```

A hold can also `fail(status)` before the headers or `cut()` the connection. `model.releaseHeld()` releases every hold a request is waiting at, and leaves holds that no request has reached yet. After parsing and routing, `model.requests(lane?)` and `model.request(index)` expose the raw body, parsed body, headers, metadata, state (`pending`, `streaming`, `held`, `finished`, `aborted`, `cut`, `failed`) and a normalized `view` of system text, tools and messages. Earlier failures such as invalid JSON or a wrong API key appear in `model.problems()`. Helpers include `firstUserText`, `userTextsSinceReply`, `remindersSinceReply` and `texts(role)`. `model.waitForRequest(index | predicate)` waits for a matching record. Each record's `receivedAt` is the test process's `performance.now()` when the fake model started handling the complete request: subtract a start taken in the same process to time how long a request took to reach the model.

For OpenAI chat completions, `request.texts('system')` returns the individual system and developer messages in request order, including empty entries. Use `request.view.system` for the combined prompt across providers.

### File failures and custom ids

Use `createFakeModel({ files: { upload, read } })` when exercising media recovery. The callbacks receive the parsed upload facts and the file id respectively. Return `{ status, body }` or `{ disconnect: true }`. A successful upload may set `body.id`. Only stored uploads can be retrieved. If a retry reuses an id, reads use the latest successfully stored file. The default endpoint still returns ready files. `model.uploads()` records rejected and aborted requests alongside successful uploads.

## The fake Kimi services

`createKimiServices({ accessToken, model })` answers the Kimi managed services, and with `model` (a fake model) also the model calls of a signed-in account. `services.fetch` serves them in process; `await services.listen()` (or `startKimiServices()`) also serves them on `127.0.0.1`. Point the product at `services.baseUrl`, which ends in `/coding/v1`, through its provider `base_url`, `KIMI_CODE_BASE_URL` or `KIMI_CODE_FEEDBACK_BASE_URL`. Endpoints are matched by the end of the path, so a test can tell two configured deployments apart by giving each its own path prefix under `services.origin`.

- Sign-in: point the product's OAuth host at `services.origin` (`KIMI_CODE_OAUTH_HOST`) and its base URL at `services.baseUrl`. `POST …/api/oauth/device_authorization` with a `client_id` hands out the device code `testkit-device-N` and the user code `TESTKIT-N` with `interval: 1`, and names a sign-in page at `…/device?user_code=TESTKIT-N` under the same path prefix. `POST …/api/oauth/token` with the device-code grant answers `authorization_pending` until a `GET` of that page, which stands for the user approving in the browser, and then hands out a token pair once. After `services.declineNextSignIn()` the next sign-in page stands for the user declining instead, and polling answers `access_denied`. `services.approveCancelledSignIn(userCode)` stands for the user approving, in a tab still open, a pending sign-in the product has already cancelled: the sign-in counts as approved without its token being expected, and if the product polls for it afterwards the services answer `access_denied` and report a problem. `services.signIns()` lists each sign-in with its user code, page and state (`pending`, `approved`, `denied`, `signed-in`). A real browser that opens the page also asks for `/favicon.ico`; the services answer it with 404 and do not count it as a problem.
- Tokens: the first pair is the `accessToken` option (or `testkit-access-token`) with the refresh token `testkit-refresh-token`; every later sign-in and every refresh with the `refresh_token` grant hands out a new pair with `-2`, `-3`, … appended, and only the latest pair counts: `services.accessToken` is the access token the services accept now. With the `accessToken` option that pair counts from the start, as if the user had signed in before the test, so the first sign-in or refresh in the test already hands out the `-2` pair and no pair is ever handed out twice. `services.expireAccessToken()` makes the current token fail with 401 until the product refreshes it. An older or expired token gets 401 quietly, the way a real service answers a client that has to refresh; a token or refresh token the services never handed out also fails `verify()`. Without the `accessToken` option nothing checks tokens until the first sign-in.
- Account: `GET …/models` lists one model, `services.modelName` (`k3.2-flash`) shown as `services.modelDisplayName` (`K3.2 Flash`), `GET …/me` a member account named `services.nickname` (`Testkit User`), `GET …/workspaces` one personal workspace and `GET …/usages` no quotas; these check the bearer token like every other endpoint. Model calls under the base URL (`…/chat/completions` and the other paths the fake model serves) that carry the current token go to the `model` option's `serve()`, so the fake model records, scripts and holds them as usual; without the `model` option a model call fails `verify()`.
- Session titles: `services.title('A title', serviceError(503, 'unavailable'))` queues replies for `POST …/tools` `chat_title` calls, in order. A signed-in product asks after a turn: the CLI after each finished turn until a title arrives, Desktop and Web once after the first turn of a session, `kimi acp` never. Script a reply for each request the product will make, or turn `auto_session_title` off in its config.
- Feedback: `POST …/feedback` returns ids from 1, `…/feedback/update` and `…/feedback/upload_url` answer 409 for an id the services did not hand out, and the upload URL points at `services.origin`. Storage rejects an `Authorization` header or a method other than the signed one (`services.uploadMethod('POST')` changes it). `services.feedback()` lists each submission with its updates, uploads, stored bytes and completion.
- Client and resource configs: `services.clientConfig('survey_popup', config)` and `services.resourceConfig(name, config)` answer `POST …/client_configs` and `POST …/resource_configs` for the `name` in the request body with `{ name, config }`, on every request until a later call replaces the reply. `serviceError(500)` in place of the config answers with that status. A name with no reply gets 404, the same answer `kimiServiceStubs()` gives the CLI. The `configs: { client, resource }` option gives configs that answer from the start, survive `reset()` and may go unasked; a scripted reply for the same name wins. `OFFICIAL_CONFIGS` holds what the official services handed out to a signed-out client on 2026-12-30, such as when the product asks before it switches the model or the thinking effort. Give a managed model `reasoning.effort` (`{ valid, default }`) to offer its efforts.
- Plugin marketplace: `services.pluginMarketplace(catalog)` answers `GET …/plugins/marketplace` with that catalog on every request; the latest call wins, and `serviceError(503)` in its place answers with that status. With nothing scripted the catalog answers 404, so a product that loads it in the background stays offline. `services.pluginArchive('demo-1.0.0.zip', zipArchive({ 'kimi.plugin.json': manifest }))` hosts a plugin archive and returns its `url`, `sha256` and `size` to put in a catalog entry. `{ requireToken: true }` answers 401 to a download without an `Authorization` header. `zipArchive` comes from `@moonshot-ai/testkit/fixtures`.
- `services.holdNext('title' | 'storage' | …)` holds the next request to that endpoint; `hold.reached()` resolves with the request and `hold.release()` lets it answer. A request whose client gives up while held is dropped. `hold.settled()` resolves with `'released'` or `'abandoned'` once the hold ends either way.
- `services.holdAll('models' | 'client-configs' | …)` holds every request to that endpoint from then on, until `hold.release()` lets them all answer; `reset()` and `close()` release it too. `hold.held()` lists each held request with its `outcome`: `undefined` while it is still held, `'abandoned'` once its client gave up, `'released'` once it answered. A test uses it to stand for a service that stops answering, for example while the product starts and quits, so a hold left in place does not fail `verify()`. A hold that would take the same request as a hold still waiting on that endpoint throws: `holdAll()` beside an active `holdAll()` or an unreached `holdNext()`, and `holdNext()` beside an active `holdAll()`.
- `services.requests(endpoint?)` lists every request with its path, headers, `authorization`, the `accessToken` it carried (the bearer token, or the `x-api-key` header of a request without `authorization`) and parsed JSON. Once tokens count, a wrong bearer token gets 401, as described under Tokens. Client and resource configs also answer a request with no token, which the product sends before sign-in and for some configs after it.
- `await services.reset()` releases held requests and waits until each one is answered as the earlier test scripted it. Then it forgets every scripted reply, hosted archive, hold, recorded request and feedback submission, so the next test starts from a blank service at the same address. It also forgets sign-ins and goes back to the token it started with. Feedback, upload and device codes and token pairs keep counting, so a late request from before the reset cannot reach a newer record. `useKimiServices()` calls `verify()` and then `reset()` after every test.

`services.verify()` fails on an unexpected request, a device authorization without a `client_id`, a token request for an unknown or already used device code or with another grant, a sign-in page opened for an unknown user code, an approved sign-in whose token the product never collected, a token or refresh token the services never handed out, a model call without the `model` option, a title request with no scripted reply, a scripted title nobody asked for, a config request without a name, a scripted config nobody asked for (including one replaced before anyone asked for it), a scripted marketplace catalog nobody asked for, a published archive nobody downloaded, a request for an archive the test did not publish, a hold never reached or never released, an upload completed before its bytes reached storage, with the wrong etag or for an unknown upload, and a storage request that carried a token or used the wrong method. `packages/account/test/kimi-services-contract.test.ts` drives the real device sign-in, account and managed clients against these services, `packages/product/test/kimi-services-contract.test.ts` drives the real `ClientConfigClient` through both transports, and `packages/agent-core-v2/test/features/plugin/app/fake-marketplace-contract.test.ts` reads the catalog with the real marketplace client and installs an archive with the real plugin manager.

### Account scenarios

Use `managedModels` for the managed catalog, `searchResults` for the optional search endpoint and `webPages` (a page's Markdown by its URL) for the optional `POST …/fetch` endpoint. Fetching a URL that is not in `webPages` gets 404 and fails `verify()`. The normal device flow still requires approval. Visit the sign-in's `verificationUrl` through `services.fetch` to approve a simulated login. Set `deviceCode: { userCode, interval }` to control the first code and the polling interval. Set `omitOptionalFields: true` on `deviceCode` to send only the complete verification URL, codes and interval. `refreshToken` pairs with an initial `accessToken`. `nextTokens: { access, refresh }` sets the first issued replacement pair. Add `scope: ''` to this pair to test an empty scope. Later grants rotate as usual.

`accountReply(endpoint, reply)` queues a one-off raw reply for `models`, `user-info`, `workspaces`, `usages`, `refresh` or `workspace-switch`. Use `{ status, body }` for JSON, `{ status, text }` for an empty or plain-text body and `{ disconnect: true }` for network failure. Scripted grants return the supplied payload without issuing stateful credentials. Use the normal sign-in and refresh methods when testing credential rotation. Replies are selected when a request arrives, before a hold is released. `verify()` reports unused replies.

```ts
const services = createKimiServices({ managedModels: [{ id: 'demo', limit: { context: 131072 } }] })
services.accountReply('models', { status: 402, body: { error: { message: 'expired' } } })
const gate = services.holdNext('models')
const pending = services.fetch(`${services.baseUrl}/models`)
await gate.reached()
gate.release()
expect((await pending).status).toBe(402)
services.verify()
await services.close()
```

Use `failNextStorage(serviceError(503, 'busy'))` to fail a signed upload once after method and authorization checks. `storage: { origin, query, omitEtag: true }` can exercise a signed URL without an ETag in a fetch-based test.

### Protocol peers and plugin sources

- `startOAuthServer()` from `@moonshot-ai/testkit/services` records actual POSTs on a loopback port. Use `enqueue(path, { status, body })` for raw JSON or `drop: true` for a transport failure. Independent client tests can queue unused retry sentinels. `close()` rejects unexpected requests.
- `startMcpIssuer()` from `@moonshot-ai/testkit/fixtures` handles standalone registration and token exchange when discovery is preconfigured. Use `hold: 'exchange'`, await `exchangeStarted` and call `releaseExchange()`. `refresh` can return `invalid_grant` or `unavailable`. Close the issuer in teardown. For full discovery and consent use `startFakeMcpHttpServer({ oauth: true })`. That server never closes an idle connection: with a time limit it could close one just as a stalled product or test process sends a call, and the call would get no result. A stdio tool can return `{ text: { asciiBytes: 33554432 } }` to generate a large payload inside the child.
- `createGitHubSource({ repository, commits, archive, ref })` from `@moonshot-ai/testkit/services` provides a fetch implementation for release lookup, Atom feeds and codeload downloads. Use `verify()` after the client finishes. Use `pluginArchive` on a listening Kimi service for direct ZIP URLs.
- `createWebbridge({ statusSequence, binary })` serves local daemon status and the Webbridge binary. Use `createAssetDownload(bytes, advertisedBytes)` for an installer or a direct archive. Both expose `fetch` and the requested `downloads`.
- `startHttpFixture(listener)` from `@moonshot-ai/testkit/fixtures` exposes `origin` and `close()` for protocol clients that need custom socket behavior, such as a deliberately truncated HTTP body. Keep malformed samples and expected bytes independent of the implementation being tested.

## Desktop browser downloads

Pass `{ directory, receipt }` to `systemBrowserEnv(log, { directory, receipt })` when launching Electron with `ELECTRON_BROWSER_PRELOAD`. Use the temporary Downloads directory and a fresh receipt path for each launch. The preload sets Electron's download path and writes the effective path to that file. The Desktop driver checks it before the first action. On macOS, setting `HOME` alone does not redirect Electron downloads.

The loopback site from `startBrowserSite()` serves two attachments on `/reports`. The receipt has fixed contents. The archive has no declared length. It sends at most 101 MiB with backpressure and waits for the browser to disconnect.

Use `await site.waitForArchiveInterruption()` for the single archive download. The site must receive the request within 5 seconds. The last chunk is the first to cross 100 MiB. The client has 5 seconds to disconnect from that write or the start of the wait, whichever comes later. The entire wait is capped at 10 seconds. A second request or site shutdown fails the wait.

An interruption that already happened is available immediately. The returned count measures bytes submitted by the server. Check it against the limit, then verify the browser's reason and the files on disk. `site.interruptedArchiveBytes` stays undefined while the response is open.

## The fake Remote Control relay

`await startRemoteControlRelay({ refreshToken })` serves the Remote Control relay on `127.0.0.1`. Point the product at `relay.origin` (or a path prefix under it) through `KIMI_CODE_REMOTE_CONTROL_RELAY_URL` or the client's `relayOrigin`. Paths are matched by their end, like the Kimi services. With `refreshToken` set, a WebSocket or session exchange with another token is refused and fails `verify()`.

- Registration: a WebSocket to `…/v1/remote/create` sending `{ type: 'register' }` gets `register_ack`. `relay.register(registrationRejected('DEVICE_LIMIT_REACHED', 'too many devices'))` queues a `register_nak` for the next registration instead. `relay.holdNextRegistration()` holds the next registration until `release()`; when the client closes the socket while held, the hold is dropped without an answer, and `hold.settled()` resolves with `'abandoned'`. `relay.registrations()` lists each registration with its device id, payload, bearer token and reply.
- HTTP tunnel: `…/v1/remote/http?device_id=…` opens only for a device whose registration was acknowledged on a connection that is still open. `relay.tunnels()` lists the device of each tunnel, `await relay.forward('GET /api/v1/healthz HTTP/1.1\r\n…')` sends one raw request down the newest tunnel and returns the raw response, and `relay.disconnect('user_requested')` sends `disconnect` on the newest registered connection.
- Devices: `POST …/auth/exchange` sets a `rc_session=session-N` cookie (`relay.exchange(serviceError(401, 'expired'))` queues a failure). `GET …/v1/remote/devices` returns the list from `relay.devices([device], { maxDevices })`, and `PATCH`, `DELETE` and `POST …/deactivate` on `…/v1/remote/devices/:id` answer 204. Without a session cookie these answer 401, as the real relay does, so the client exchanges again.
- `relay.requests(endpoint?)` lists every HTTP request with its endpoint, path, cookie, device id and parsed JSON.

`relay.verify()` fails on an unexpected HTTP request or WebSocket path, a wrong token, a tunnel without a registration, a registration without `device_id` and `client_version`, a rename without an alias, scripted exchange or registration replies nobody used, and a hold never reached or reached and never released. `packages/remote-control/test/fake-relay-contract.test.ts` drives the real tunnel and device clients against it; that package's own `remote-control.test.ts` keeps hand-written relays for the frames and failures this fake does not model.

## The fake HTTP proxy

`await startHttpProxy()` serves an HTTP proxy on `127.0.0.1`. Point the product at `proxy.url` through `HTTP_PROXY` or `HTTPS_PROXY`. The proxy tunnels each `CONNECT host:port` to `127.0.0.1:port`, so the client can ask for any host name, such as `api.example.test`, while the traffic reaches a local server listening on that port.

- `proxy.targets()` lists the `host:port` each tunnel asked for, in order; `proxy.requests()` adds the method, headers and `Proxy-Authorization`.
- A plain HTTP request is answered with 501, and a `CONNECT` without a port with 400; both fail `verify()`.
- `await proxy.close()` closes the server and every open tunnel, so a test can take the proxy away while the client still uses it.

`packages/agent-core-v2/test/_base/utils/fake-proxy-contract.test.ts` sends requests through the product's own proxy dispatcher, including a host that `NO_PROXY` keeps off the proxy. That package's `proxy.test.ts` keeps its own proxies for the PAC chains and the refusing, hanging and SOCKS proxies this one does not model.

## The fake model catalog

`createModelCatalog({ apiKey })` answers a models.dev-format catalog (`api.json`). `catalog.fetch` serves it in process, for example through `setModelsDevUpstreamForTest({ fetchImpl: catalog.fetch })` in agent-core-v2; `await catalog.listen()` (or `startModelCatalog()`) also serves it on `127.0.0.1`, and `catalog.url` is `<origin>/api.json`. Every `GET` gets the catalog whatever its path, so a test can use the registry path the product is configured with under `catalog.origin`.

- `catalog.providers({ acme: { id: 'acme', models: { … } } })` sets the providers on every request; the latest call wins, and `serviceError(503, 'down')` in its place answers with that status and `{ error: { message } }`.
- With `apiKey` set, a request whose bearer token differs gets 401.
- `catalog.requests()` lists each request with its path, headers and `authorization`.

`catalog.verify()` fails on a request that is not a `GET`, a request with the wrong key, a request when no catalog was scripted, and a scripted catalog nobody asked for. A test that needs the fetch itself to fail, as if the catalog were unreachable, still hands the product a `fetchImpl` that throws. `packages/account/test/fake-model-catalog-contract.test.ts` drives the real custom registry client against it.

## The KAP harness

`startKap({ startServer, model, provider, config, mcpServers, env, serverOptions, home, token })` writes `config.toml` into a temporary home with the fake model as the default model and model-catalog refresh turned off, writes `mcpServers` (from `fakeMcpServer`) into `mcp.json`, points `HOME` at that home, and starts the server on `127.0.0.1` with a random port, silent logs and no instance registry.

| Method | What it does |
|---|---|
| `createSession`, `session`, `prompt`, `steer`, `prompts`, `cancel`, `undo`, `fork`, `compact` | the REST calls of the same names |
| `turns(sessionId, agentId?)` | every persisted turn, across pages |
| `interactions`, `answer`, `waitForInteraction` | pending approvals and questions |
| `wait(sessionId, ms)` | returns one long-poll result, including pending interactions and whether the poll timed out |
| `waitIdle(sessionId, { onInteraction })` | waits for the active prompt and queue to clear. A pending interaction requires an answer or an `onInteraction` handler |
| `connect()` | a `KapSocket` that answers server pings, with `subscribe`, `command`, `waitFor`, `conversation` and `turns` |
| `restart()` | restarts the server on the same home and token |
| `rest` | a `KapRest` client for routes without a helper |
| `server` | the running server returned by `startServer`, including `core` and `app` for white-box tests that need its internals |

`socket.subscribe(sessionId, { agentIds })` waits for each agent's initial snapshot. Repeating a subscription reuses snapshots on that connection. A `turns.failed` snapshot raises a `KapCommandError` carrying the server’s code, message, session and agent. Set `waitForSnapshot: false` to wait for the command acknowledgement alone.

`socket.turns(sessionId)` rebuilds turns from the live frames. After `turn.ended` has arrived it equals `kap.turns(sessionId)`, which is how a test checks that streaming and persistence agree.

`runTurns(kap, model, { sessionId, from, to, turn? })` runs numbered turns one after another on a session of `startKap` or `KapProcess` and returns, for each turn, how long the first model request took to arrive, how long the turn took to go idle, and how many main requests it made. By default each turn reads `LONG_SESSION_NOTES`, which `longSessionNotes()` writes, and answers with the next turn's number; see [building a long session](docs/kap-scenarios.md#构造长会话).

## Engine behaviors worth knowing

- The engine retries 408, 409, 429, 500, 502, 503, 504 and 529 with a backoff that starts at 0.5 s, up to 10 attempts per step. Use a 400 to fail a turn fast.
- For OpenAI and Anthropic, use `httpError(status, { retryAfterSeconds })` to supply a `retry-after` header in seconds. For Google the fake writes this delay into the error body's `google.rpc.RetryInfo` instead, as Gemini does.
- A reply with no finish reason, or with reasoning only, is retried.
- A new tool-call index ends the previous call, so `interleave` exercises client robustness, not an engine happy path.
- Google clients detect a mid-stream error only when its JSON arrives as a chunk of its own. The fake model lets the client drain earlier chunks before it sends one.

## Known limitations

- Request indexes and the default tool-call ids follow arrival order. When subagents run concurrently, find their requests by lane and content (`waitForRequest(predicate)`) and take ids from `model.callId(request.index, k)`, or give the calls fixed ids with `call(name, args, { id })`.
- `startKap` points `process.env.HOME` at the test home while the server runs, because user-level skills are read from the OS home. Do not run KAP tests concurrently in one worker.
- Not built yet: general model recording/replay and an ACP driver in this package. The terminal session driver lives in the CLI tests and starts the CLI through `TestProcess`. See the [testing guide](../../tests/AGENTS.md).
