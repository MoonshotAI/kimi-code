import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

import { WebSocketServer, type RawData, type WebSocket } from 'ws';

import { TestkitError } from '#/errors';
import type { ServiceFailure } from '#/services/kimi-services';

const BEARER_PROTOCOL_PREFIX = 'kimi-code.bearer.';
const SESSION_COOKIE = 'rc_session';
const DEVICE_PATH = /\/v1\/remote\/devices\/([^/]+)(\/deactivate)?$/;

export type RelayEndpoint = 'exchange' | 'list-devices' | 'rename-device' | 'deactivate-device' | 'delete-device' | 'unknown';

export interface RelayRequest {
  readonly index: number;
  readonly endpoint: RelayEndpoint;
  readonly method: string;
  readonly path: string;
  readonly pathname: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly cookie?: string;
  readonly deviceId?: string;
  readonly body: string;
  readonly json: unknown;
}

export interface RelayDevice {
  readonly device_id: string;
  readonly alias: string;
  readonly status: 'online' | 'offline';
  readonly platform: string;
  readonly client_version: string;
  readonly local_base_url: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly last_remote_access_at: string;
}

export interface RegistrationRejection {
  readonly kind: 'register_nak';
  readonly code: string;
  readonly message: string;
}

export type RegistrationReply = 'ack' | RegistrationRejection;

export type ExchangeReply = 'ok' | ServiceFailure;

export interface RelayRegistration {
  readonly index: number;
  readonly deviceId: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly token?: string;
  readonly reply?: RegistrationReply;
}

export interface RelayHold {
  readonly isReached: boolean;
  reached(): Promise<RelayRegistration>;
  release(): void;
}

export interface RemoteControlRelayOptions {
  readonly refreshToken?: string;
}

export interface RemoteControlRelay {
  readonly origin: string;
  listen(): Promise<string>;
  devices(devices: readonly RelayDevice[], options?: { readonly maxDevices?: number }): void;
  exchange(...replies: readonly ExchangeReply[]): void;
  register(...replies: readonly RegistrationReply[]): void;
  holdNextRegistration(): RelayHold;
  forward(rawHttpRequest: string): Promise<string>;
  disconnect(reason?: string): void;
  registrations(): readonly RelayRegistration[];
  tunnels(): readonly string[];
  requests(endpoint?: RelayEndpoint): readonly RelayRequest[];
  problems(): readonly string[];
  verify(): void;
  close(): Promise<void>;
}

export function registrationRejected(code: string, message = `testkit relay rejected the registration (${code})`): RegistrationRejection {
  return { kind: 'register_nak', code, message };
}

export function createRemoteControlRelay(options: RemoteControlRelayOptions = {}): RemoteControlRelay {
  return new RemoteControlRelayImpl(options);
}

export async function startRemoteControlRelay(options: RemoteControlRelayOptions = {}): Promise<RemoteControlRelay> {
  const relay = createRemoteControlRelay(options);
  await relay.listen();
  return relay;
}

interface HoldState {
  registration?: RelayRegistration;
  owner?: Management;
  released: boolean;
  abandoned: boolean;
  readonly reachedListeners: Array<(registration: RelayRegistration) => void>;
  readonly releaseListeners: Array<() => void>;
}

interface Management {
  readonly socket: WebSocket;
  readonly token?: string;
  deviceId?: string;
}

interface Tunnel {
  readonly socket: WebSocket;
  readonly deviceId: string;
}

class RemoteControlRelayImpl implements RemoteControlRelay {
  private readonly server = createServer((request, response) => {
    void this.handleHttp(request, response);
  });
  private readonly sockets = new WebSocketServer({ noServer: true });
  private listening: Promise<string> | undefined;
  private port: number | undefined;
  private readonly records: RelayRequest[] = [];
  private readonly recordedProblems: string[] = [];
  private readonly registered: RelayRegistration[] = [];
  private readonly exchangeReplies: ExchangeReply[] = [];
  private readonly registrationReplies: RegistrationReply[] = [];
  private readonly holds: HoldState[] = [];
  private readonly managements: Management[] = [];
  private readonly httpTunnels: Tunnel[] = [];
  private readonly sessions = new Set<string>();
  private listed: { devices: readonly RelayDevice[]; maxDevices?: number } = { devices: [] };
  private nextRequestId = 1;

  constructor(private readonly options: RemoteControlRelayOptions) {
    this.server.on('upgrade', (request, socket, head) => this.handleUpgrade(request, socket, head));
  }

