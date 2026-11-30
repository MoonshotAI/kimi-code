import type { Socket } from 'node:net';
import type { ConnectionOptions } from 'node:tls';
import {
  Agent,
  buildConnector,
  Client,
  type Dispatcher,
  EnvHttpProxyAgent,
  getGlobalDispatcher,
  setGlobalDispatcher as undiciSetGlobalDispatcher,
} from 'undici';
import { SocksClient } from 'socks';

type Env = Readonly<Record<string, string | undefined>>;

export interface SocksProxyConfig {
  readonly type: 4 | 5;
  readonly host: string;
  readonly port: number;
  readonly userId?: string;
  readonly password?: string;
}

const LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1', '[::1]'] as const;

const SOCKS_SCHEMES = new Set(['socks', 'socks4', 'socks4a', 'socks5', 'socks5h']);

function schemeOf(value: string): string | undefined {
  return /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
}

function firstNonBlank(env: Env, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value !== undefined && value.length > 0) return value;
  }
  return undefined;
}

function httpSchemeValue(value: string | undefined): string | undefined {
  return value !== undefined && !SOCKS_SCHEMES.has(schemeOf(value) ?? '') ? value : undefined;
}

function hasHttpProxy(env: Env): boolean {
  return [
    firstNonBlank(env, ['http_proxy', 'HTTP_PROXY']),
    firstNonBlank(env, ['https_proxy', 'HTTPS_PROXY']),
    firstNonBlank(env, ['all_proxy', 'ALL_PROXY']),
  ].some((value) => httpSchemeValue(value) !== undefined);
}

export function resolveHttpProxyUrls(env: Env): { httpProxy?: string; httpsProxy?: string } {
  const allProxy = httpSchemeValue(firstNonBlank(env, ['all_proxy', 'ALL_PROXY']));
  return {
    httpProxy: httpSchemeValue(firstNonBlank(env, ['http_proxy', 'HTTP_PROXY'])) ?? allProxy,
    httpsProxy: httpSchemeValue(firstNonBlank(env, ['https_proxy', 'HTTPS_PROXY'])) ?? allProxy,
  };
}

export function resolveSocksProxy(env: Env): SocksProxyConfig | undefined {
  const candidates = [
    firstNonBlank(env, ['all_proxy', 'ALL_PROXY']),
    firstNonBlank(env, ['https_proxy', 'HTTPS_PROXY']),
    firstNonBlank(env, ['http_proxy', 'HTTP_PROXY']),
  ];
  for (const value of candidates) {
    if (value === undefined) continue;
    const scheme = schemeOf(value);
    if (scheme === undefined || !SOCKS_SCHEMES.has(scheme)) continue;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      continue;
    }
    const config: SocksProxyConfig = {
      type: scheme === 'socks4' || scheme === 'socks4a' ? 4 : 5,
      host: url.hostname.replaceAll(/^\[|\]$/g, ''),
      port: url.port ? Number(url.port) : 1080,
      ...(url.username ? { userId: decodeURIComponent(url.username) } : {}),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    };
    return config;
  }
  return undefined;
}

export function isProxyConfigured(env: Env): boolean {
  return hasHttpProxy(env) || resolveSocksProxy(env) !== undefined;
}

export function resolveNoProxy(env: Env): string {
  const raw = [env['no_proxy'], env['NO_PROXY']].find((value) => (value?.trim() ?? '').length > 0) ?? '';
  const hosts = raw
    .split(',')
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
  if (hosts.includes('*')) return '*';
  for (const loopback of LOOPBACK_NO_PROXY) {
    if (!hosts.includes(loopback)) hosts.push(loopback);
  }
  return hosts.join(',');
}

export function makeNoProxyMatcher(noProxy: string): (host: string, port?: number | string) => boolean {
  const entries = noProxy
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  if (entries.includes('*')) return () => true;
  const parsed = entries.map(parseNoProxyEntry);
  return (host: string, port?: number | string) => {
    const target = host.toLowerCase().replaceAll(/^\[|\]$/g, '');
    const targetPort = port === undefined ? undefined : String(port);
    return parsed.some(
      ({ host: entry, port: entryPort }) =>
        (entryPort === undefined || entryPort === targetPort) &&
        (target === entry || target.endsWith(`.${entry}`)),
    );
  };
}

