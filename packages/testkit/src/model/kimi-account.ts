import { TestkitError } from '#/errors';
import type { FakeModel } from '#/model/fake-model';
import { serveHttp, type HttpEndpoint } from '#/model/http-transport';
import type { PlaybackSink } from '#/model/playback';
import { FAKE_PROVIDER_DEFAULTS } from '#/model/provider-config';
import { codecForPath } from '#/model/protocols/registry';
import type { IncomingRequest } from '#/model/transport';
import { RequestLog } from '#/services/request-log';

const API_PREFIX = '/coding/v1';
const VERIFICATION_PAGE = '/device';
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const ACCESS_TOKEN_SECONDS = 3600;
const DEVICE_CODE_SECONDS = 900;
const POLL_INTERVAL_SECONDS = 1;
const MEMBER_LEVEL = 30;
const DEFAULT_NICKNAME = 'Testkit User';
const UNAUTHORIZED = { error: { message: 'The access token is missing, expired or was never issued.', type: 'invalid_authentication_error' } };

export type AccountEndpoint =
  | 'device-authorization'
  | 'device-token'
  | 'refresh'
  | 'verification-page'
  | 'models'
  | 'me'
  | 'workspaces'
  | 'usages'
  | 'client-config'
  | 'title'
  | 'model'
  | 'unknown';

export interface AccountRequest {
  readonly index: number;
  readonly endpoint: AccountEndpoint;
  readonly method: string;
  readonly path: string;
  readonly accessToken?: string;
  readonly accepted: boolean;
}

export type AccountLoginState = 'pending' | 'approved' | 'denied' | 'signed-in';

export interface AccountLogin {
  readonly userCode: string;
  readonly verificationUrl: string;
  readonly state: AccountLoginState;
  readonly accessToken?: string;
}

export interface KimiAccountOptions {
  readonly modelName?: string;
  readonly displayName?: string;
  readonly maxContextSize?: number;
  readonly nickname?: string;
}

export interface KimiAccount {
  readonly oauthHost: string;
  readonly baseUrl: string;
  readonly modelName: string;
  readonly nickname: string;
  readonly accessToken: string | undefined;
  logins(): readonly AccountLogin[];
  approve(userCode?: string): AccountLogin;
  deny(userCode?: string): AccountLogin;
  declineNext(): void;
  expireAccessToken(): void;
  requests(endpoint?: AccountEndpoint): readonly AccountRequest[];
  problems(): readonly string[];
  verify(): void;
  close(): Promise<void>;
}

export async function startKimiAccount(model: FakeModel, options: KimiAccountOptions = {}): Promise<KimiAccount> {
  const account = new KimiAccountImpl(model, options);
  await account.listen();
  return account;
}

interface MutableLogin {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUrl: string;
  state: AccountLoginState;
  accessToken?: string;
}

interface Tokens {
  readonly access: string;
  readonly refresh: string;
  expired: boolean;
}

class KimiAccountImpl implements KimiAccount {
  readonly modelName: string;
  readonly nickname: string;
  private endpoint: HttpEndpoint | undefined;
  private readonly log = new RequestLog<AccountEndpoint, AccountRequest>();
  private readonly loginRecords: MutableLogin[] = [];
  private current: Tokens | undefined;
  private issued = 0;
  private declining = false;

  constructor(
    private readonly model: FakeModel,
    private readonly options: KimiAccountOptions,
  ) {
    this.modelName = options.modelName ?? FAKE_PROVIDER_DEFAULTS.modelName;
    this.nickname = options.nickname ?? DEFAULT_NICKNAME;
  }

  get oauthHost(): string {
    if (this.endpoint === undefined) throw new TestkitError('The fake Kimi account is not listening; start it with startKimiAccount()');
    return this.endpoint.origin;
  }

  get baseUrl(): string {
    return `${this.oauthHost}${API_PREFIX}`;
  }

  get accessToken(): string | undefined {
    return this.current?.access;
  }

  async listen(): Promise<void> {
    this.endpoint ??= await serveHttp((incoming, sink) => this.handle(incoming, sink));
  }

  logins(): readonly AccountLogin[] {
    return this.loginRecords.map((login) => ({
      userCode: login.userCode,
      verificationUrl: login.verificationUrl,
      state: login.state,
      ...(login.accessToken === undefined ? {} : { accessToken: login.accessToken }),
    }));
  }

  approve(userCode?: string): AccountLogin {
    return this.settle(userCode, 'approved');
  }

  deny(userCode?: string): AccountLogin {
    return this.settle(userCode, 'denied');
  }

  declineNext(): void {
    this.declining = true;
  }

