import { conversationOf } from '#/model/acceptance/anthropic';
import { FakeModelClosedError, FakeModelVerificationError, TestkitError } from '#/errors';
import { TIMEOUTS } from '#/fixtures/timeouts';
import { deferred } from '#/fixtures/wait';
import { pairingMessage, refusesPairing } from '#/model/acceptance/pairing';
import { SentReplies } from '#/model/acceptance/sent';
import { callProblems, messageFindings } from '#/model/checks';
import { byteSplitter, validateChunking, type ChunkingOptions } from '#/model/chunking';
import { resolveUsage } from '#/model/emission';
import { createFetchTransport } from '#/model/fetch-transport';
import { HoldRegistry, type Hold, type HoldTimeout } from '#/model/holds';
import { serveHttp, type HttpEndpoint } from '#/model/http-transport';
import { KIMI_MODELS } from '#/model/kimi-models';
import { kimiAnswerStyle, thinkingFirst, type KimiAnswerStyle } from '#/model/kimi-answers';
import { builtInLaneOf, LaneState, promptCacheRoleOf, subagentStepOf, type BuiltInLaneName, type Lane, type LaneMatcher, type RoleOf } from '#/model/lanes';
import { play, type Playback, type PlaybackSink } from '#/model/playback';
import { PromptCacheLedger, type CacheBreakOptions, type PromptCacheEntry, type PromptDifferenceOptions } from '#/model/prompt-cache';
import type { EncodeContext, ProtocolCodec } from '#/model/protocols/codec';
import { codecForPath } from '#/model/protocols/registry';
import { factsOf, RecordedRequest, type RequestFacts } from '#/model/record';
import { held, httpError, say, type HttpErrorOptions } from '#/model/steps';
import type { IncomingRequest } from '#/model/transport';
import { fileObjectOf, isUnreadableVideo, uploadFactsOf, type FileHandlers, type FileReply, type FileUpload } from '#/model/uploads';
import type { ErrorSpec, ErrorStep, ModelRequest, ReplyStep, RequestView, ScriptedStep, Step, WaitOptions } from '#/model/types';
import type { ModelChecks } from '#/model/verification';
import { waitForModelEvent } from '#/model/wait';

export interface FakeModelOptions {
  readonly onStreamUnit?: (request: ModelRequest, unit: number) => void;
  readonly chunking?: ChunkingOptions;
  readonly apiKey?: string;
  readonly models?: readonly string[];
  readonly files?: FileHandlers;
  readonly intervalMs?: number;
  readonly checkMessages?: boolean;
  readonly checkRequests?: boolean;
  readonly checkCalls?: boolean;
  readonly checkPromptCache?: boolean;
  readonly requirePromptCacheKey?: boolean;
  readonly checkFileReferences?: boolean;
  readonly reportCachedTokens?: boolean;
  readonly spacedArguments?: boolean;
  readonly serviceStreams?: boolean;
  readonly sideReply?: string;
  readonly roleOf?: RoleOf;
}

export interface RefusalOptions extends HttpErrorOptions {
  readonly status?: number;
  readonly message: string;
}

interface Refusal {
  readonly reason: string;
  readonly matches: LaneMatcher;
  readonly step: ErrorStep;
  count: number;
}

export type RequestTarget = number | ((request: ModelRequest) => boolean);