function parseNoProxyEntry(entry: string): { host: string; port?: string } {
  let host = entry;
  let port: string | undefined;
  if (entry.startsWith('[')) {
    const close = entry.indexOf(']');
    host = entry.slice(1, close);
    const rest = entry.slice(close + 1);
    if (rest.startsWith(':')) port = rest.slice(1);
  } else {
    const colon = entry.indexOf(':');
    if (colon !== -1 && colon === entry.lastIndexOf(':') && /^\d+$/.test(entry.slice(colon + 1))) {
      host = entry.slice(0, colon);
      port = entry.slice(colon + 1);
    }
  }
  if (host.startsWith('*.')) host = host.slice(2);
  else if (host.startsWith('.')) host = host.slice(1);
  return port === undefined ? { host } : { host, port };
}

export interface ProxyAgentFactories {
  readonly makeHttpAgent: (options: {
    httpProxy?: string;
    httpsProxy?: string;
    noProxy: string;
  }) => Dispatcher;
  readonly makeSocksAgent: (options: { proxy: SocksProxyConfig; noProxy: string }) => Dispatcher;
}

const proxyUsageListeners = new WeakMap<Dispatcher, Set<() => void>>();

function markProxyUsed(dispatcher: Dispatcher): void {
  const listeners = proxyUsageListeners.get(dispatcher);
  if (listeners === undefined) return;
  for (const listener of listeners) listener();
}

export function onDispatcherProxyUsed(dispatcher: Dispatcher, listener: () => void): () => void {
  let listeners = proxyUsageListeners.get(dispatcher);
  if (listeners === undefined) {
    listeners = new Set();
    proxyUsageListeners.set(dispatcher, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function onGlobalProxyUsed(listener: () => void): () => void {
  return onDispatcherProxyUsed(getGlobalDispatcher(), listener);
}

function bypassOrigin(
  bypass: (host: string, port?: number | string) => boolean,
  origin: string | URL,
): boolean {
  const url = new URL(origin);
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
  return bypass(url.hostname, port);
}

const defaultMakeHttpAgent: ProxyAgentFactories['makeHttpAgent'] = ({ httpProxy, httpsProxy, noProxy }) => {
  const agent = new EnvHttpProxyAgent({ httpProxy, httpsProxy, noProxy });
  const bypass = makeNoProxyMatcher(noProxy);
  const dispatch = agent.dispatch.bind(agent);
  agent.dispatch = (options, handler) => {
    if (options.origin !== undefined && !bypassOrigin(bypass, options.origin)) {
      markProxyUsed(agent);
    }
    return dispatch(options, handler);
  };
  return agent;
};

const defaultMakeSocksAgent: ProxyAgentFactories['makeSocksAgent'] = ({ proxy, noProxy }) => {
  const directConnect = buildConnector({});
  const bypass = makeNoProxyMatcher(noProxy);
  const connect: typeof directConnect = (options, callback) => {
    if (bypass(options.hostname, options.port)) {
      directConnect(options, callback);
      return;
    }
    void (async () => {
      try {
        const isTls = options.protocol === 'https:';
        const port = Number(options.port) || (isTls ? 443 : 80);
        const { socket } = await SocksClient.createConnection({
          proxy: { host: proxy.host, port: proxy.port, type: proxy.type, userId: proxy.userId, password: proxy.password },
          command: 'connect',
          destination: { host: options.hostname, port },
        });
        markProxyUsed(agent);
        if (isTls) {
          directConnect({ ...options, httpSocket: socket } as Parameters<typeof directConnect>[0], callback);
        } else {
          socket.setNoDelay(true);
          callback(null, socket);
        }
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)), null);
      }
    })();
  };
  const agent = new Agent({ connect });
  return agent;
};

export function createProxyDispatcher(
  env: Env,
  factories: Partial<ProxyAgentFactories> = {},
): Dispatcher | undefined {
  const { makeHttpAgent = defaultMakeHttpAgent, makeSocksAgent = defaultMakeSocksAgent } = factories;
  try {
    if (hasHttpProxy(env)) {
      const { httpProxy, httpsProxy } = resolveHttpProxyUrls(env);
      return makeHttpAgent({
        httpProxy: httpProxy ?? '',
        httpsProxy: httpsProxy ?? '',
        noProxy: resolveNoProxy(env),
      });
    }
    const socks = resolveSocksProxy(env);
    if (socks !== undefined) {
      return makeSocksAgent({ proxy: socks, noProxy: resolveNoProxy(env) });
    }
    return undefined;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`kimi: ignoring invalid proxy configuration (${reason}); connecting directly\n`);
    return undefined;
  }
}

