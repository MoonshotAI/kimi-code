import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import { hasAsciiControlCharacter } from '@moonshot-ai/agent-core-v2';

export const PLUGIN_EXTERNAL_AUTH_DEFAULT_TIMEOUT_MS = 180_000;
export const PLUGIN_EXTERNAL_AUTH_MAX_TIMEOUT_MS = 300_000;
export const PLUGIN_EXTERNAL_AUTH_MIN_TIMEOUT_MS = 1_000;
const SETTLED_FLOW_RETENTION_MS = 30_000;

export type PluginExternalAuthErrorKind =
  | 'VALIDATION'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'STATE_MISMATCH'
  | 'OAUTH_ERROR'
  | 'TIMEOUT'
  | 'CANCELLED';

export class PluginExternalAuthError extends Error {
  readonly kind: PluginExternalAuthErrorKind;

  constructor(kind: PluginExternalAuthErrorKind, message: string) {
    super(message);
    this.name = 'PluginExternalAuthError';
    this.kind = kind;
  }
}

export interface PluginExternalAuthBeginInput {
  readonly pluginId: string;
  readonly authUrl: string;
  readonly callbackPath?: string;
  readonly timeoutMs?: number;
  readonly forbiddenLocalPort?: number;
  readonly isUrlPermitted: (resolvedUrl: string) => boolean;
}

export interface PluginExternalAuthBeginOutput {
  readonly flowId: string;
  readonly authUrl: string;
  readonly redirectUri: string;
  readonly state: string;
}

export interface PluginExternalAuthResult {
  readonly callbackUrl: string;
  readonly params: Record<string, string>;
  readonly code?: string;
  readonly state: string;
}

interface ActiveExternalAuthFlow {
  readonly flowId: string;
  readonly pluginId: string;
  readonly state: string;
  readonly redirectUri: string;
  readonly callbackPath: string;
  outcome:
    | { readonly status: 'pending' }
    | { readonly status: 'resolved'; readonly value: PluginExternalAuthResult }
    | { readonly status: 'rejected'; readonly error: PluginExternalAuthError };
  readonly promise: Promise<PluginExternalAuthResult>;
  settleResolved: (value: PluginExternalAuthResult) => void;
  settleRejected: (error: PluginExternalAuthError) => void;
  closeListener: () => Promise<void>;
  retentionTimer?: ReturnType<typeof setTimeout>;
}