  expireAccessToken(): void {
    if (this.current === undefined) throw new TestkitError('expireAccessToken() needs a signed-in product, but the fake Kimi account has issued no token yet');
    this.current.expired = true;
  }

  requests(endpoint?: AccountEndpoint): readonly AccountRequest[] {
    return this.log.requests(endpoint);
  }

  problems(): readonly string[] {
    return this.log.problems();
  }

  verify(): void {
    const unfinished = this.loginRecords.filter((login) => login.state === 'approved').map((login) => `the sign-in with code ${login.userCode} was approved, but the product never collected its token`);
    this.log.verify('The fake Kimi account', unfinished);
  }

  async close(): Promise<void> {
    await this.endpoint?.close();
  }

  private settle(userCode: string | undefined, state: 'approved' | 'denied'): AccountLogin {
    const pending = this.loginRecords.filter((login) => login.state === 'pending' && (userCode === undefined || login.userCode === userCode));
    if (pending.length !== 1) {
      const known = this.loginRecords.map((login) => `${login.userCode} (${login.state})`).join(', ') || 'none';
      const wanted = userCode === undefined ? 'exactly one pending sign-in' : `a pending sign-in with code ${userCode}`;
      throw new TestkitError(`The fake Kimi account cannot ${state === 'approved' ? 'approve' : 'deny'}: it needs ${wanted}. Sign-ins so far: ${known}`);
    }
    const login = pending[0] as MutableLogin;
    login.state = state;
    return this.logins()[this.loginRecords.indexOf(login)] as AccountLogin;
  }

  private async handle(incoming: IncomingRequest, sink: PlaybackSink): Promise<void> {
    const path = incoming.path.split('?')[0] ?? incoming.path;
    const endpoint = endpointOf(incoming, path);
    const accessToken = bearerOf(incoming);
    const accepted = !needsToken(endpoint) || this.accepts(accessToken);
    this.log.add({ index: this.log.size, endpoint, method: incoming.method, path: incoming.path, ...(accessToken === undefined ? {} : { accessToken }), accepted });
    if (needsToken(endpoint) && !accepted) {
      respond(sink, 401, UNAUTHORIZED);
      return;
    }
    switch (endpoint) {
      case 'device-authorization':
        this.authorizeDevice(incoming, sink);
        return;
      case 'device-token':
      case 'refresh':
        this.grant(endpoint, formOf(incoming), sink);
        return;
      case 'verification-page':
        sink.head(200, { 'content-type': 'text/html; charset=utf-8' });
        sink.write('<!doctype html><title>Kimi account (testkit)</title><p>The test approves this sign-in; nothing to do here.</p>');
        sink.end();
        return;
      case 'models':
        respond(sink, 200, {
          data: [
            {
              id: this.modelName,
              display_name: this.options.displayName ?? this.modelName,
              limit: { context: this.options.maxContextSize ?? FAKE_PROVIDER_DEFAULTS.maxContextSize },
            },
          ],
        });
        return;
      case 'me':
        respond(sink, 200, { user_id: 'testkit-user', nickname: this.nickname, user_level: MEMBER_LEVEL });
        return;
      case 'workspaces':
        respond(sink, 200, { workspaces: [{ type: 'personal', current: true, roles: [], user: { nickname: this.nickname } }] });
        return;
      case 'usages':
        respond(sink, 200, { usages: {} });
        return;
      case 'client-config':
      case 'title':
        respond(sink, 404, { message: 'the fake Kimi account offers no remote configs or titles' });
        return;
      case 'model':
        await this.model.serve(incoming, sink);
        return;
      case 'unknown':
        this.log.problem(`unexpected request ${incoming.method} ${incoming.path}`);
        respond(sink, 404, { message: `the fake Kimi account has no endpoint ${incoming.method} ${path}` });
    }
  }

  private accepts(accessToken: string | undefined): boolean {
    return accessToken !== undefined && this.current !== undefined && !this.current.expired && accessToken === this.current.access;
  }

  private authorizeDevice(incoming: IncomingRequest, sink: PlaybackSink): void {
    const form = formOf(incoming);
    if ((form.get('client_id') ?? '') === '') {
      this.log.problem('a device authorization request named no client_id');
      respond(sink, 400, { error: 'invalid_client', error_description: 'client_id is required' });
      return;
    }
    const number = this.loginRecords.length + 1;
    const userCode = `TKIT-${String(number).padStart(4, '0')}`;
    const verificationUrl = `${this.oauthHost}${VERIFICATION_PAGE}?user_code=${userCode}`;
    const login: MutableLogin = { deviceCode: `testkit-device-${String(number)}`, userCode, verificationUrl, state: this.declining ? 'denied' : 'pending' };
    this.declining = false;
    this.loginRecords.push(login);
    respond(sink, 200, {
      device_code: login.deviceCode,
      user_code: userCode,
      verification_uri: `${this.oauthHost}${VERIFICATION_PAGE}`,
      verification_uri_complete: verificationUrl,
      expires_in: DEVICE_CODE_SECONDS,
      interval: POLL_INTERVAL_SECONDS,
    });
  }