  get origin(): string {
    if (this.port === undefined) throw new TestkitError('the fake Remote Control relay is not listening yet; await listen() first');
    return `http://127.0.0.1:${String(this.port)}`;
  }

  listen(): Promise<string> {
    this.listening ??= new Promise<string>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', reject);
        this.port = (this.server.address() as AddressInfo).port;
        resolve(this.origin);
      });
    });
    return this.listening;
  }

  devices(devices: readonly RelayDevice[], options: { readonly maxDevices?: number } = {}): void {
    this.listed = { devices: [...devices], ...(options.maxDevices === undefined ? {} : { maxDevices: options.maxDevices }) };
  }

  exchange(...replies: readonly ExchangeReply[]): void {
    this.exchangeReplies.push(...replies);
  }

  register(...replies: readonly RegistrationReply[]): void {
    this.registrationReplies.push(...replies);
  }

  holdNextRegistration(): RelayHold {
    const state: HoldState = { released: false, abandoned: false, reachedListeners: [], releaseListeners: [] };
    this.holds.push(state);
    return {
      get isReached() {
        return state.registration !== undefined;
      },
      reached: () =>
        state.registration === undefined
          ? new Promise<RelayRegistration>((resolve) => state.reachedListeners.push(resolve))
          : Promise.resolve(state.registration),
      release: () => release(state),
    };
  }

  forward(rawHttpRequest: string): Promise<string> {
    const tunnel = this.httpTunnels.findLast((candidate) => candidate.socket.readyState === candidate.socket.OPEN);
    if (tunnel === undefined) return Promise.reject(new TestkitError('the fake Remote Control relay has no open HTTP tunnel to forward through'));
    const requestId = `testkit-request-${String(this.nextRequestId++)}`;
    return new Promise<string>((resolve, reject) => {
      const parts: Buffer[] = [];
      const onMessage = (data: RawData): void => {
        const frame = parseFrame(data);
        if (frame?.['request_id'] !== requestId) return;
        if (typeof frame['body_base64'] === 'string') parts.push(Buffer.from(frame['body_base64'], 'base64'));
        if (frame['is_last'] !== true) return;
        cleanup();
        resolve(Buffer.concat(parts).toString('utf8'));
      };
      const onClose = (): void => {
        cleanup();
        reject(new TestkitError(`the HTTP tunnel closed before answering ${requestId}`));
      };
      const cleanup = (): void => {
        tunnel.socket.off('message', onMessage);
        tunnel.socket.off('close', onClose);
      };
      tunnel.socket.on('message', onMessage);
      tunnel.socket.once('close', onClose);
      tunnel.socket.send(JSON.stringify({ request_id: requestId, type: 'request', is_last: true, body_base64: Buffer.from(rawHttpRequest).toString('base64') }));
    });
  }

  disconnect(reason = 'user_requested'): void {
    const management = this.managements.findLast((candidate) => candidate.deviceId !== undefined && candidate.socket.readyState === candidate.socket.OPEN);
    if (management === undefined) throw new TestkitError('the fake Remote Control relay has no registered management connection to disconnect');
    management.socket.send(JSON.stringify({ type: 'disconnect', payload: { reason } }));
  }

  registrations(): readonly RelayRegistration[] {
    return [...this.registered];
  }

  tunnels(): readonly string[] {
    return this.httpTunnels.map((tunnel) => tunnel.deviceId);
  }

  requests(endpoint?: RelayEndpoint): readonly RelayRequest[] {
    return endpoint === undefined ? [...this.records] : this.records.filter((record) => record.endpoint === endpoint);
  }

  problems(): readonly string[] {
    return [...this.recordedProblems];
  }

  verify(): void {
    const problems = [...this.recordedProblems];
    if (this.exchangeReplies.length > 0) problems.push(`${String(this.exchangeReplies.length)} scripted session exchange repl${this.exchangeReplies.length === 1 ? 'y was' : 'ies were'} never requested`);
    if (this.registrationReplies.length > 0) problems.push(`${String(this.registrationReplies.length)} scripted registration repl${this.registrationReplies.length === 1 ? 'y was' : 'ies were'} never used`);
    for (const state of this.holds) {
      if (state.registration === undefined) problems.push('a hold on the next registration was never reached');
      else if (!state.released && !state.abandoned) problems.push(`a hold on registration #${String(state.registration.index)} was reached but never released`);
    }
    if (problems.length > 0) throw new TestkitError(`The fake Remote Control relay found ${String(problems.length)} problem(s):\n- ${problems.join('\n- ')}`);
  }

  async close(): Promise<void> {
    for (const state of this.holds) release(state);
    for (const client of this.sockets.clients) client.terminate();
    if (this.listening === undefined) return;
    await new Promise<void>((resolve) => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    let body: string;
    try {
      body = await readBody(request);
    } catch {
      response.destroy();
      return;
    }
    const record = this.record(request, body);
    switch (record.endpoint) {
      case 'unknown':
        this.problem(`unexpected request ${record.method} ${record.path}`);
        respond(response, 404, { error: { message: `the fake Remote Control relay has no endpoint ${record.method} ${record.pathname}` } });
        return;
      case 'exchange':
        this.answerExchange(record, response);
        return;
      case 'list-devices':
      case 'rename-device':
      case 'deactivate-device':
      case 'delete-device':
        this.answerDevices(record, response);
    }
  }

  private answerExchange(record: RelayRequest, response: ServerResponse): void {
    const body = isRecord(record.json) ? record.json : {};
    if (typeof body['access_token'] !== 'string' || typeof body['refresh_token'] !== 'string') {
      this.problem(`session exchange #${String(record.index)} did not send access_token and refresh_token`);
      respond(response, 400, { error: { message: 'expected access_token and refresh_token' } });
      return;
    }
    if (this.options.refreshToken !== undefined && body['refresh_token'] !== this.options.refreshToken) {
      this.problem(`session exchange #${String(record.index)} used the wrong refresh token`);
      respond(response, 401, { error: { message: 'invalid refresh token' } });
      return;
    }
    const reply = this.exchangeReplies.shift() ?? 'ok';
    if (reply !== 'ok') {
      respond(response, reply.status, { error: { message: reply.message } });
      return;
    }
    const session = `session-${String(this.sessions.size + 1)}`;
    this.sessions.add(session);
    response.writeHead(204, { 'set-cookie': `${SESSION_COOKIE}=${session}; Path=/; HttpOnly` });
    response.end();
  }

  private answerDevices(record: RelayRequest, response: ServerResponse): void {
    const session = sessionOf(record.cookie);
    if (session === undefined || !this.sessions.has(session)) {
      respond(response, 401, { error: { message: 'no Remote Control session' } });
      return;
    }
    if (record.endpoint === 'list-devices') {
      respond(response, 200, { devices: this.listed.devices, ...(this.listed.maxDevices === undefined ? {} : { max_devices: this.listed.maxDevices }) });
      return;
    }
    if (record.endpoint === 'rename-device' && !(isRecord(record.json) && typeof record.json['alias'] === 'string')) {
      this.problem(`rename request #${String(record.index)} did not send an alias`);
      respond(response, 400, { error: { message: 'expected alias' } });
      return;
    }
    response.writeHead(204);
    response.end();
  }

  private handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(request.url ?? '/', 'http://relay.testkit.invalid');
    const token = bearerOf(request);
    const isManagement = url.pathname.endsWith('/v1/remote/create');
    const isHttpTunnel = url.pathname.endsWith('/v1/remote/http');
    if (!isManagement && !isHttpTunnel) {
      this.problem(`unexpected WebSocket upgrade to ${url.pathname}`);
      rejectUpgrade(socket, 404);
      return;
    }
    if (this.options.refreshToken !== undefined && token !== this.options.refreshToken) {
      this.problem(`WebSocket upgrade to ${url.pathname} used the wrong bearer token`);
      rejectUpgrade(socket, 401);
      return;
    }
    if (isHttpTunnel) {
      const deviceId = url.searchParams.get('device_id') ?? '';
      if (!this.managements.some((management) => management.deviceId === deviceId && management.socket.readyState === management.socket.OPEN)) {
        this.problem(`HTTP tunnel for device ${JSON.stringify(deviceId)} opened without a registered management connection`);
        rejectUpgrade(socket, 409);
        return;
      }
    }
    this.sockets.handleUpgrade(request, socket, head, (ws) => {
      ws.on('error', () => {});
      if (isManagement) this.acceptManagement({ socket: ws, ...(token === undefined ? {} : { token }) });
      else this.httpTunnels.push({ socket: ws, deviceId: url.searchParams.get('device_id') ?? '' });
    });
  }

  private acceptManagement(management: Management): void {
    this.managements.push(management);
    management.socket.on('message', (data) => {
      const message = parseFrame(data);
      if (message?.['type'] !== 'register') return;
      void this.answerRegistration(management, message);
    });
    management.socket.once('close', () => {
      for (const state of this.holds) {
        if (state.owner !== management || state.released) continue;
        state.abandoned = true;
        release(state);
      }
    });
  }

  private async answerRegistration(management: Management, message: Record<string, unknown>): Promise<void> {
    const payload = isRecord(message['payload']) ? message['payload'] : {};
    const deviceId = typeof payload['device_id'] === 'string' ? payload['device_id'] : '';
    const index = this.registered.length;
    if (deviceId === '' || typeof payload['client_version'] !== 'string') {
      this.problem(`registration #${String(index)} did not carry payload.device_id and payload.client_version`);
      const reply = registrationRejected('INVALID_REGISTRATION', 'expected payload.device_id and payload.client_version');
      this.registered.push({ index, deviceId, payload, ...(management.token === undefined ? {} : { token: management.token }), reply });
      sendReply(management.socket, reply);
      return;
    }
    const pending: RelayRegistration = { index, deviceId, payload, ...(management.token === undefined ? {} : { token: management.token }) };
    this.registered.push(pending);
    const hold = this.holds.find((state) => state.registration === undefined);
    if (hold !== undefined) {
      hold.registration = pending;
      hold.owner = management;
      for (const notify of hold.reachedListeners.splice(0)) notify(pending);
      if (!hold.released) await new Promise<void>((resolve) => hold.releaseListeners.push(resolve));
      if (hold.abandoned) return;
    }
    const reply = this.registrationReplies.shift() ?? 'ack';
    this.registered[index] = { ...pending, reply };
    if (reply === 'ack') management.deviceId = deviceId;
    sendReply(management.socket, reply);
  }

  private record(request: IncomingMessage, body: string): RelayRequest {
    const path = request.url ?? '/';
    const pathname = new URL(path, 'http://relay.testkit.invalid').pathname;
    const method = request.method ?? 'GET';
    const headers = headersOf(request);
    let json: unknown;
    try {
      json = body === '' ? undefined : JSON.parse(body);
    } catch {
      json = undefined;
    }
    const device = DEVICE_PATH.exec(pathname);
    const cookie = headers['cookie'];
    const record: RelayRequest = {
      index: this.records.length,
      endpoint: endpointOf(method, pathname, device),
      method,
      path,
      pathname,
      headers,
      ...(cookie === undefined ? {} : { cookie }),
      ...(device?.[1] === undefined ? {} : { deviceId: decodeURIComponent(device[1]) }),
      body,
      json,
    };
    this.records.push(record);
    return record;
  }

  private problem(message: string): void {
    this.recordedProblems.push(message);
  }
}

