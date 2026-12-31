import { createHash } from 'node:crypto';

import { TestkitError } from '#/errors';
import type { FakeModel } from '#/model/fake-model';
import { createFetchTransport } from '#/model/fetch-transport';
import { serveHttp, type HttpEndpoint } from '#/model/http-transport';
import { kimiModel } from '#/model/kimi-models';
import type { PlaybackSink } from '#/model/playback';
import { codecForPath } from '#/model/protocols/registry';
import type { IncomingRequest } from '#/model/transport';
import { HoldGate, type HoldHandle, type HoldOutcome } from '#/services/hold';
import { RequestLog, unusedReplies } from '#/services/request-log';

const VIRTUAL_ORIGIN = 'http://kimi-services.testkit.invalid';
const PLUGIN_ARCHIVE_PREFIX = '/kimi-code/plugins/';
const DEVICE_AUTHORIZATION_PATH = '/api/oauth/device_authorization';
const TOKEN_PATH = '/api/oauth/token';
const SIGN_IN_PAGE_PATH = '/device';
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const REFRESH_TOKEN_GRANT = 'refresh_token';
const BEARER = /^Bearer (.+)$/;
const DEVICE_CODE_LIFETIME_SECONDS = 600;
const TOKEN_LIFETIME_SECONDS = 3600;
const SIGNED_IN_ACCESS_TOKEN = 'testkit-access-token';
const SIGNED_IN_REFRESH_TOKEN = 'testkit-refresh-token';
/** Not the default model of the tests, so that a test can tell whether the model of the account answered. */
const ACCOUNT_MODEL = kimiModel('k3.2-flash');
const ACCOUNT_MODELS = [ACCOUNT_MODEL];
const ACCOUNT_NICKNAME = 'Testkit User';
const ACCOUNT_PROFILE = { user_id: 'testkit-user', nickname: ACCOUNT_NICKNAME, status: 'active', user_level: 20, user_level_name: 'Member' };
const ACCOUNT_WORKSPACES = { workspaces: [{ type: 'personal', current: true, user: { nickname: ACCOUNT_NICKNAME }, roles: [] }] };
const MODEL_UNAUTHORIZED = { error: { message: 'The access token is missing, expired or was never issued.', type: 'invalid_authentication_error' } };

export type KimiEndpoint =
  | 'device-authorization'
  | 'sign-in-page'
  | 'favicon'
  | 'token'
  | 'refresh'
  | 'workspace-switch'
  | 'models'
  | 'user-info'
  | 'workspaces'
  | 'search'
  | 'fetch'
  | 'usages'
  | 'model'
  | 'title'
  | 'feedback'
  | 'feedback-update'
  | 'upload-url'
  | 'upload-complete'
  | 'storage'
  | 'client-configs'
  | 'resource-configs'
  | 'nps-submission-status'
  | 'plugin-marketplace'
  | 'plugin-archive'
  | 'unknown';

export type ConfigEndpoint = Extract<KimiEndpoint, 'client-configs' | 'resource-configs'>;

export type HoldableEndpoint = Exclude<KimiEndpoint, 'unknown'>;

export interface ServiceRequest {
  readonly index: number;
  readonly endpoint: KimiEndpoint;
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly authorization?: string;
  readonly accessToken?: string;
  readonly body: string;
  readonly bytes: Uint8Array;
  readonly json: unknown;
}

export interface ServiceFailure {
  readonly kind: 'failure';
  readonly status: number;
  readonly message: string;
}

export type TitleReply = string | ServiceFailure;

export interface UploadRecord {
  readonly id: number;
  readonly method: string;
  readonly request: Readonly<Record<string, unknown>>;
  readonly bytes?: Uint8Array;
  readonly completion?: Readonly<Record<string, unknown>>;
}

export interface FeedbackRecord {
  readonly id: number;
  readonly body: Readonly<Record<string, unknown>>;
  readonly updates: readonly Readonly<Record<string, unknown>>[];
  readonly uploads: readonly UploadRecord[];
}

export interface PluginArchiveOptions {
  readonly requireToken?: boolean;
}

export interface PublishedPluginArchive {
  readonly url: string;
  readonly sha256: string;
  readonly size: number;
}

export interface ServiceHold extends HoldHandle<ServiceRequest> {
  readonly endpoint: HoldableEndpoint;
}

export interface HeldServiceRequest {
  readonly request: ServiceRequest;
  readonly outcome: HoldOutcome | undefined;
}

export interface ServiceHoldAll {
  readonly endpoint: HoldableEndpoint;
  held(): readonly HeldServiceRequest[];
  release(): void;
}

export type SignInState = 'pending' | 'approved' | 'denied' | 'signed-in';

export interface SignIn {
  readonly userCode: string;
  readonly verificationUrl: string;
  readonly state: SignInState;
}

export interface ManagedModel {
  readonly id: string;
  readonly display_name?: string;
  readonly limit: { readonly context: number };
  readonly reasoning?: { readonly type: string; readonly effort?: { readonly valid: readonly string[]; readonly default?: string } };
}

type AccountEndpoint = Extract<KimiEndpoint, 'models' | 'user-info' | 'workspaces' | 'usages' | 'workspace-switch' | 'refresh'>;

export type AccountReply =
  | { readonly status: number; readonly body: unknown }
  | { readonly status: number; readonly text: string }
  | { readonly disconnect: true };

export interface KimiServiceConfigs {
  readonly client: Readonly<Record<string, unknown>>;
  readonly resource: Readonly<Record<string, unknown>>;
}