export interface FakeModel {
  readonly fetch: typeof fetch;
  readonly origin: string;
  readonly baseUrl: string;
  listen(): Promise<string>;
  serve(incoming: IncomingRequest, sink: PlaybackSink): Promise<void>;
  script(...steps: readonly Step[]): Lane;
  scriptFor(firstUserTextIncludes: string, ...steps: readonly Step[]): Lane;
  lane(name: string): Lane;
  route(name: string, match: LaneMatcher, cacheRole?: BuiltInLaneName): Lane;
  refuseWhile(reason: string, matches: LaneMatcher, error: RefusalOptions): void;
  hold(name: string): Hold;
  holdTimeout(error: unknown): HoldTimeout | undefined;
  requests(lane?: string): readonly ModelRequest[];
  request(index: number): ModelRequest;
  waitForRequest(target: RequestTarget, options?: WaitOptions): Promise<ModelRequest>;
  heldTurns(): number;
  waitForHeldTurn(options?: WaitOptions): Promise<void>;
  releaseHeld(): void;
  callId(requestIndex: number, callIndex: number): string;
  uploads(): readonly FileUpload[];
  holdUploads(): void;
  goOffline(): Promise<void>;
  goOnline(): Promise<void>;
  promptCache(): readonly PromptCacheEntry[];
  expectCacheBreak(reason: string, options?: CacheBreakOptions): void;
  allowCacheBreak(request: number, reason: string): void;
  promptCacheProblems(): readonly string[];
  promptDifference(first: number, second: number, options?: PromptDifferenceOptions): string | undefined;
  problems(): readonly string[];
  verify(): void;
  close(): Promise<void>;
}

const verifiedModels = new WeakSet<FakeModel>();

export function verifyModelOnce(model: FakeModel): void {
  if (verifiedModels.has(model)) return;
  verifiedModels.add(model);
  model.verify();
}

export function modelFactories(checks: () => ModelChecks | undefined = () => undefined) {
  function createFakeModel(options: FakeModelOptions = {}): FakeModel {
    return new FakeModelImpl(options, checks);
  }

  async function startFakeModel(options?: FakeModelOptions): Promise<FakeModel> {
    const model = createFakeModel(options);
    await model.listen();
    return model;
  }

  return { createFakeModel, startFakeModel };
}

export const { createFakeModel, startFakeModel } = modelFactories();

export class FakeModelImpl implements FakeModel {
  readonly fetch: typeof fetch;
  private readonly closing = new AbortController();
  private readonly holds = new HoldRegistry(this.closing.signal);
  private readonly builtIn = new Map<string, LaneState>();
  private readonly routes: LaneState[] = [];
  private readonly records: RecordedRequest[] = [];
  private readonly recordedProblems: string[] = [];
  private readonly refusals: Refusal[] = [];
  private readonly sent = new SentReplies();
  private readonly cache: PromptCacheLedger;
  private readonly arrivalListeners = new Set<() => void>();
  private readonly stateListeners = new Set<() => void>();
  private readonly activeSinks = new Set<PlaybackSink>();
  private readonly fileUploads: { -readonly [K in keyof FileUpload]: FileUpload[K] }[] = [];
  private readonly fileOf = (id: string): FileUpload | undefined => this.fileUploads.findLast((upload) => upload.id === id && upload.state === 'stored');
  private uploadsHeld = false;
  private endpoint: HttpEndpoint | undefined;
  private starting: Promise<HttpEndpoint> | undefined;

  constructor(private readonly options: FakeModelOptions, private readonly checks: () => ModelChecks | undefined) {
    if (options.chunking !== undefined) validateChunking(options.chunking);
    this.cache = new PromptCacheLedger({ requireCacheKey: options.requirePromptCacheKey });
    this.requireVerification();
    const onScripted = (step: Step): void => this.onScripted(step);
    const closing = this.closing.signal;
    this.builtIn.set('main', new LaneState('main', 'fail', onScripted, closing));
    this.builtIn.set('subagent', new LaneState('subagent', 'fail', onScripted, closing));
    this.builtIn.set('compaction', new LaneState('compaction', 'fail', onScripted, closing));
    this.builtIn.set('side', new LaneState('side', { reply: say(options.sideReply ?? 'OK') }, onScripted, closing));
    this.fetch = createFetchTransport((incoming, sink) => this.handle(incoming, sink));
  }

  get origin(): string {
    return this.listening().origin;
  }

  private listening(): HttpEndpoint {
    if (this.endpoint === undefined) {
      throw new TestkitError('The fake model is not listening; call listen() or create it with startFakeModel()');
    }
    return this.endpoint;
  }

  get baseUrl(): string {
    return `${this.origin}/v1`;
  }

