import { listLiveServerInstances } from '@moonshot-ai/kap-server';

import { t } from '#/i18n';

import { tryResolveServerToken } from '../web/shared';

export const SUPERAGENT_UNAVAILABLE = 40423;

const API_PREFIX = '/api/v1/superagent';
const REQUEST_TIMEOUT_MS = 5_000;

export interface SuperAgentSetupProblem {
  readonly code: string;
  readonly detail: string;
  readonly setting: string;
}

export interface SuperAgentStatus {
  readonly workspace_id: string;
  readonly started: boolean;
  readonly paused: boolean;
  readonly policy_version: string;
  readonly accept_mode: string;
  readonly setup: {
    readonly ready: boolean;
    readonly problems: readonly SuperAgentSetupProblem[];
  };
  readonly tickets: {
    readonly open: number;
    readonly ended: number;
    readonly attention: number;
    readonly review: number;
    readonly working: number;
    readonly idle: number;
  };
  readonly evaluations: number;
  readonly effects: number;
  readonly sources: number;
  readonly health: {
    readonly ok: boolean;
    readonly errors: number;
  };
  readonly last_event_seq: number;
  readonly updated_at: number;
  readonly last_error?: string;
}

export interface SuperAgentApi {
  readonly origin: string;
  status(): Promise<SuperAgentStatus>;
  pause(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface SuperAgentServer {
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly origin: string;
  readonly startedAt: number;
}

export class SuperAgentApiError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = 'SuperAgentApiError';
  }
}

interface Envelope<T> {
  readonly code: number;
  readonly msg: string;
  readonly data: T | null;
}

function isEnvelope(value: unknown): value is Envelope<unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { code?: unknown; msg?: unknown };
  return typeof candidate.code === 'number' && typeof candidate.msg === 'string';
}

function httpFailureMessage(status: number, body: unknown): string {
  const message =
    typeof body === 'object' && body !== null ? (body as { message?: unknown }).message : undefined;
  return typeof message === 'string' && message.length > 0 ? message : `HTTP ${status}`;
}

export function isLoopbackHost(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (bare.length === 0 || /[\s@/\\?#]/.test(bare)) return false;
  if (bare === 'localhost' || bare === '::1') return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (octets === null) return false;
  const parts = octets.slice(1).map((part) => Number(part));
  return parts.every((part) => part <= 255) && parts[0] === 127;
}

export function isLoopbackOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:') return false;
  if (url.username !== '' || url.password !== '') return false;
  return isLoopbackHost(url.hostname);
}

export function reachableOrigin(host: string, port: number): string | undefined {
  const address = host === '0.0.0.0' || host === '::' || host === '' ? '127.0.0.1' : host;
  if (!isLoopbackHost(address)) return undefined;
  const literal = address.includes(':') ? `[${address}]` : address;
  return `http://${literal}:${port}`;
}

export async function listSuperAgentServers(homeDir: string): Promise<readonly SuperAgentServer[]> {
  const instances = await listLiveServerInstances(homeDir).catch(() => []);
  return instances
    .filter((instance) => instance.port > 0)
    .flatMap((instance) => {
      const origin = reachableOrigin(instance.host, instance.port);
      return origin === undefined
        ? []
        : [
            {
              pid: instance.pid,
              host: instance.host,
              port: instance.port,
              origin,
              startedAt: instance.startedAt,
            },
          ];
    })
    .toSorted((left, right) => left.startedAt - right.startedAt);
}

export function newestServer(servers: readonly SuperAgentServer[]): SuperAgentServer | undefined {
  return servers.at(-1);
}

export async function probeSuperAgentServer(
  server: SuperAgentServer,
  token: string,
): Promise<boolean> {
  if (!isLoopbackOrigin(server.origin)) return false;
  try {
    const response = await fetch(`${server.origin}${API_PREFIX}/status`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await response.json();
    return isEnvelope(body);
  } catch {
    return false;
  }
}

export function resolveSuperAgentToken(homeDir: string): string {
  const token = tryResolveServerToken(homeDir);
  if (token === undefined) throw new Error(t('tui.superagent.noToken'));
  return token;
}

export function createSuperAgentApi(origin: string, token: string): SuperAgentApi {
  const base = origin.replace(/\/+$/, '');
  const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new Error(t('tui.superagent.requestFailed', { error: describeError(error) }), {
        cause: error,
      });
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch (error) {
      throw new Error(t('tui.superagent.requestFailed', { error: `HTTP ${response.status}` }), {
        cause: error,
      });
    }
    if (!isEnvelope(parsed)) {
      throw new SuperAgentApiError(response.status, httpFailureMessage(response.status, parsed));
    }
    if (parsed.code !== 0) throw new SuperAgentApiError(parsed.code, parsed.msg);
    return parsed.data as T;
  };
  return {
    origin: base,
    status: () => request<SuperAgentStatus>('GET', `${API_PREFIX}/status`),
    pause: async () => {
      await request<{ paused: boolean }>('POST', `${API_PREFIX}/pause`);
    },
    shutdown: async () => {
      await request<unknown>('POST', '/api/v1/shutdown');
    },
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