export interface KimiServicesOptions {
  readonly configs?: KimiServiceConfigs;
  readonly storage?: { readonly origin: string; readonly query?: string; readonly omitEtag?: boolean };
  readonly managedModels?: readonly ManagedModel[];
  readonly searchResults?: readonly { readonly title: string; readonly url: string; readonly snippet: string }[];
  readonly webPages?: Readonly<Record<string, string>>;
  readonly refreshToken?: string;
  readonly nextTokens?: { readonly access: string; readonly refresh: string; readonly scope?: string };
  readonly deviceCode?: { readonly userCode: string; readonly interval: number; readonly omitOptionalFields?: boolean };
  readonly accessToken?: string;
  readonly model?: FakeModel;
}

export interface KimiServices {
  readonly fetch: typeof fetch;
  readonly origin: string;
  readonly baseUrl: string;
  readonly accessToken: string | undefined;
  readonly modelName: string;
  readonly modelDisplayName: string;
  readonly nickname: string;
  listen(): Promise<string>;
  signIns(): readonly SignIn[];
  declineNextSignIn(): void;
  approveCancelledSignIn(userCode: string): void;
  expireAccessToken(): void;
  title(...replies: readonly TitleReply[]): void;
  accountReply(endpoint: AccountEndpoint, reply: AccountReply): void;
  uploadMethod(method: string): void;
  failNextStorage(failure: ServiceFailure): void;
  clientConfig(name: string, reply: unknown): void;
  resourceConfig(name: string, reply: unknown): void;
  npsSubmissionStatus(activityId: string, reply: { readonly submitted: boolean } | ServiceFailure): void;
  pluginMarketplace(reply: unknown): void;
  pluginArchive(name: string, bytes: Uint8Array, options?: PluginArchiveOptions): PublishedPluginArchive;
  holdNext(endpoint: HoldableEndpoint): ServiceHold;
  holdAll(endpoint: HoldableEndpoint): ServiceHoldAll;
  feedback(): readonly FeedbackRecord[];
  requests(endpoint?: KimiEndpoint): readonly ServiceRequest[];
  problems(): readonly string[];
  verify(): void;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export function serviceError(status: number, message = `testkit Kimi service error ${String(status)}`): ServiceFailure {
  return { kind: 'failure', status, message };
}

export function createKimiServices(options: KimiServicesOptions = {}): KimiServices {
  return new KimiServicesImpl(options);
}

export async function startKimiServices(options: KimiServicesOptions = {}): Promise<KimiServices> {
  const services = createKimiServices(options);
  await services.listen();
  return services;
}

interface HoldState {
  readonly endpoint: HoldableEndpoint;
  readonly gate: HoldGate<ServiceRequest>;
}

interface StandingHold {
  readonly endpoint: HoldableEndpoint;
  readonly held: { readonly request: ServiceRequest; readonly gate: HoldGate<ServiceRequest> }[];
  released: boolean;
}

interface MutableUpload {
  readonly id: number;
  readonly feedbackId: number;
  readonly method: string;
  readonly request: Record<string, unknown>;
  bytes?: Uint8Array;
  completion?: Record<string, unknown>;
}

interface ScriptedConfig {
  readonly endpoint: ConfigEndpoint;
  readonly name: string;
  readonly reply: unknown;
  requested: number;
}

interface ScriptedMarketplace {
  readonly reply: unknown;
  requested: number;
}

interface ScriptedNpsStatus {
  readonly activityId: string;
  readonly reply: { readonly submitted: boolean } | ServiceFailure;
  requested: number;
}

interface HostedArchive {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly requireToken: boolean;
  downloaded: number;
}

interface MutableFeedback {
  readonly id: number;
  readonly body: Record<string, unknown>;
  readonly updates: Record<string, unknown>[];
}

interface DeviceGrant {
  readonly userCode: string;
  readonly deviceCode: string;
  readonly verificationUrl: string;
  readonly declines: boolean;
  cancelled: boolean;
  state: SignInState;
}

interface Tokens {
  readonly access: string;
  readonly refresh: string;
  expired: boolean;
}

type Answer = (sink: PlaybackSink) => void | Promise<void>;

class KimiServicesImpl implements KimiServices {
  readonly fetch: typeof fetch;
  private endpoint: HttpEndpoint | undefined;
  private readonly log = new RequestLog<KimiEndpoint, ServiceRequest>();
  private readonly titles: TitleReply[] = [];
  private readonly accountReplies = new Map<KimiEndpoint, AccountReply[]>();
  private readonly holds: HoldState[] = [];
  private readonly standingHolds: StandingHold[] = [];
  private readonly feedbacks: MutableFeedback[] = [];
  private readonly uploads: MutableUpload[] = [];
  private readonly configs: ScriptedConfig[] = [];
  private readonly npsStatuses: ScriptedNpsStatus[] = [];
  private readonly marketplaces: ScriptedMarketplace[] = [];
  private readonly archives = new Map<string, HostedArchive>();
  private readonly deviceGrants: DeviceGrant[] = [];
  private readonly heldRequests = new Set<Promise<void>>();
  private readonly issuedAccessTokens = new Set<string>();
  private readonly issuedRefreshTokens = new Set<string>();
  private readonly storageFailures: ServiceFailure[] = [];
  private nextUploadMethod = 'PUT';
  private issuedFeedbacks = 0;
  private issuedUploads = 0;
  private issuedDeviceCodes = 0;
  private issuedTokens = 0;
  private tokens: Tokens | undefined;
  private declining = false;