  async listen(): Promise<string> {
    if (this.closing.signal.aborted) throw new FakeModelClosedError();
    this.starting ??= serveHttp((incoming, sink) => this.handle(incoming, sink));
    this.endpoint = await this.starting;
    return this.baseUrl;
  }

  serve(incoming: IncomingRequest, sink: PlaybackSink): Promise<void> {
    return this.handle(incoming, sink);
  }

  script(...steps: readonly Step[]): Lane {
    return this.lane('main').script(...steps);
  }

  scriptFor(firstUserTextIncludes: string, ...steps: readonly Step[]): Lane {
    const name = `first user text includes ${JSON.stringify(firstUserTextIncludes)}`;
    const existing = this.routes.find((route) => route.name === name);
    const lane = existing ?? this.route(name, (request) => request.firstUserText.includes(firstUserTextIncludes));
    return lane.script(...steps);
  }

  lane(name: string): Lane {
    const lane = this.builtIn.get(name) ?? this.routes.find((route) => route.name === name);
    if (lane === undefined) {
      const known = [...this.builtIn.keys(), ...this.routes.map((route) => route.name)];
      throw new TestkitError(`Unknown lane ${JSON.stringify(name)}; known lanes: ${known.join(', ')}`);
    }
    return lane;
  }

  route(name: string, match: LaneMatcher, cacheRole?: BuiltInLaneName): Lane {
    if (this.builtIn.has(name) || this.routes.some((route) => route.name === name)) {
      throw new TestkitError(`A lane named ${JSON.stringify(name)} already exists`);
    }
    const lane = new LaneState(name, 'fail', (step) => this.onScripted(step), this.closing.signal, match, cacheRole);
    this.routes.push(lane);
    return lane;
  }

  refuseWhile(reason: string, matches: LaneMatcher, { status = 400, ...error }: RefusalOptions): void {
    this.requireVerification();
    this.refusals.push({ reason, matches, step: httpError(status, error), count: 0 });
  }

  hold(name: string): Hold {
    return this.holds.handle(name);
  }

  holdTimeout(error: unknown): HoldTimeout | undefined {
    return this.holds.timeout(error, this.records);
  }

  requests(lane?: string): readonly ModelRequest[] {
    return lane === undefined ? this.records : this.records.filter((request) => request.lane === lane);
  }

  request(index: number): ModelRequest {
    const request = this.records[index];
    if (request === undefined) {
      throw new TestkitError(`The fake model has received ${this.records.length} request(s); request ${index} does not exist`);
    }
    return request;
  }

  waitForRequest(target: RequestTarget, options: WaitOptions = {}): Promise<ModelRequest> {
    const find = (): ModelRequest | undefined =>
      typeof target === 'number' ? this.records[target] : this.records.find((request) => target(request));
    const existing = find();
    if (existing !== undefined) return Promise.resolve(existing);
    return this.waitFor<ModelRequest>((settle) => {
      const request = find();
      if (request !== undefined) settle(request);
    }, options, () => typeof target === 'number' ? `request ${target}` : 'a request matching the predicate');
  }

  heldTurns(): number {
    return this.records.filter((request) => request.state === 'held').length;
  }

  waitForHeldTurn(options: WaitOptions = {}): Promise<void> {
    if (this.heldTurns() > 0) return Promise.resolve();
    return this.waitFor<void>((settle) => {
      if (this.heldTurns() > 0) settle();
    }, options, () => 'a held turn');
  }

  releaseHeld(): void {
    this.holds.releaseReached();
  }

  callId(requestIndex: number, callIndex: number): string {
    const id = `call_${requestIndex}_${callIndex}`;
    // A session another fake model wrote can already hold this id, which no service gives out twice.
    return this.records[requestIndex]?.rawBody.includes(`"${id}"`) === true ? `${id}_new` : id;
  }

  uploads(): readonly FileUpload[] {
    return this.fileUploads.map((upload) => ({ ...upload }));
  }

  holdUploads(): void {
    this.uploadsHeld = true;
  }

  async goOffline(): Promise<void> {
    await this.listening().offline();
  }