function endpointOf(method: string, pathname: string, device: RegExpExecArray | null): RelayEndpoint {
  if (pathname.endsWith('/auth/exchange')) return method === 'POST' ? 'exchange' : 'unknown';
  if (pathname.endsWith('/v1/remote/devices')) return method === 'GET' ? 'list-devices' : 'unknown';
  if (device === null) return 'unknown';
  if (device[2] !== undefined) return method === 'POST' ? 'deactivate-device' : 'unknown';
  if (method === 'PATCH') return 'rename-device';
  if (method === 'DELETE') return 'delete-device';
  return 'unknown';
}

function sendReply(socket: WebSocket, reply: RegistrationReply): void {
  if (socket.readyState !== socket.OPEN) return;
  socket.send(
    JSON.stringify(
      reply === 'ack'
        ? { type: 'register_ack', payload: { success: true } }
        : { type: 'register_nak', payload: { error_code: reply.code, error_message: reply.message } },
    ),
  );
}

function bearerOf(request: IncomingMessage): string | undefined {
  const offered = request.headers['sec-websocket-protocol'];
  const protocol = typeof offered === 'string' ? offered.split(',').map((value) => value.trim()).find((value) => value.startsWith(BEARER_PROTOCOL_PREFIX)) : undefined;
  if (protocol !== undefined) return protocol.slice(BEARER_PROTOCOL_PREFIX.length);
  const authorization = request.headers.authorization;
  return authorization?.startsWith('Bearer ') === true ? authorization.slice('Bearer '.length) : undefined;
}

function sessionOf(cookie: string | undefined): string | undefined {
  for (const part of cookie?.split(';') ?? []) {
    const [name, value] = part.trim().split('=', 2);
    if (name === SESSION_COOKIE) return value;
  }
  return undefined;
}

function rejectUpgrade(socket: Duplex, status: number): void {
  socket.end(`HTTP/1.1 ${String(status)} Testkit Relay Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function release(state: HoldState): void {
  if (state.released) return;
  state.released = true;
  for (const notify of state.releaseListeners.splice(0)) notify();
}

function parseFrame(data: RawData): Record<string, unknown> | undefined {
  const text = Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function headersOf(request: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return headers;
}

function respond(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