  constructor(private readonly options: KimiServicesOptions) {
    this.fetch = createFetchTransport((incoming, sink) => this.handle(incoming, sink));
    this.tokens = this.signedInBefore();
  }

  get accessToken(): string | undefined {
    return this.tokens?.access;
  }

  get modelName(): string {
    return (this.options.managedModels ?? ACCOUNT_MODELS)[0]?.id ?? ACCOUNT_MODEL.id;
  }

  get modelDisplayName(): string {
    return (this.options.managedModels ?? ACCOUNT_MODELS)[0]?.display_name ?? this.options.managedModels?.[0]?.id ?? ACCOUNT_MODEL.display_name;
  }

  get nickname(): string {
    return ACCOUNT_NICKNAME;
  }

  get origin(): string {
    return this.endpoint?.origin ?? VIRTUAL_ORIGIN;
  }

  get baseUrl(): string {
    return `${this.origin}/coding/v1`;
  }

  async listen(): Promise<string> {
    this.endpoint ??= await serveHttp((incoming, sink) => this.handle(incoming, sink));
    return this.baseUrl;
  }

  signIns(): readonly SignIn[] {
    return this.deviceGrants.map((grant) => ({ userCode: grant.userCode, verificationUrl: grant.verificationUrl, state: grant.state }));
  }

  declineNextSignIn(): void {
    this.declining = true;
  }

  approveCancelledSignIn(userCode: string): void {
    const grant = this.deviceGrants.find((candidate) => candidate.userCode === userCode);
    if (grant === undefined) throw new TestkitError(`approveCancelledSignIn() got user code ${JSON.stringify(userCode)}, which no device authorization handed out`);
    if (grant.state !== 'pending') throw new TestkitError(`approveCancelledSignIn() needs a pending sign-in, but the sign-in with code ${userCode} is ${grant.state}`);
    grant.cancelled = true;
    grant.state = 'approved';
  }

  expireAccessToken(): void {
    if (this.tokens === undefined) throw new TestkitError('expireAccessToken() needs an access token, but nobody has signed in to the fake Kimi services yet');
    this.tokens.expired = true;
  }

  title(...replies: readonly TitleReply[]): void {
    this.titles.push(...replies);
  }

  accountReply(endpoint: AccountEndpoint, reply: AccountReply): void {
    const queue = this.accountReplies.get(endpoint) ?? [];
    queue.push(reply);
    this.accountReplies.set(endpoint, queue);
  }

  failNextStorage(failure: ServiceFailure): void {
    this.storageFailures.push(failure);
  }

  uploadMethod(method: string): void {
    this.nextUploadMethod = method;
  }

  clientConfig(name: string, reply: unknown): void {
    this.configs.push({ endpoint: 'client-configs', name, reply, requested: 0 });
  }

  resourceConfig(name: string, reply: unknown): void {
    this.configs.push({ endpoint: 'resource-configs', name, reply, requested: 0 });
  }

  npsSubmissionStatus(activityId: string, reply: { readonly submitted: boolean } | ServiceFailure): void {
    this.npsStatuses.push({ activityId, reply, requested: 0 });
  }

  pluginMarketplace(reply: unknown): void {
    this.marketplaces.push({ reply, requested: 0 });
  }

