import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type {
  IAuthTokenService,
  ServerLogLevel,
} from '@moonshot-ai/kap-server';

import { t } from '#/i18n';

export const LOCAL_SERVER_HOST = '127.0.0.1';
export const DEFAULT_LAN_HOST = '0.0.0.0';
export const DEFAULT_SERVER_HOST = LOCAL_SERVER_HOST;
export const DEFAULT_SERVER_PORT = 58627;
export const DEFAULT_SERVER_ORIGIN = serverOrigin(DEFAULT_SERVER_HOST, DEFAULT_SERVER_PORT);

export const SERVER_TOKEN_FILE = 'server.token';

export const DEFAULT_LOG_LEVEL: ServerLogLevel = 'info';
export const DEFAULT_FOREGROUND_LOG_LEVEL: ServerLogLevel = 'silent';

export const VALID_LOG_LEVELS: readonly ServerLogLevel[] = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
];

export interface ParsedServerOptions {
  host: string;
  port: number;
  logLevel: ServerLogLevel;
  debugEndpoints: boolean;
  insecureNoTls: boolean;
  allowRemoteShutdown: boolean;
  dangerousBypassAuth: boolean;
  allowedHosts: readonly string[];
  webTitle?: string;
  socketPath?: string;
  managedBy?: string;
  authTokenService?: IAuthTokenService;
  skipInstanceRegistry?: boolean;
  logToStderr?: boolean;
  headless?: boolean;
}

export interface ServerCliOptions {
  host?: string | boolean;
  port?: string;
  logLevel?: string;
  debugEndpoints?: boolean;
  insecureNoTls?: boolean;
  allowRemoteShutdown?: boolean;
  dangerousBypassAuth?: boolean;
  allowedHost?: string[];
  webTitle?: string;
  socket?: string;
  managedBy?: string;
  logToStderr?: boolean;
}

export function parseServerOptions(opts: ServerCliOptions): ParsedServerOptions {
  return {
    host: parseHost(opts.host),
    port: parsePort(opts.port, '--port', DEFAULT_SERVER_PORT),
    logLevel: parseLogLevel(opts.logLevel ?? DEFAULT_FOREGROUND_LOG_LEVEL),
    debugEndpoints: opts.debugEndpoints === true,
    insecureNoTls: opts.insecureNoTls !== false,
    allowRemoteShutdown: opts.allowRemoteShutdown === true,
    dangerousBypassAuth: opts.dangerousBypassAuth === true,
    allowedHosts: parseAllowedHostArgs(opts.allowedHost),
    webTitle: opts.webTitle,
    socketPath: opts.socket,
    managedBy: opts.managedBy,
    ...(opts.logToStderr === true ? { logToStderr: true } : {}),
  };
}

export function parseAllowedHostArgs(raw: readonly string[] | undefined): string[] {
  if (raw === undefined) return [];
  return raw
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseHost(raw: string | boolean | undefined): string {
  if (raw === undefined || raw === false) return DEFAULT_SERVER_HOST;
  if (raw === true || raw === '') return DEFAULT_LAN_HOST;
  return raw;
}

export function parsePort(raw: string | undefined, label: string, fallback: number): number {
  if (raw === undefined) return fallback;
  // `Number.parseInt` stops at the first non-digit, so `--port 80abc` would
  // silently bind port 80. Only a plain decimal integer is a port.
  const trimmed = raw.trim();
  const n = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(t('tui.statusMessages.serverInvalidValue', { label, raw }));
  }
  return n;
}

export function parseLogLevel(raw: string | undefined): ServerLogLevel {
  if (raw === undefined) return DEFAULT_LOG_LEVEL;
  if ((VALID_LOG_LEVELS as readonly string[]).includes(raw)) {
    return raw as ServerLogLevel;
  }
  throw new Error(
    t('tui.statusMessages.serverInvalidLogLevel', {
      raw: raw ?? '<none>',
      allowed: VALID_LOG_LEVELS.join(', '),
    }),
  );
}

export function serverOrigin(host: string, port: number): string {
  return `http://${host}:${port}`;
}

export function normalizeServerOrigin(value: string): string {
  const url = new URL(value);
  url.pathname = url.pathname.replace(/\/api\/v1\/?$/, '').replace(/\/$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

export function resolveServerToken(homeDir: string): string {
  const tokenPath = join(homeDir, SERVER_TOKEN_FILE);
  try {
    return readFileSync(tokenPath, 'utf8').trim();
  } catch (error) {
    throw new Error(t('tui.statusMessages.serverTokenNotFound', { path: tokenPath }), {
      cause: error,
    });
  }
}

export function tryResolveServerToken(homeDir: string): string | undefined {
  try {
    return resolveServerToken(homeDir);
  } catch {
    return undefined;
  }
}

export function authHeaders(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}