  async goOnline(): Promise<void> {
    await this.listening().online();
  }

  promptCache(): readonly PromptCacheEntry[] {
    return this.cache.entries();
  }

  expectCacheBreak(reason: string, options: CacheBreakOptions = {}): void {
    if (this.options.checkPromptCache === false) {
      throw new TestkitError('expectCacheBreak() declares a break for the prompt cache check, which this model was created without (checkPromptCache: false)');
    }
    this.cache.expect(reason, options);
    this.requireVerification();
  }

  promptCacheProblems(): readonly string[] {
    return this.options.checkPromptCache === false ? [] : this.cache.problems();
  }

  promptDifference(first: number, second: number, options?: PromptDifferenceOptions): string | undefined {
    if (this.options.checkPromptCache === false) {
      throw new TestkitError('promptDifference() compares the prompts the prompt cache check recorded, which this model was created without (checkPromptCache: false)');
    }
    return this.cache.difference(first, second, options);
  }

  allowCacheBreak(request: number, reason: string): void {
    this.cache.allow(request, reason);
  }

  replyToUnscripted(step: Step): () => void {
    const saved = [...this.builtIn.values(), ...this.routes].map((lane) => [lane, lane.unscriptedPolicy] as const);
    for (const [lane] of saved) lane.unscripted({ reply: step });
    return () => {
      for (const [lane, policy] of saved) lane.unscripted(policy);
    };
  }

  problems(): readonly string[] {
    return [...this.recordedProblems];
  }

  verify(): void {
    const problems = [...this.recordedProblems];
    for (const lane of [...this.builtIn.values(), ...this.routes]) {
      const remaining = lane.remaining();
      if (remaining.length === 0) continue;
      problems.push(`lane ${JSON.stringify(lane.name)} has ${remaining.length} unused step(s): ${remaining.map(describeStep).join(', ')}`);
    }
    for (const { reason, count } of this.refusals) {
      if (count === 0) problems.push(`refuseWhile(${JSON.stringify(reason)}) never refused a request`);
    }
    for (const { name, request } of this.holds.unsettled()) {
      problems.push(`hold ${JSON.stringify(name)} was reached by request #${request.index} but never released, failed, or cut`);
    }
    problems.push(...this.promptCacheProblems());
    this.checks()?.checked(this);
    if (problems.length > 0) throw new FakeModelVerificationError(problems);
  }

  async close(): Promise<void> {
    if (this.closing.signal.aborted) return;
    this.checks()?.beforeClose(this);
    this.closing.abort();
    for (const sink of this.activeSinks) sink.disconnect();
    if (this.starting === undefined) return;
    const endpoint = await this.starting;
    await endpoint.close();
  }

  private async handle(incoming: IncomingRequest, sink: PlaybackSink): Promise<void> {
    if (this.closing.signal.aborted) {
      sink.resetConnection();
      return;
    }
    this.activeSinks.add(sink);
    try {
      await this.dispatch(incoming, sink);
    } finally {
      this.activeSinks.delete(sink);
    }
  }