export interface PacProxyDispatcherOptions {
  readonly connectTimeoutMs?: number;
  readonly noProxy?: string;
  readonly fallbackTtlMs?: number;
  readonly now?: () => number;
  readonly ca?: ConnectionOptions['ca'];
}

const DEFAULT_PAC_CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_PAC_FALLBACK_TTL_MS = 60_000;

const TLS_CERTIFICATE_ERROR_CODES = new Set([
  'CERT_CHAIN_TOO_LONG',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REJECTED',
  'CERT_REVOKED',
  'CERT_SIGNATURE_FAILURE',
  'CERT_UNTRUSTED',
  'CRL_HAS_EXPIRED',
  'CRL_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_FORMAT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED',
  'HOSTNAME_MISMATCH',
  'INVALID_CA',
  'INVALID_PURPOSE',
  'PATH_LENGTH_EXCEEDED',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'UNABLE_TO_DECRYPT_CRL_SIGNATURE',
  'UNABLE_TO_GET_CRL',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

function isPacAbortError(error: Error): boolean {
  return error.name === 'AbortError' || (error as NodeJS.ErrnoException).code === 'ABORT_ERR';
}

function isTerminalPacTlsError(error: Error): boolean {
  if (isPacAbortError(error)) return true;
  const code: unknown = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' && (TLS_CERTIFICATE_ERROR_CODES.has(code) || code.startsWith('ERR_OSSL_X509'));
}

function upgradePacTls(
  tlsConnect: buildConnector.connector,
  options: buildConnector.Options,
  transport: Socket,
): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    try {
      tlsConnect({ ...options, httpSocket: transport }, (error, socket) => {
        if (error !== null) {
          transport.on('error', () => {}).destroy();
          reject(error);
          return;
        }
        resolve(socket);
      });
    } catch (error) {
      transport.on('error', () => {}).destroy();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

type ProxyTransportOpener = (
  options: buildConnector.Options,
  targetPort: number,
) => Promise<Socket>;

export function createPacProxyDispatcher(
  candidates: readonly (string | undefined)[],
  options: PacProxyDispatcherOptions = {},
): Dispatcher | undefined {
  if (!candidates.some((candidate) => candidate !== undefined)) return undefined;
  const timeout = options.connectTimeoutMs ?? DEFAULT_PAC_CONNECT_TIMEOUT_MS;
  const fallbackTtlMs = options.fallbackTtlMs ?? DEFAULT_PAC_FALLBACK_TTL_MS;
  const now = options.now ?? Date.now;
  const tlsOptions = options.ca === undefined ? { timeout } : { timeout, ca: options.ca };
  const directConnect = buildConnector(tlsOptions);
  const tlsConnect = buildConnector(tlsOptions);
  const directTransport = openDirectTransport(directConnect);
  const transports = candidates.map((candidate) =>
    candidate === undefined ? directTransport : openProxyTransport(candidate, timeout),
  );
  const bypass = makeNoProxyMatcher(options.noProxy ?? resolveNoProxy({}));
  let preferredIndex = 0;
  let preferredAt = 0;

  const connect: buildConnector.connector = (connectOptions, callback) => {
    const targetPort =
      Number(connectOptions.port) || (connectOptions.protocol === 'https:' ? 443 : 80);
    const normalized = { ...connectOptions, port: String(targetPort) };
    if (bypass(connectOptions.hostname, targetPort)) {
      directConnect(connectOptions, callback);
      return;
    }
    if (preferredIndex > 0 && now() - preferredAt >= fallbackTtlMs) {
      preferredIndex = 0;
      preferredAt = 0;
    }
    const order = [
      preferredIndex,
      ...transports.map((_, index) => index).filter((index) => index !== preferredIndex),
    ];
    void (async () => {
      let lastError: Error | undefined;
      for (const index of order) {
        const openTransport = transports[index];
        if (openTransport === undefined) continue;
        let transport: Socket;
        try {
          transport = await openTransport(normalized, targetPort);
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          if (isPacAbortError(lastError)) {
            callback(lastError, null);
            return;
          }
          continue;
        }
        let socket: Socket;
        if (connectOptions.protocol === 'https:') {
          try {
            socket = await upgradePacTls(tlsConnect, normalized, transport);
          } catch (error) {
            lastError = error instanceof Error ? error : new Error(String(error));
            if (isTerminalPacTlsError(lastError)) {
              callback(lastError, null);
              return;
            }
            continue;
          }
        } else {
          transport.setNoDelay(true);
          socket = transport;
        }
        if (candidates[index] !== undefined) {
          if (index === 0) {
            preferredIndex = 0;
            preferredAt = 0;
          } else {
            if (preferredIndex !== index || order[0] === 0) {
              preferredAt = now();
            }
            preferredIndex = index;
          }
          markProxyUsed(agent);
        }
        callback(null, socket);
        return;
      }
      callback(lastError ?? new Error('No usable PAC proxy candidate'), null);
    })();
  };

  const agent = new Agent({ connect });
  return agent;
}

function openDirectTransport(directConnect: buildConnector.connector): ProxyTransportOpener {
  return (options, targetPort) =>
    new Promise<Socket>((resolve, reject) => {
      directConnect({ ...options, protocol: 'http:', port: String(targetPort) }, (error, socket) => {
        if (error !== null) reject(error);
        else resolve(socket);
      });
    });
}

function openProxyTransport(proxy: string, timeout: number): ProxyTransportOpener {
  const socks = resolveSocksProxy({ ALL_PROXY: proxy });
  if (socks !== undefined) {
    return async (options, targetPort) => {
      const { socket } = await SocksClient.createConnection({
        proxy: socks,
        command: 'connect',
        destination: { host: options.hostname, port: targetPort },
        timeout,
      });
      return socket;
    };
  }
  const proxyUrl = new URL(proxy);
  const proxyConnect = buildConnector({ timeout });
  return async (options, targetPort) => {
    const host = options.hostname.includes(':') ? `[${options.hostname}]` : options.hostname;
    const authority = `${host}:${targetPort}`;
    const client = new Client(proxyUrl.origin, {
      connect: proxyConnect,
      headersTimeout: timeout,
      bodyTimeout: timeout,
    });
    try {
      const { socket, statusCode } = await client.connect({
        path: authority,
        headers: { host: authority, 'proxy-connection': 'keep-alive' },
        signal: AbortSignal.timeout(timeout),
      });
      if (statusCode !== 200) {
        socket.on('error', () => {}).destroy();
        throw Object.assign(new Error(`Proxy CONNECT returned HTTP ${statusCode}`), {
          code: 'UND_ERR_PROXY',
        });
      }
      return socket as Socket;
    } finally {
      await client.close().catch(() => {});
    }
  };
}

export interface InstallProxyDeps {
  readonly setGlobalDispatcher: (dispatcher: Dispatcher) => void;
  readonly createProxyDispatcher: (env: Env) => Dispatcher | undefined;
}

const defaultInstallProxyDeps: InstallProxyDeps = {
  setGlobalDispatcher: undiciSetGlobalDispatcher,
  createProxyDispatcher,
};

export function installGlobalProxyDispatcher(
  env: Env,
  deps: InstallProxyDeps = defaultInstallProxyDeps,
): boolean {
  const dispatcher = deps.createProxyDispatcher(env);
  if (dispatcher === undefined) return false;
  deps.setGlobalDispatcher(dispatcher);
  return true;
}

export function proxyEnvForChild(env: Env): Record<string, string> {
  if (!hasHttpProxy(env)) return {};
  const noProxy = resolveNoProxy(env);
  const result: Record<string, string> = {
    NODE_USE_ENV_PROXY: '1',
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
  const { httpProxy, httpsProxy } = resolveHttpProxyUrls(env);
  if (httpProxy !== undefined) {
    result['HTTP_PROXY'] = httpProxy;
    result['http_proxy'] = httpProxy;
  }
  if (httpsProxy !== undefined) {
    result['HTTPS_PROXY'] = httpsProxy;
    result['https_proxy'] = httpsProxy;
  }
  return result;
}

export function reconcileChildNoProxy(
  childEnv: Record<string, string>,
  configEnv?: Record<string, string>,
): void {
  const override = [configEnv?.['no_proxy'], configEnv?.['NO_PROXY']].find(
    (value) => (value?.trim() ?? '').length > 0,
  );
  if (override === undefined) return;
  const noProxy = resolveNoProxy({ no_proxy: override, NO_PROXY: override });
  childEnv['NO_PROXY'] = noProxy;
  childEnv['no_proxy'] = noProxy;
}