  pluginArchive(name: string, bytes: Uint8Array, options: PluginArchiveOptions = {}): PublishedPluginArchive {
    if (name.length === 0 || name.includes('/') || name.includes('\\')) {
      throw new TestkitError(`pluginArchive() takes a plain file name, got ${JSON.stringify(name)}`);
    }
    const path = `${PLUGIN_ARCHIVE_PREFIX}${encodeURIComponent(name)}`;
    this.archives.set(path, { name, bytes, requireToken: options.requireToken === true, downloaded: 0 });
    return { url: `${this.origin}${path}`, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
  }

  holdNext(endpoint: HoldableEndpoint): ServiceHold {
    if (this.activeStandingHold(endpoint) !== undefined) {
      throw new TestkitError(`holdNext('${endpoint}') would hold a request that holdAll('${endpoint}') already holds; release that hold first`);
    }
    const gate = new HoldGate<ServiceRequest>();
    this.holds.push({ endpoint, gate });
    const handle = gate.handle();
    return {
      endpoint,
      get isReached() {
        return handle.isReached;
      },
      reached: () => handle.reached(),
      release: () => handle.release(),
      settled: () => handle.settled(),
    };
  }

  holdAll(endpoint: HoldableEndpoint): ServiceHoldAll {
    if (this.activeStandingHold(endpoint) !== undefined || this.holds.some((state) => state.endpoint === endpoint && state.gate.value === undefined)) {
      throw new TestkitError(`holdAll('${endpoint}') would overlap a hold the test already placed on that endpoint; release it or let it be reached first`);
    }
    const standing: StandingHold = { endpoint, held: [], released: false };
    this.standingHolds.push(standing);
    return {
      endpoint,
      held: () => standing.held.map(({ request, gate }) => ({ request, outcome: outcomeOf(gate) })),
      release: () => releaseStanding(standing),
    };
  }

  feedback(): readonly FeedbackRecord[] {
    return this.feedbacks.map((feedback) => ({
      id: feedback.id,
      body: feedback.body,
      updates: [...feedback.updates],
      uploads: this.uploads
        .filter((upload) => upload.feedbackId === feedback.id)
        .map((upload) => ({ id: upload.id, method: upload.method, request: upload.request, bytes: upload.bytes, completion: upload.completion })),
    }));
  }

  requests(endpoint?: KimiEndpoint): readonly ServiceRequest[] {
    return this.log.requests(endpoint);
  }

  problems(): readonly string[] {
    return this.log.problems();
  }

  verify(): void {
    const problems = [...unusedReplies(this.titles.length, 'title')];
    problems.push(...unusedReplies(this.storageFailures.length, 'storage failure'));
    for (const [endpoint, queue] of this.accountReplies) problems.push(...unusedReplies(queue.length, endpoint));
    for (const config of this.configs) {
      if (config.requested === 0) problems.push(`the scripted ${config.endpoint} reply for ${JSON.stringify(config.name)} was never requested`);
    }
    for (const npsStatus of this.npsStatuses) {
      if (npsStatus.requested === 0) problems.push(`the scripted nps-submission-status reply for ${JSON.stringify(npsStatus.activityId)} was never requested`);
    }
    for (const marketplace of this.marketplaces) {
      if (marketplace.requested === 0) problems.push('a scripted plugin marketplace catalog was never requested');
    }
    for (const archive of this.archives.values()) {
      if (archive.downloaded === 0) problems.push(`the plugin archive ${JSON.stringify(archive.name)} was never downloaded`);
    }
    for (const state of this.holds) {
      const request = state.gate.value;
      if (request === undefined) problems.push(`a hold on the next ${state.endpoint} request was never reached`);
      else if (state.gate.pending) problems.push(`a hold on ${state.endpoint} request #${String(request.index)} was reached but never released`);
    }
    for (const grant of this.deviceGrants) {
      if (grant.state === 'approved' && !grant.cancelled) problems.push(`the sign-in with code ${grant.userCode} was approved, but the product never collected its token`);
    }
    this.log.verify('The fake Kimi services', problems);
  }

  async reset(): Promise<void> {
    for (const state of this.holds) state.gate.release();
    for (const standing of this.standingHolds) releaseStanding(standing);
    await Promise.all(this.heldRequests);
    this.log.clear();
    this.titles.length = 0;
    this.accountReplies.clear();
    this.storageFailures.length = 0;
    this.holds.length = 0;
    this.standingHolds.length = 0;
    this.feedbacks.length = 0;
    this.uploads.length = 0;
    this.configs.length = 0;
    this.npsStatuses.length = 0;
    this.marketplaces.length = 0;
    this.archives.clear();
    this.deviceGrants.length = 0;
    this.nextUploadMethod = 'PUT';
    this.tokens = this.signedInBefore();
    this.declining = false;
  }

  async close(): Promise<void> {
    for (const state of this.holds) state.gate.release();
    for (const standing of this.standingHolds) releaseStanding(standing);
    await this.endpoint?.close();
  }

  private async handle(incoming: IncomingRequest, sink: PlaybackSink): Promise<void> {
    const path = incoming.path.split('?')[0] ?? incoming.path;
    const request = this.record(incoming, path);
    const gate = this.holds.find((state) => state.endpoint === request.endpoint && state.gate.value === undefined)?.gate ?? this.standingGate(request);
    const answer = this.answer(request, incoming, path);
    if (gate === undefined) {
      await answer(sink);
      return;
    }
    gate.reach(request);
    const answered = gate.waitForRelease(sink.goneSignal).then(async () => {
      if (!sink.gone) await answer(sink);
    });
    this.heldRequests.add(answered);
    try {
      await answered;
    } finally {
      this.heldRequests.delete(answered);
    }
  }

  private activeStandingHold(endpoint: KimiEndpoint): StandingHold | undefined {
    return this.standingHolds.find((state) => state.endpoint === endpoint && !state.released);
  }

  private standingGate(request: ServiceRequest): HoldGate<ServiceRequest> | undefined {
    const standing = this.activeStandingHold(request.endpoint);
    if (standing === undefined) return undefined;
    const gate = new HoldGate<ServiceRequest>();
    standing.held.push({ request, gate });
    return gate;
  }

  private answer(request: ServiceRequest, incoming: IncomingRequest, path: string): Answer {
    if (request.endpoint === 'unknown') {
      this.log.problem(`unexpected request ${request.method} ${request.path}`);
      return (sink) => respond(sink, 404, { message: `the fake Kimi services have no endpoint ${request.method} ${path}` });
    }
    if (request.endpoint === 'storage') return (sink) => this.store(request, path, sink);
    if (request.endpoint === 'plugin-archive') return (sink) => this.serveArchive(request, path, sink);
    if (request.endpoint === 'device-authorization') return (sink) => this.authorizeDevice(request, path, sink);
    if (request.endpoint === 'sign-in-page') return (sink) => this.approveDevice(request, sink);
    if (request.endpoint === 'favicon') return (sink) => respond(sink, 404, { message: 'the fake Kimi services have no icon' });
    if (request.endpoint === 'token') return (sink) => this.grantToken(request, sink);
    if (request.endpoint === 'workspace-switch' || request.endpoint === 'refresh') {
      const reply = this.accountReplies.get(request.endpoint)?.shift();
      if (reply) return (sink) => answerAccount(sink, reply);
      if (request.endpoint === 'workspace-switch') {
        this.log.problem('unexpected workspace switch');
        return (sink) => respond(sink, 400, { error: 'unsupported_grant_type' });
      }
    }
    if (request.endpoint === 'refresh') return (sink) => this.refreshToken(request, sink);
    if (request.endpoint === 'model') return this.answerModel(request, incoming, path);
    const anonymous = request.authorization === undefined && (request.endpoint === 'client-configs' || request.endpoint === 'resource-configs');
    if (!anonymous && !this.accepts(request, path)) return (sink) => respond(sink, 401, { message: 'invalid access token' });
    const scripted = this.accountReplies.get(request.endpoint)?.shift();
    if (scripted) return (sink) => answerAccount(sink, scripted);
    const body = isRecord(request.json) ? request.json : {};
    switch (request.endpoint) {
      case 'title':
        return this.answerTitle(request, body);
      case 'feedback':
        return (sink) => {
          this.issuedFeedbacks += 1;
          const feedback = { id: this.issuedFeedbacks, body, updates: [] };
          this.feedbacks.push(feedback);
          respond(sink, 200, { feedback_id: feedback.id });
        };
      case 'feedback-update':
        return (sink) => {
          const feedback = this.ownedFeedback(body, sink);
          if (feedback === undefined) return;
          feedback.updates.push(body);
          respond(sink, 200, {});
        };
      case 'upload-url':
        return (sink) => {
          const feedback = this.ownedFeedback(body, sink);
          if (feedback === undefined) return;
          this.issuedUploads += 1;
          const upload: MutableUpload = { id: this.issuedUploads, feedbackId: feedback.id, method: this.nextUploadMethod, request: body };
          this.uploads.push(upload);
          const storage = this.options.storage;
          const url = `${storage?.origin ?? this.origin}/storage/${String(upload.id)}${storage?.query ?? ''}`;
          respond(sink, 200, {
            upload: {
              id: upload.id,
              parts: [{ part_number: 1, url, size: body['file_size'], method: upload.method }],
            },
          });
        };
      case 'upload-complete':
        return (sink) => this.completeUpload(body, sink);
      case 'client-configs':
      case 'resource-configs':
        return this.answerConfig(request, body);
      case 'nps-submission-status':
        return this.answerNpsSubmissionStatus(request);
      case 'plugin-marketplace':
        return this.answerMarketplace();
      case 'models':
        return (sink) => respond(sink, 200, { data: this.options.managedModels ?? ACCOUNT_MODELS });
      case 'search':
        return (sink) => respond(sink, 200, { search_results: this.options.searchResults });
      case 'fetch':
        return this.answerFetch(body);
      case 'user-info':
        return (sink) => respond(sink, 200, ACCOUNT_PROFILE);
      case 'workspaces':
        return (sink) => respond(sink, 200, ACCOUNT_WORKSPACES);
      case 'usages':
        return (sink) => respond(sink, 200, { usages: {} });
    }
  }

  private answerFetch(body: Readonly<Record<string, unknown>>): Answer {
    const url = body['url'];
    const pages = this.options.webPages ?? {};
    const page = typeof url === 'string' && Object.hasOwn(pages, url) ? pages[url] : undefined;
    if (page === undefined) {
      this.log.problem(`the product fetched ${JSON.stringify(url)}, which is not one of the webPages the test declared`);
      return (sink) => respond(sink, 404, { message: 'the fake Kimi services have no such page' });
    }
    return (sink) => {
      sink.head(200, { 'content-type': 'text/markdown; charset=utf-8' });
      sink.write(page);
      sink.end();
    };
  }

  private answerModel(request: ServiceRequest, incoming: IncomingRequest, path: string): Answer {
    const model = this.options.model;
    if (model === undefined) {
      this.log.problem(`request #${String(request.index)} to ${path} is a model call, but the fake Kimi services were started without a model to serve it`);
      return (sink) => respond(sink, 404, { message: 'the fake Kimi services serve no model' });
    }
    if (!this.accepts(request, path)) return (sink) => respond(sink, 401, MODEL_UNAUTHORIZED);
    return (sink) => model.serve(incoming, sink);
  }

  private accepts(request: ServiceRequest, path: string): boolean {
    const tokens = this.tokens;
    if (tokens === undefined) return true;
    const token = request.accessToken;
    if (tokens !== undefined && token === tokens.access && !tokens.expired) return true;
    if (token === undefined || !this.issuedAccessTokens.has(token)) this.log.problem(`request #${String(request.index)} to ${path} used the wrong access token`);
    return false;
  }

  private signedInBefore(): Tokens | undefined {
    const access = this.options.accessToken;
    if (access === undefined) return undefined;
    this.issuedTokens = Math.max(this.issuedTokens, 1);
    this.issuedAccessTokens.add(access);
    const refresh = this.options.refreshToken ?? SIGNED_IN_REFRESH_TOKEN;
    this.issuedRefreshTokens.add(refresh);
    return { access, refresh, expired: false };
  }

  private issueTokens(): Record<string, unknown> {
    this.issuedTokens += 1;
    const suffix = this.issuedTokens === 1 ? '' : `-${String(this.issuedTokens)}`;
    const firstGrant = this.options.accessToken === undefined ? 1 : 2;
    const next = this.issuedTokens === firstGrant ? this.options.nextTokens : undefined;
    const tokens = {
      access: next?.access ?? `${this.options.accessToken ?? SIGNED_IN_ACCESS_TOKEN}${suffix}`,
      refresh: next?.refresh ?? `${SIGNED_IN_REFRESH_TOKEN}${suffix}`,
      expired: false,
    };
    this.tokens = tokens;
    this.issuedAccessTokens.add(tokens.access);
    this.issuedRefreshTokens.add(tokens.refresh);
    return { access_token: tokens.access, refresh_token: tokens.refresh, expires_in: TOKEN_LIFETIME_SECONDS, scope: next?.scope ?? 'kimi-code', token_type: 'Bearer' };
  }

  private authorizeDevice(request: ServiceRequest, path: string, sink: PlaybackSink): void {
    if ((new URLSearchParams(request.body).get('client_id') ?? '') === '') {
      this.log.problem(`request #${String(request.index)} to device_authorization sent no client_id`);
      respond(sink, 400, { error: 'invalid_client', error_description: 'expected a client_id' });
      return;
    }
    this.issuedDeviceCodes += 1;
    const userCode = (this.issuedDeviceCodes === 1 ? this.options.deviceCode?.userCode : undefined) ?? `TESTKIT-${String(this.issuedDeviceCodes)}`;
    const page = `${this.origin}${path.slice(0, -DEVICE_AUTHORIZATION_PATH.length)}${SIGN_IN_PAGE_PATH}`;
    const grant: DeviceGrant = {
      userCode,
      deviceCode: `testkit-device-${String(this.issuedDeviceCodes)}`,
      verificationUrl: `${page}?user_code=${encodeURIComponent(userCode)}`,
      declines: this.declining,
      cancelled: false,
      state: 'pending',
    };
    this.declining = false;
    this.deviceGrants.push(grant);
    respond(sink, 200, {
      user_code: grant.userCode,
      device_code: grant.deviceCode,
      ...(this.options.deviceCode?.omitOptionalFields ? {} : { verification_uri: page, expires_in: DEVICE_CODE_LIFETIME_SECONDS }),
      verification_uri_complete: grant.verificationUrl,
      interval: this.options.deviceCode?.interval ?? 1,
    });
  }

  private approveDevice(request: ServiceRequest, sink: PlaybackSink): void {
    const userCode = new URL(request.path, this.origin).searchParams.get('user_code');
    const grant = this.deviceGrants.find((candidate) => candidate.userCode === userCode);
    if (grant === undefined) {
      this.log.problem(`the sign-in page was opened for user code ${JSON.stringify(userCode)}, which no device authorization handed out`);
      respondPage(sink, 404, 'Unknown sign-in code');
      return;
    }
    if (grant.state === 'pending') grant.state = grant.declines ? 'denied' : 'approved';
    respondPage(sink, 200, grant.state === 'denied' ? 'Sign-in declined' : 'Signed in to Kimi Code');
  }

  private grantToken(request: ServiceRequest, sink: PlaybackSink): void {
    const form = new URLSearchParams(request.body);
    const grantType = form.get('grant_type');
    if (grantType !== DEVICE_CODE_GRANT) {
      this.log.problem(`request #${String(request.index)} to the token endpoint asked for grant ${JSON.stringify(grantType)}; the fake Kimi services only sign in with a device code`);
      respond(sink, 400, { error: 'unsupported_grant_type' });
      return;
    }
    const deviceCode = form.get('device_code');
    const grant = this.deviceGrants.find((candidate) => candidate.deviceCode === deviceCode);
    if (grant === undefined || grant.state === 'signed-in') {
      const why = grant === undefined ? 'no device authorization handed out' : 'was already exchanged for a token';
      this.log.problem(`request #${String(request.index)} polled for device code ${JSON.stringify(deviceCode)}, which ${why}`);
      respond(sink, 400, { error: 'invalid_grant' });
      return;
    }
    if (grant.cancelled) {
      this.log.problem(`request #${String(request.index)} polled for device code ${JSON.stringify(deviceCode)}, whose sign-in the product had cancelled; the user approved it in the browser afterwards, and the product must not sign in with it`);
      respond(sink, 400, { error: 'access_denied', error_description: 'the product cancelled this sign-in' });
      return;
    }
    if (grant.state === 'pending') {
      respond(sink, 400, { error: 'authorization_pending', error_description: 'the sign-in page has not been opened yet' });
      return;
    }
    if (grant.state === 'denied') {
      respond(sink, 400, { error: 'access_denied', error_description: 'The user declined the sign-in.' });
      return;
    }
    grant.state = 'signed-in';
    respond(sink, 200, this.issueTokens());
  }

  private refreshToken(request: ServiceRequest, sink: PlaybackSink): void {
    const refresh = new URLSearchParams(request.body).get('refresh_token') ?? '';
    if (this.tokens !== undefined && refresh === this.tokens.refresh) {
      respond(sink, 200, this.issueTokens());
      return;
    }
    if (!this.issuedRefreshTokens.has(refresh)) this.log.problem(`request #${String(request.index)} refreshed with ${JSON.stringify(refresh)}, a refresh token the fake Kimi services never handed out`);
    respond(sink, 401, { error: 'invalid_grant', error_description: 'The refresh token is not the one the account issued last.' });
  }

  private answerMarketplace(): (sink: PlaybackSink) => void {
    const marketplace = this.marketplaces.at(-1);
    if (marketplace === undefined) return (sink) => respond(sink, 404, { message: 'the fake Kimi services publish no plugin marketplace catalog' });
    marketplace.requested += 1;
    const reply = marketplace.reply;
    return isServiceFailure(reply)
      ? (sink) => respond(sink, reply.status, { message: reply.message })
      : (sink) => respond(sink, 200, reply);
  }

  private answerNpsSubmissionStatus(request: ServiceRequest): (sink: PlaybackSink) => void {
    const activityId = new URL(request.path, this.origin).searchParams.get('activity_id') ?? '';
    if (activityId.length === 0) {
      this.log.problem(`request #${String(request.index)} to nps-submission-status sent no activity_id`);
      return (sink) => respond(sink, 400, { message: 'expected query parameter activity_id' });
    }
    const scripted = this.npsStatuses.findLast((candidate) => candidate.activityId === activityId);
    if (scripted === undefined) {
      return (sink) => respond(sink, 404, { message: `no NPS submission status for ${activityId}` });
    }
    scripted.requested += 1;
    const reply = scripted.reply;
    return isServiceFailure(reply)
      ? (sink) => respond(sink, reply.status, { message: reply.message })
      : (sink) => respond(sink, 200, { activity_id: activityId, submitted: reply.submitted });
  }

  private serveArchive(request: ServiceRequest, path: string, sink: PlaybackSink): void {
    const archive = this.archives.get(path);
    if (archive === undefined) {
      this.log.problem(`plugin archive request ${request.method} ${path} names no archive the test published`);
      respond(sink, 404, { message: 'unknown plugin archive' });
      return;
    }
    if (request.authorization !== undefined && !this.accepts(request, path)) {
      respond(sink, 401, { message: 'invalid access token' });
      return;
    }
    if (archive.requireToken && request.authorization === undefined) {
      respond(sink, 401, { message: 'sign in to download this plugin' });
      return;
    }
    archive.downloaded += 1;
    sink.head(200, { 'content-type': 'application/zip', 'content-length': String(archive.bytes.length) });
    sink.write(archive.bytes);
    sink.end();
  }

  private answerConfig(request: ServiceRequest, body: Record<string, unknown>): (sink: PlaybackSink) => void {
    const names = body['names'];
    if (Array.isArray(names)) {
      if (names.length === 0 || names.some((entry) => typeof entry !== 'string')) {
        this.log.problem(`request #${String(request.index)} to ${request.endpoint} sent invalid config names`);
        return (sink) => respond(sink, 400, { message: 'expected non-empty string config names' });
      }
      const configs: Record<string, unknown> = {};
      for (const name of names as string[]) {
        const config = this.configs.findLast((candidate) => candidate.endpoint === request.endpoint && candidate.name === name);
        if (config === undefined) {
          configs[name] = this.standingConfig(request.endpoint, name) ?? null;
          continue;
        }
        config.requested += 1;
        const reply = config.reply;
        if (isServiceFailure(reply)) {
          return (sink) => respond(sink, reply.status, { message: reply.message });
        }
        configs[name] = reply;
      }
      return (sink) => respond(sink, 200, configs);
    }
    const name = body['name'];
    if (typeof name !== 'string') {
      this.log.problem(`request #${String(request.index)} to ${request.endpoint} did not name a config`);
      return (sink) => respond(sink, 400, { message: 'expected a config name' });
    }
    const config = this.configs.findLast((candidate) => candidate.endpoint === request.endpoint && candidate.name === name);
    if (config === undefined) {
      const standing = this.standingConfig(request.endpoint, name);
      return standing === undefined
        ? (sink) => respond(sink, 404, { message: `no config named ${name}` })
        : (sink) => respond(sink, 200, { name, config: standing });
    }
    config.requested += 1;
    const reply = config.reply;
    return isServiceFailure(reply)
      ? (sink) => respond(sink, reply.status, { message: reply.message })
      : (sink) => respond(sink, 200, { name, config: reply });
  }

  private standingConfig(endpoint: KimiEndpoint, name: string): unknown {
    return this.options.configs?.[endpoint === 'client-configs' ? 'client' : 'resource'][name];
  }

  private answerTitle(request: ServiceRequest, body: Record<string, unknown>): (sink: PlaybackSink) => void {
    const params = isRecord(body['params']) ? body['params'] : {};
    if (body['method'] !== 'chat_title' || typeof params['chat_content'] !== 'string') {
      this.log.problem(`request #${String(request.index)} to the tools endpoint is not a chat_title call with chat_content`);
      return (sink) => respond(sink, 400, { message: 'expected method chat_title with params.chat_content' });
    }
    const reply = this.titles.shift();
    if (reply === undefined) {
      this.log.problem(`request #${String(request.index)} asked for a session title, but no title was scripted`);
      return (sink) => respond(sink, 500, { message: 'no scripted title' });
    }
    return typeof reply === 'string'
      ? (sink) => respond(sink, 200, { title: reply })
      : (sink) => respond(sink, reply.status, { message: reply.message });
  }

  private completeUpload(body: Record<string, unknown>, sink: PlaybackSink): void {
    const upload = this.uploads.find((candidate) => candidate.id === body['upload_id']);
    if (upload === undefined) {
      this.log.problem(`upload_complete names upload ${String(body['upload_id'])}, which no upload_url request created`);
      respond(sink, 409, { message: 'unknown upload' });
      return;
    }
    const etags = Array.isArray(body['parts']) ? body['parts'].map((part: unknown) => (isRecord(part) ? part['etag'] : undefined)) : [];
    if (upload.bytes === undefined) this.log.problem(`upload ${String(upload.id)} was completed before its bytes reached storage`);
    else if (etags.length !== 1 || etags[0] !== etagOf(upload)) this.log.problem(`upload_complete for upload ${String(upload.id)} sent etags ${JSON.stringify(etags)}, expected [${JSON.stringify(etagOf(upload))}]`);
    upload.completion = body;
    respond(sink, 200, {});
  }

  private store(request: ServiceRequest, path: string, sink: PlaybackSink): void {
    const upload = this.uploads.find((candidate) => `/storage/${String(candidate.id)}` === path);
    if (upload === undefined) {
      this.log.problem(`storage request ${request.method} ${path} does not match an upload URL`);
      respond(sink, 404, { message: 'unknown upload' });
      return;
    }
    if (request.authorization !== undefined) {
      this.log.problem(`storage request for upload ${String(upload.id)} carried an Authorization header; signed URLs take none`);
      respond(sink, 403, { message: 'signed URLs take no Authorization header' });
      return;
    }
    if (request.method !== upload.method) {
      this.log.problem(`storage request for upload ${String(upload.id)} used ${request.method}, but the upload URL was signed for ${upload.method}`);
      respond(sink, 405, { message: `expected ${upload.method}` });
      return;
    }
    const failure = this.storageFailures.shift();
    if (failure) {
      sink.head(failure.status, { 'content-type': 'text/plain' });
      sink.write(failure.message);
      sink.end();
      return;
    }
    upload.bytes = request.bytes;
    sink.head(200, this.options.storage?.omitEtag ? {} : { etag: etagOf(upload) });
    sink.end();
  }

  private ownedFeedback(body: Record<string, unknown>, sink: PlaybackSink): MutableFeedback | undefined {
    const feedback = this.feedbacks.find((candidate) => candidate.id === Number(body['feedback_id']));
    if (feedback === undefined) respond(sink, 409, { message: 'not owned or expired' });
    return feedback;
  }

  private record(incoming: IncomingRequest, path: string): ServiceRequest {
    let json: unknown;
    try {
      json = incoming.body === '' ? undefined : JSON.parse(incoming.body);
    } catch {
      json = undefined;
    }
    const authorization = incoming.headers['authorization'];
    const accessToken = authorization === undefined ? incoming.headers['x-api-key'] : BEARER.exec(authorization)?.[1];
    const request: ServiceRequest = {
      index: this.log.size,
      endpoint: this.endpointOf(incoming.method, path, incoming.body),
      method: incoming.method,
      path: incoming.path,
      headers: incoming.headers,
      ...(authorization === undefined ? {} : { authorization }),
      ...(accessToken === undefined ? {} : { accessToken }),
      body: incoming.body,
      bytes: incoming.bytes,
      json,
    };
    this.log.add(request);
    return request;
  }

  private endpointOf(method: string, path: string, body: string): KimiEndpoint {
    if (/\/storage\/\d+$/.test(path)) return 'storage';
    if (method === 'GET' && path.startsWith(PLUGIN_ARCHIVE_PREFIX)) return 'plugin-archive';
    if (method === 'GET' && path.endsWith('/plugins/marketplace')) return 'plugin-marketplace';
    if (method === 'GET' && path.endsWith(SIGN_IN_PAGE_PATH)) return 'sign-in-page';
    if (method === 'GET' && path === '/favicon.ico') return 'favicon';
    if (method === 'GET' && path.endsWith('/models')) return 'models';
    if (method === 'GET' && path.endsWith('/me')) return 'user-info';
    if (method === 'GET' && path.endsWith('/workspaces')) return 'workspaces';
    if (method === 'GET' && path.endsWith('/usages')) return 'usages';
    if (method === 'GET' && path.endsWith('/nps/submission_status')) return 'nps-submission-status';
    if (method !== 'POST') return 'unknown';
    if (path.endsWith(DEVICE_AUTHORIZATION_PATH)) return 'device-authorization';
    if (path.endsWith(TOKEN_PATH)) {
      const grant = new URLSearchParams(body).get('grant_type');
      if (grant === 'urn:kimi:params:oauth:grant-type:workspace_switch') return 'workspace-switch';
      return grant === REFRESH_TOKEN_GRANT ? 'refresh' : 'token';
    }
    if (this.options.searchResults !== undefined && path.endsWith('/search')) return 'search';
    if (this.options.webPages !== undefined && path.endsWith('/fetch')) return 'fetch';
    if (path.endsWith('/tools')) return 'title';
    if (path.endsWith('/feedback')) return 'feedback';
    if (path.endsWith('/feedback/update')) return 'feedback-update';
    if (path.endsWith('/feedback/upload_url')) return 'upload-url';
    if (path.endsWith('/feedback/upload_complete')) return 'upload-complete';
    if (path.endsWith('/client_configs/batch')) return 'client-configs';
    if (path.endsWith('/client_configs')) return 'client-configs';
    if (path.endsWith('/resource_configs')) return 'resource-configs';
    if (codecForPath(path) !== undefined) return 'model';
    return 'unknown';
  }
}

function etagOf(upload: MutableUpload): string {
  return `"testkit-etag-${String(upload.id)}"`;
}

function answerAccount(sink: PlaybackSink, reply: AccountReply): void {
  if ('disconnect' in reply) return sink.resetConnection();
  if ('body' in reply) return respond(sink, reply.status, reply.body);
  sink.head(reply.status, { 'content-type': 'text/plain;charset=UTF-8' });
  sink.write(reply.text);
  sink.end();
}

function respondPage(sink: PlaybackSink, status: number, title: string): void {
  sink.head(status, { 'content-type': 'text/html; charset=utf-8' });
  sink.write(`<!doctype html><title>${title}</title><h1>${title}</h1>`);
  sink.end();
}

export function respond(sink: PlaybackSink, status: number, body: unknown): void {
  sink.head(status, { 'content-type': 'application/json' });
  sink.write(JSON.stringify(body));
  sink.end();
}

export function isServiceFailure(value: unknown): value is ServiceFailure {
  return isRecord(value) && value['kind'] === 'failure' && typeof value['status'] === 'number' && typeof value['message'] === 'string';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function outcomeOf(gate: HoldGate<ServiceRequest>): HoldOutcome | undefined {
  if (gate.pending) return undefined;
  return gate.wasAbandoned ? 'abandoned' : 'released';
}

function releaseStanding(standing: StandingHold): void {
  standing.released = true;
  for (const { gate } of standing.held) gate.release();
}