function renderAuthCallbackHtml(ok: boolean, detail: string): string {
  const title = ok ? 'Authentication Complete' : 'Authentication Failed';
  const heading = ok ? 'Authentication complete' : 'Authentication could not be completed';
  const accent = ok ? '#16a34a' : '#dc2626';
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${title}</title></head>`,
    '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:#f8fafc;color:#0f172a;">',
    '<main style="max-width:420px;padding:32px;border-radius:12px;background:#ffffff;border:1px solid #e2e8f0;box-sizing:border-box;">',
    `<div style="width:10px;height:10px;border-radius:999px;background:${accent};margin-bottom:14px;"></div>`,
    `<h1 style="margin:0 0 8px;font-size:18px;line-height:1.4;">${heading}</h1>`,
    `<p style="margin:0;font-size:14px;line-height:1.6;color:#475569;">${detail}</p>`,
    '</main></body></html>',
  ].join('');
}

export function normalizeExternalAuthCallbackPath(rawPath?: string): string {
  if (rawPath === undefined || rawPath.trim() === '') {
    return '/callback';
  }
  const trimmed = rawPath.trim();
  if (
    hasAsciiControlCharacter(trimmed) ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    trimmed.includes('//')
  ) {
    throw new PluginExternalAuthError('VALIDATION', 'Invalid external auth callbackPath');
  }
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const segments = withLeadingSlash.split('/').filter((seg) => seg.length > 0);
  if (segments.some((seg) => seg === '.' || seg === '..')) {
    throw new PluginExternalAuthError('VALIDATION', 'Invalid external auth callbackPath');
  }
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

export function isAllowedExternalAuthTargetUrl(url: URL, forbiddenLocalPort?: number): boolean {
  if (url.username !== '' || url.password !== '' || url.hostname === '') {
    return false;
  }
  if (url.protocol === 'https:') {
    return true;
  }
  if (url.protocol === 'http:') {
    const host = url.hostname.toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1') {
      return false;
    }
    if (forbiddenLocalPort !== undefined) {
      const targetPort = Number(url.port || '80');
      if (targetPort === forbiddenLocalPort) {
        return false;
      }
    }
    return true;
  }
  return false;
}

export function buildExternalAuthUrl(
  rawTemplate: string,
  redirectUri: string,
  state: string,
): string {
  const trimmed = rawTemplate.trim();
  if (trimmed.length === 0 || hasAsciiControlCharacter(trimmed)) {
    throw new PluginExternalAuthError('VALIDATION', 'Invalid external authUrl');
  }
  const hadRedirectPlaceholder =
    trimmed.includes('{redirectUri}') || trimmed.includes('{redirect_uri}');
  const hadStatePlaceholder = trimmed.includes('{state}');

  let expanded = trimmed;
  if (hadRedirectPlaceholder) {
    const encodedRedirect = encodeURIComponent(redirectUri);
    expanded = expanded
      .replaceAll('{redirectUri}', encodedRedirect)
      .replaceAll('{redirect_uri}', encodedRedirect);
  }
  if (hadStatePlaceholder) {
    expanded = expanded.replaceAll('{state}', encodeURIComponent(state));
  }

  let parsed: URL;
  try {
    parsed = new URL(expanded);
  } catch {
    throw new PluginExternalAuthError('VALIDATION', 'Invalid external authUrl');
  }

  if (!hadRedirectPlaceholder && !parsed.searchParams.has('redirect_uri')) {
    parsed.searchParams.set('redirect_uri', redirectUri);
  }
  if (!hadStatePlaceholder) {
    parsed.searchParams.set('state', state);
  }

  return parsed.href;
}

function statesMatchConstantTime(expected: string, actual: string | undefined): boolean {
  if (typeof actual !== 'string' || actual.length === 0) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(actual, 'utf8');
  if (expectedBuf.byteLength !== actualBuf.byteLength) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

function extractCallbackOutcome(
  callbackUrl: string,
  searchParams: URLSearchParams,
  expectedState: string,
):
  | { readonly ok: true; readonly result: PluginExternalAuthResult }
  | { readonly ok: false; readonly error: PluginExternalAuthError; readonly userMessage: string } {
  const params: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    params[key] = value;
  }
  if (!statesMatchConstantTime(expectedState, params['state'])) {
    return {
      ok: false,
      error: new PluginExternalAuthError(
        'STATE_MISMATCH',
        'External authentication failed state verification',
      ),
      userMessage: 'State verification failed. You can close this tab and retry from Kimi Code.',
    };
  }
  const oauthError = params['error'];
  if (typeof oauthError === 'string' && oauthError.length > 0) {
    const desc = params['error_description'];
    return {
      ok: false,
      error: new PluginExternalAuthError(
        'OAUTH_ERROR',
        desc ? `External authentication error: ${oauthError} (${desc})` : `External authentication error: ${oauthError}`,
      ),
      userMessage: 'The authorization provider declined the sign-in request. You can close this tab.',
    };
  }
  const code = typeof params['code'] === 'string' && params['code'].length > 0 ? params['code'] : undefined;
  return {
    ok: true,
    result: {
      callbackUrl,
      params,
      ...(code !== undefined ? { code } : {}),
      state: expectedState,
    },
  };
}

export class PluginExternalAuthManager {
  private readonly flows = new Map<string, ActiveExternalAuthFlow>();

  async beginFlow(input: PluginExternalAuthBeginInput): Promise<PluginExternalAuthBeginOutput> {
    const callbackPath = normalizeExternalAuthCallbackPath(input.callbackPath);
    const timeoutMs = Math.min(
      PLUGIN_EXTERNAL_AUTH_MAX_TIMEOUT_MS,
      Math.max(
        PLUGIN_EXTERNAL_AUTH_MIN_TIMEOUT_MS,
        input.timeoutMs ?? PLUGIN_EXTERNAL_AUTH_DEFAULT_TIMEOUT_MS,
      ),
    );

    const probeUrlString = buildExternalAuthUrl(
      input.authUrl,
      `http://127.0.0.1:65535${callbackPath}`,
      'probe_state',
    );
    let probeUrl: URL;
    try {
      probeUrl = new URL(probeUrlString);
    } catch {
      throw new PluginExternalAuthError('VALIDATION', 'Invalid external authUrl');
    }
    if (!isAllowedExternalAuthTargetUrl(probeUrl, input.forbiddenLocalPort)) {
      throw new PluginExternalAuthError(
        'VALIDATION',
        'External authUrl must use https:// or local http://localhost or http://127.0.0.1',
      );
    }
    if (!input.isUrlPermitted(probeUrl.href)) {
      throw new PluginExternalAuthError(
        'FORBIDDEN',
        `Plugin "${input.pluginId}" lacks openExternal permission or matching network permission for "${probeUrl.origin}"`,
      );
    }

    const flowId = randomUUID();
    const state = randomBytes(24).toString('base64url');
    const sockets = new Set<Socket>();
    let port = 0;
    const flowHolder: { current?: ActiveExternalAuthFlow } = {};

    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
      res.setHeader('Connection', 'close');
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'GET' || !req.url) {
        res.writeHead(404).end();
        return;
      }
      let reqUrl: URL;
      try {
        reqUrl = new URL(req.url, `http://127.0.0.1:${port}`);
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (reqUrl.pathname !== callbackPath) {
        res.writeHead(404).end();
        return;
      }

      const evaluated = extractCallbackOutcome(reqUrl.href, reqUrl.searchParams, state);
      if (!evaluated.ok) {
        const html = renderAuthCallbackHtml(false, evaluated.userMessage);
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html, () => {
          flowHolder.current?.settleRejected(evaluated.error);
        });
        return;
      }

      const html = renderAuthCallbackHtml(
        true,
        'You can close this tab and return to Kimi Code.',
      );
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html, () => {
        flowHolder.current?.settleResolved(evaluated.result);
      });
    });

    server.on('connection', (socket: Socket) => {
      sockets.add(socket);
      socket.once('close', () => {
        sockets.delete(socket);
      });
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    port = (server.address() as AddressInfo).port;
    const redirectUri = `http://127.0.0.1:${port}${callbackPath}`;

    let closePromise: Promise<void> | undefined;
    const closeListener = (): Promise<void> => {
      closePromise ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) {
          socket.destroy();
        }
        sockets.clear();
      });
      return closePromise;
    };

    let resolvedAuthUrl: string;
    try {
      resolvedAuthUrl = buildExternalAuthUrl(input.authUrl, redirectUri, state);
      const finalParsed = new URL(resolvedAuthUrl);
      if (!isAllowedExternalAuthTargetUrl(finalParsed, input.forbiddenLocalPort)) {
        throw new PluginExternalAuthError(
          'VALIDATION',
          'External authUrl must use https:// or local http://localhost or http://127.0.0.1',
        );
      }
      if (!input.isUrlPermitted(resolvedAuthUrl)) {
        throw new PluginExternalAuthError(
          'FORBIDDEN',
          `Plugin "${input.pluginId}" lacks openExternal permission or matching network permission for "${finalParsed.origin}"`,
        );
      }
    } catch (error) {
      await closeListener();
      throw error;
    }

    let resolvePromise!: (value: PluginExternalAuthResult) => void;
    let rejectPromise!: (reason: Error) => void;
    const promise = new Promise<PluginExternalAuthResult>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    void promise.catch(() => undefined);

    const scheduleRetentionCleanup = (): void => {
      const current = flowHolder.current;
      if (!current || current.retentionTimer !== undefined) return;
      current.retentionTimer = setTimeout(() => {
        this.flows.delete(flowId);
      }, SETTLED_FLOW_RETENTION_MS);
      current.retentionTimer.unref?.();
    };

    const timeoutTimer = setTimeout(() => {
      flowHolder.current?.settleRejected(
        new PluginExternalAuthError('TIMEOUT', 'External authentication timed out'),
      );
    }, timeoutMs);
    timeoutTimer.unref?.();

    const flow: ActiveExternalAuthFlow = {
      flowId,
      pluginId: input.pluginId,
      state,
      redirectUri,
      callbackPath,
      outcome: { status: 'pending' },
      promise,
      closeListener,
      settleResolved: (value) => {
        if (flow.outcome.status !== 'pending') return;
        clearTimeout(timeoutTimer);
        flow.outcome = { status: 'resolved', value };
        void closeListener();
        resolvePromise(value);
        scheduleRetentionCleanup();
      },
      settleRejected: (error) => {
        if (flow.outcome.status !== 'pending') return;
        clearTimeout(timeoutTimer);
        flow.outcome = { status: 'rejected', error };
        void closeListener();
        rejectPromise(error);
        scheduleRetentionCleanup();
      },
    };
    flowHolder.current = flow;
    this.flows.set(flowId, flow);

    return {
      flowId,
      authUrl: resolvedAuthUrl,
      redirectUri,
      state,
    };
  }

  submitDeepLinkCallback(pluginId: string, flowId: string, rawCallbackUrl: string): void {
    const flow = this.flows.get(flowId);
    if (!flow || flow.pluginId !== pluginId) {
      throw new PluginExternalAuthError(
        'NOT_FOUND',
        `External auth flow "${flowId}" was not found for plugin "${pluginId}"`,
      );
    }
    if (flow.outcome.status !== 'pending') {
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(rawCallbackUrl);
    } catch {
      throw new PluginExternalAuthError('VALIDATION', 'Invalid external auth callback URL');
    }
    const evaluated = extractCallbackOutcome(rawCallbackUrl, parsed.searchParams, flow.state);
    if (!evaluated.ok) {
      flow.settleRejected(evaluated.error);
      throw evaluated.error;
    }
    flow.settleResolved(evaluated.result);
  }

  async completeFlow(
    pluginId: string,
    flowId: string,
    options?: { callbackUrl?: string; signal?: AbortSignal },
  ): Promise<PluginExternalAuthResult> {
    const flow = this.flows.get(flowId);
    if (!flow || flow.pluginId !== pluginId) {
      throw new PluginExternalAuthError(
        'NOT_FOUND',
        `External auth flow "${flowId}" was not found for plugin "${pluginId}"`,
      );
    }

    if (options?.callbackUrl !== undefined) {
      this.submitDeepLinkCallback(pluginId, flowId, options.callbackUrl);
    }

    const signal = options?.signal;
    const onAbort = (): void => {
      flow.settleRejected(
        new PluginExternalAuthError('CANCELLED', 'External authentication was cancelled'),
      );
    };

    if (signal) {
      if (signal.aborted && flow.outcome.status === 'pending') {
        onAbort();
      } else if (flow.outcome.status === 'pending') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    try {
      const result = await flow.promise;
      await flow.closeListener();
      return result;
    } catch (error) {
      await flow.closeListener();
      throw error;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (flow.retentionTimer !== undefined) {
        clearTimeout(flow.retentionTimer);
      }
      this.flows.delete(flowId);
    }
  }

  async cancelFlow(pluginId: string, flowId: string): Promise<void> {
    const flow = this.flows.get(flowId);
    if (!flow || flow.pluginId !== pluginId) return;
    flow.settleRejected(
      new PluginExternalAuthError('CANCELLED', 'External authentication was cancelled'),
    );
    if (flow.retentionTimer !== undefined) {
      clearTimeout(flow.retentionTimer);
    }
    this.flows.delete(flowId);
    await flow.closeListener();
  }

  async closeAll(): Promise<void> {
    const all = [...this.flows.values()];
    this.flows.clear();
    await Promise.all(
      all.map(async (flow) => {
        if (flow.retentionTimer !== undefined) {
          clearTimeout(flow.retentionTimer);
        }
        flow.settleRejected(
          new PluginExternalAuthError('CANCELLED', 'External authentication service stopped'),
        );
        await flow.closeListener();
      }),
    );
  }
}