  private async dispatch(incoming: IncomingRequest, sink: PlaybackSink): Promise<void> {
    const receivedAt = performance.now();
    const path = incoming.path.split('?')[0] ?? incoming.path;
    if (incoming.method === 'GET' && path.endsWith('/models')) {
      this.respondModels(incoming, sink);
      return;
    }
    if (incoming.method === 'POST' && path.endsWith('/files')) {
      await this.respondUpload(incoming, sink);
      return;
    }
    const fileId = incoming.method === 'GET' ? /\/files\/([^/]+)$/.exec(path)?.[1] : undefined;
    if (fileId !== undefined) {
      this.respondFile(incoming, fileId, sink);
      return;
    }
    const codec = codecForPath(path);
    if (codec === undefined) {
      this.problem(`unexpected request ${incoming.method} ${incoming.path}`);
      respondPlain(sink, 404, { error: { message: `testkit fake model has no endpoint ${incoming.method} ${path}`, type: 'not_found' } });
      return;
    }
    if (!this.authorized(incoming)) {
      this.problem(`request ${incoming.method} ${incoming.path} used the wrong API key`);
      respondEncoded(sink, codec, { status: 401, message: 'Invalid API key', type: 'invalid_request_error', code: 'invalid_api_key' });
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(incoming.body);
    } catch {
      this.problem(`request ${incoming.method} ${incoming.path} has a body that is not JSON`);
      respondEncoded(sink, codec, { status: 400, message: 'testkit fake model expects a JSON body', type: 'invalid_request_error' });
      return;
    }
    const view = codec.parseRequest(body, path);
    const facts = factsOf({
      protocol: codec.name,
      method: incoming.method,
      path: incoming.path,
      headers: incoming.headers,
      rawBody: incoming.body,
      body,
      view,
    });
    let lane: LaneState;
    let role: BuiltInLaneName;
    try {
      lane = this.classify(facts);
      role = lane.cacheRole ?? promptCacheRoleOf(facts, this.options.roleOf);
    } catch (error) {
      this.problem(`could not route ${incoming.method} ${incoming.path} (first user text ${JSON.stringify(facts.firstUserText)}): ${messageOf(error)}`);
      respondEncoded(sink, codec, { status: 400, message: 'testkit could not route this request', type: 'testkit_error' });
      return;
    }
    const record = new RecordedRequest(this.records.length, lane.name, lane.nextIndex, facts, receivedAt, () => this.notify(this.stateListeners));
    this.requireVerification();
    this.records.push(record);
    lane.record(record);
    this.cache.observe(
      { request: record.index, lane: lane.name, role, protocol: codec.name, ...subagentStepOf(facts) },
      codec.promptPrefix(body, path),
    );
    this.notify(this.arrivalListeners);
    const refused = this.refusalOf(record, facts, codec, view);
    const resolved = refused ?? (await this.resolveStep(lane, record, codec, sink));
    const step = resolved?.kind === 'reply' ? this.asAnswered(resolved, record, codec) : resolved;
    if (step === undefined) {
      if (record.state === 'failed') this.cache.reject(record.index);
      return;
    }
    if (step.kind === 'error' || step.kind === 'network-error' || (step.kind === 'raw' && step.status >= 400)) this.cache.reject(record.index);
    if (step.kind === 'reply' && this.options.checkCalls !== false) {
      for (const problem of callProblems(step, [...record.view.tools, ...(record.view.loadedTools ?? [])])) this.problem(`request #${record.index} (${lane.name}): ${problem}`);
    }
    if (step.kind === 'reply') this.sent.record(codec.name, record.view.model, step, (callIndex, call) => call.id ?? this.callId(record.index, callIndex), codec.name === 'anthropic' ? conversationOf(body) : undefined);
    record.playing(step);
    try {
      await play(step, this.playbackOf(step, record, codec, sink));
    } catch (error) {
      this.problem(`request #${record.index} could not play ${step.label}: ${describeError(error)}`);
      record.transition('failed');
      throw error;
    }
    if (sink.gone && !record.settled) record.transition('aborted');
    if (record.state === 'failed' || (record.state === 'cut' && !sink.headSent)) this.cache.reject(record.index);
  }

  private refusalOf(record: RecordedRequest, facts: RequestFacts, codec: ProtocolCodec, view: RequestView): ErrorStep | undefined {
    const dialect = facts.metadata === undefined ? 'openai' : 'kimi';
    const refusals: { readonly message: string; readonly status?: number }[] = [];
    const report = (problem: string): void => this.problem(`request #${record.index} (${record.lane}): ${problem}`);
    if (this.options.checkMessages !== false) {
      for (const { problem, fault } of messageFindings(view.messages)) {
        report(problem);
        if (fault !== undefined && refusesPairing(codec.name, view.messages)) refusals.push({ message: pairingMessage(codec.name, dialect, fault) });
      }
    }
    if (this.options.checkRequests !== false) {
      for (const { problem, message, status } of codec.rejections({ body: facts.body, dialect, model: view.model, sent: this.sent, fileOf: this.fileOf, checkFileReferences: this.options.checkFileReferences })) {
        report(problem);
        if (message !== undefined) refusals.push({ message, status });
      }
    }
    if (refusals[0] !== undefined) {
      const { message, status = 400 } = refusals[0];
      return httpError(status, { message, type: status === 404 ? undefined : codec.name === 'google' ? 'INVALID_ARGUMENT' : 'invalid_request_error' });
    }
    const refusal = this.refusals.find(({ matches }) => matches(facts));
    if (refusal === undefined) return undefined;
    refusal.count += 1;
    return refusal.step;
  }