  private grant(endpoint: 'device-token' | 'refresh', form: URLSearchParams, sink: PlaybackSink): void {
    if ((form.get('client_id') ?? '') === '') {
      this.log.problem(`a ${endpoint} request named no client_id`);
      respond(sink, 400, { error: 'invalid_client', error_description: 'client_id is required' });
      return;
    }
    if (endpoint === 'refresh') {
      if (this.current === undefined || form.get('refresh_token') !== this.current.refresh) {
        respond(sink, 401, { error: 'invalid_grant', error_description: 'The refresh token is not the one the account issued last.' });
        return;
      }
      respond(sink, 200, this.issue());
      return;
    }
    const login = this.loginRecords.find((candidate) => candidate.deviceCode === form.get('device_code'));
    if (login === undefined) {
      this.log.problem(`a device token request named the unknown device code ${JSON.stringify(form.get('device_code'))}`);
      respond(sink, 400, { error: 'invalid_grant', error_description: 'unknown device code' });
      return;
    }
    if (login.state === 'pending') {
      respond(sink, 400, { error: 'authorization_pending', error_description: 'The user has not approved the sign-in yet.' });
      return;
    }
    if (login.state === 'denied') {
      respond(sink, 400, { error: 'access_denied', error_description: 'The user declined the sign-in.' });
      return;
    }
    if (login.state === 'signed-in') {
      this.log.problem(`the product polled for the token of sign-in ${login.userCode} again after it had collected it`);
      respond(sink, 400, { error: 'invalid_grant', error_description: 'This device code was already used.' });
      return;
    }
    const tokens = this.issue();
    login.state = 'signed-in';
    login.accessToken = tokens['access_token'] as string;
    respond(sink, 200, tokens);
  }

  private issue(): Record<string, unknown> {
    this.issued += 1;
    this.current = { access: `testkit-access-${String(this.issued)}`, refresh: `testkit-refresh-${String(this.issued)}`, expired: false };
    return { access_token: this.current.access, refresh_token: this.current.refresh, expires_in: ACCESS_TOKEN_SECONDS, scope: 'kimi-code', token_type: 'Bearer' };
  }
}

function endpointOf(incoming: IncomingRequest, path: string): AccountEndpoint {
  const method = incoming.method;
  if (method === 'POST' && path === '/api/oauth/device_authorization') return 'device-authorization';
  if (method === 'POST' && path === '/api/oauth/token') {
    const grant = formOf(incoming).get('grant_type');
    if (grant === DEVICE_CODE_GRANT) return 'device-token';
    if (grant === 'refresh_token') return 'refresh';
    return 'unknown';
  }
  if (method === 'GET' && path === VERIFICATION_PAGE) return 'verification-page';
  if (!path.startsWith(`${API_PREFIX}/`)) return 'unknown';
  const rest = path.slice(API_PREFIX.length);
  if (method === 'GET' && rest === '/models') return 'models';
  if (method === 'GET' && rest === '/me') return 'me';
  if (method === 'GET' && rest === '/workspaces') return 'workspaces';
  if (method === 'GET' && rest === '/usages') return 'usages';
  if (method === 'POST' && (rest === '/client_configs' || rest === '/resource_configs')) return 'client-config';
  if (method === 'POST' && rest === '/tools') return 'title';
  if (method === 'POST' && codecForPath(path) !== undefined) return 'model';
  return 'unknown';
}

function needsToken(endpoint: AccountEndpoint): boolean {
  return endpoint === 'models' || endpoint === 'me' || endpoint === 'workspaces' || endpoint === 'usages' || endpoint === 'model';
}

function bearerOf(incoming: IncomingRequest): string | undefined {
  const header = incoming.headers['authorization'] ?? incoming.headers['x-api-key'];
  if (header === undefined) return undefined;
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : header;
}

function formOf(incoming: IncomingRequest): URLSearchParams {
  return new URLSearchParams(incoming.body);
}

function respond(sink: PlaybackSink, status: number, body: unknown): void {
  sink.head(status, { 'content-type': 'application/json' });
  sink.write(JSON.stringify(body));
  sink.end();
}