  private async resolveStep(lane: LaneState, record: RecordedRequest, codec: ProtocolCodec, sink: PlaybackSink): Promise<ScriptedStep | undefined> {
    const next = lane.take();
    if (next !== undefined) return this.materialize(next, lane, record, codec, sink);
    const policy = lane.unscriptedPolicy;
    if (policy === 'fail') {
      this.problem(`request #${record.index} on lane ${JSON.stringify(lane.name)} had no scripted step (first user text: ${JSON.stringify(record.firstUserText)})`);
      respondEncoded(sink, codec, {
        status: 400,
        message: `testkit fake model has no scripted step for request #${record.index} on lane ${JSON.stringify(lane.name)}`,
        type: 'invalid_request_error',
      });
      record.transition('failed');
      return undefined;
    }
    if (policy === 'hang') {
      const name = `unscripted request #${record.index}`;
      this.holds.automatic(name);
      return held(name, say('Working on it'), 1);
    }
    return this.materialize(policy.reply, lane, record, codec, sink);
  }

  private async materialize(
    step: Step,
    lane: LaneState,
    record: RecordedRequest,
    codec: ProtocolCodec,
    sink: PlaybackSink,
  ): Promise<ScriptedStep | undefined> {
    if (typeof step !== 'function') return step;
    const signal = sink.goneSignal;
    const cancelled = deferred<undefined>();
    const onAbort = (): void => cancelled.resolve(undefined);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      signal.throwIfAborted();
      const result = step(record, { lane: lane.name, call: record.laneIndex, signal });
      const produced = await Promise.race([result, cancelled.promise]);
      signal.throwIfAborted();
      if (produced === undefined) throw new TestkitError('The step function returned no reply');
      if (produced.hold !== undefined) this.holds.claim(produced.hold.name, produced.hold.beforeUnit, produced.label);
      return produced;
    } catch (error) {
      if (signal.aborted) {
        record.transition('aborted');
        return undefined;
      }
      this.problem(`the step for request #${record.index} on lane ${JSON.stringify(lane.name)} threw: ${describeError(error)}`);
      respondEncoded(sink, codec, { status: 400, message: 'testkit step factory threw', type: 'testkit_error' });
      record.transition('failed');
      return undefined;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private asAnswered(step: ReplyStep, record: RecordedRequest, codec: ProtocolCodec): ReplyStep {
    const spaced = this.options.spacedArguments === true ? withSpacedArguments(step, codec.name) : step;
    return kimiStyleOf(record, codec) === undefined ? spaced : thinkingFirst(spaced, record.laneIndex);
  }

  private playbackOf(step: ScriptedStep, record: RecordedRequest, codec: ProtocolCodec, sink: PlaybackSink): Playback {
    const usage = step.kind === 'reply' ? resolveUsage(step, record.rawBody, this.cachedTokensOf(step, record, codec)) : null;
    record.reported(usage);
    const context: EncodeContext = {
      responseId: (step.kind === 'reply' ? step.responseId : undefined) ?? `testkit-${record.index}`,
      model: record.view.model ?? 'testkit-model',
      usage,
      callId: (callIndex, call) => call.id ?? this.callId(record.index, callIndex),
      asServed: this.options.serviceStreams === true,
      kimi: kimiStyleOf(record, codec),
    };
    return {
      codec,
      request: record,
      holds: this.holds,
      context,
      defaultIntervalMs: this.options.intervalMs ?? 0,
      onStreamUnit: this.options.onStreamUnit,
      sink,
      split: this.options.chunking === undefined ? undefined : byteSplitter(this.options.chunking, record.lane, record.laneIndex),
      problem: (message) => this.problem(`request #${record.index}: ${message}`),
    };
  }

  private cachedTokensOf(step: ReplyStep, record: RecordedRequest, codec: ProtocolCodec): number {
    const reported = this.options.reportCachedTokens ?? kimiStyleOf(record, codec) !== undefined;
    if (!reported || step.usage !== undefined) return 0;
    return this.cache.reusedTokens(record.index);
  }

  private classify(facts: RequestFacts): LaneState {
    for (const route of this.routes) {
      let matched: boolean;
      try {
        matched = route.matcher?.(facts) === true;
      } catch (error) {
        throw new TestkitError(`the matcher of lane ${JSON.stringify(route.name)} threw: ${messageOf(error)}`, { cause: error });
      }
      if (matched) return route;
    }
    const lane = this.builtIn.get(builtInLaneOf(facts, this.options.roleOf));
    if (lane === undefined) throw new TestkitError('built-in lanes are missing');
    return lane;
  }

  private authorized(incoming: IncomingRequest): boolean {
    if (this.options.apiKey === undefined) return true;
    return credentialOf(incoming) === this.options.apiKey;
  }

  private respondModels(incoming: IncomingRequest, sink: PlaybackSink): void {
    if (!this.authorized(incoming)) {
      this.problem(`request GET ${incoming.path} used the wrong API key`);
      respondPlain(sink, 401, { error: { message: 'Invalid API key', type: 'invalid_request_error', code: 'invalid_api_key' } });
      return;
    }
    const data = this.options.models?.map((id) => ({ id, object: 'model', created: 0, owned_by: 'testkit' })) ?? KIMI_MODELS;
    respondPlain(sink, 200, { object: 'list', data });
  }

  private async respondUpload(incoming: IncomingRequest, sink: PlaybackSink): Promise<void> {
    if (!this.authorized(incoming)) {
      this.problem(`request POST ${incoming.path} used the wrong API key`);
      respondPlain(sink, 401, { error: { message: 'Invalid API key', type: 'invalid_request_error', code: 'invalid_api_key' } });
      return;
    }
    const facts = uploadFactsOf(incoming);
    const reply = this.options.files?.upload?.(facts);
    const body = reply && 'body' in reply ? reply.body : undefined;
    const index = this.fileUploads.length;
    const upload = {
      index,
      id: typeof body === 'object' && body !== null && 'id' in body && typeof body.id === 'string' ? body.id : `file-${index}`,
      ...facts,
      contentType: incoming.headers['content-type'] ?? '',
      rawBody: incoming.body,
      state: this.uploadsHeld ? ('held' as const) : ('stored' as const),
    };
    this.fileUploads.push(upload);
    if (upload.state === 'held') {
      await new Promise<void>((resolve) => {
        sink.goneSignal.addEventListener('abort', () => resolve(), { once: true });
        this.closing.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      if (sink.gone) {
        this.fileUploads[index] = { ...upload, state: 'aborted' };
        return;
      }
      sink.resetConnection();
      return;
    }
    if (reply) {
      if ('disconnect' in reply || reply.status < 200 || reply.status >= 300) {
        this.fileUploads[index] = { ...upload, state: 'disconnect' in reply ? 'aborted' : 'rejected' };
      }
      respondFileReply(sink, reply);
      return;
    }
    const answered = isUnreadableVideo(facts.filename, incoming.body) ? { ...upload, state: 'rejected' as const } : upload;
    this.fileUploads[index] = answered;
    respondPlain(sink, 200, fileObjectOf(answered));
  }

  private respondFile(incoming: IncomingRequest, id: string, sink: PlaybackSink): void {
    if (!this.authorized(incoming)) {
      this.problem(`request GET ${incoming.path} used the wrong API key`);
      respondPlain(sink, 401, { error: { message: 'Invalid API key', type: 'invalid_request_error', code: 'invalid_api_key' } });
      return;
    }
    const upload = this.fileUploads.findLast((candidate) => candidate.id === id && candidate.state === 'stored');
    if (upload === undefined) {
      this.problem(`request GET ${incoming.path} asked for a file that was never uploaded`);
      respondPlain(sink, 404, { error: { message: `No file ${id}`, type: 'not_found' } });
      return;
    }
    const reply = this.options.files?.read?.(id);
    if (reply) respondFileReply(sink, reply);
    else respondPlain(sink, 200, fileObjectOf(upload));
  }

  private requireVerification(): void {
    verifiedModels.delete(this);
    this.checks()?.pending.add(this);
  }

  private onScripted(step: Step): void {
    this.requireVerification();
    if (typeof step === 'function' || step.hold === undefined) return;
    this.holds.claim(step.hold.name, step.hold.beforeUnit, step.label);
  }

  private waitFor<T>(checkReady: (settle: (value: T) => void) => void, options: WaitOptions, describe: () => string): Promise<T> {
    return waitForModelEvent<T>(
      this.closing.signal,
      (settle) => {
        const check = (): void => checkReady(settle);
        this.arrivalListeners.add(check);
        this.stateListeners.add(check);
        return () => {
          this.arrivalListeners.delete(check);
          this.stateListeners.delete(check);
        };
      },
      {
        timeoutMs: options.timeoutMs ?? TIMEOUTS.request,
        describe: () => `${describe()}; received ${this.records.length} request(s)${summarize(this.records)}`,
      },
    );
  }

  private problem(message: string): void {
    this.requireVerification();
    this.recordedProblems.push(message);
  }

  private notify(listeners: Set<() => void>): void {
    for (const listener of listeners) listener();
  }
}

function respondEncoded(sink: PlaybackSink, codec: ProtocolCodec, error: ErrorSpec): void {
  const response = codec.encodeError(error);
  sink.head(response.status, response.headers);
  sink.write(response.body);
  sink.end();
}

function respondFileReply(sink: PlaybackSink, reply: FileReply): void {
  if ('disconnect' in reply) sink.resetConnection();
  else respondPlain(sink, reply.status, reply.body);
}

function respondPlain(sink: PlaybackSink, status: number, payload: unknown): void {
  sink.head(status, { 'content-type': 'application/json' });
  sink.write(JSON.stringify(payload));
  sink.end();
}

function credentialOf(incoming: IncomingRequest): string | undefined {
  const authorization = incoming.headers['authorization'];
  if (authorization?.startsWith('Bearer ') === true) return authorization.slice('Bearer '.length);
  const header = incoming.headers['x-api-key'] ?? incoming.headers['x-goog-api-key'];
  if (header !== undefined) return header;
  return new URL(incoming.path, 'http://testkit.invalid').searchParams.get('key') ?? undefined;
}

function describeStep(step: Step): string {
  if (typeof step !== 'function') return step.label;
  return step.name === '' ? 'a step function' : `step function ${step.name}`;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  return String(error);
}

function kimiStyleOf(record: RecordedRequest, codec: ProtocolCodec): KimiAnswerStyle | undefined {
  return codec.name === 'openai' ? kimiAnswerStyle(record.view.model) : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summarize(records: readonly ModelRequest[]): string {
  if (records.length === 0) return '';
  const lines = records.slice(-5).map(
    (request) => `\n  #${request.index} ${request.lane} ${request.state} first user text ${JSON.stringify(request.firstUserText.slice(0, 80))}`,
  );
  return `; latest:${lines.join('')}`;
}

function withSpacedArguments(step: ReplyStep, protocol: string): ReplyStep {
  if (!protocol.startsWith('openai')) return step;
  return {
    ...step,
    parts: step.parts.map((part) => (part.type === 'call' && part.call.rawArguments === undefined ? { ...part, call: { ...part.call, rawArguments: JSON.stringify(part.call.args, null, 1).replaceAll(/\n\s*/g, ' ') } } : part)),
  };
}
