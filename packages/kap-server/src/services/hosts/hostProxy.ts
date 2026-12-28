import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { WebSocketServer, type RawData } from 'ws';

import {
  isVisibleToClient,
  parseVisibility,
  visibilityClientKind,
  type ClientKind,
  type VisibilityClientKind,
} from '@moonshot-ai/agent-core-v2';

import { errEnvelope } from '../../envelope';
import {
  SERVER_SHUTTING_DOWN_MESSAGE,
  serverShutdownSignalOf,
} from '../../lib/clientDisconnect';
import { CALLER_CLIENT_KIND_HEADER } from '../../lib/requestClientKind';
import { ErrorCode } from '../../protocol/error-codes';
import { HOST_RPC_MAX_BODY_BYTES } from '../../transport/jsonlRpcStream';
import { selectWsBearerProtocol } from '../../transport/ws/bearerProtocol';
import type { HostBridgeManager } from './hostBridgeManager';
import { HostRequestError, type HostSession } from './hostSession';

type HostConnections = Pick<HostBridgeManager, 'session' | 'connect'>;

const PROXY_PATH = /^\/api\/v1\/hosts\/([^/?]+)\/proxy(\/[^?]*)?(\?.*)?$/;
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const STRIPPED_REQUEST_HEADERS = new Set([
  'host',
  'origin',
  'referer',
  'authorization',
  'cookie',
  CALLER_CLIENT_KIND_HEADER,
]);

function bodyTooLarge(): HostRequestError {
  return new HostRequestError(
    'body_too_large',
    `HTTP body exceeds the ${String(HOST_RPC_MAX_BODY_BYTES)} byte host proxy limit`,
  );
}

export interface HostProxyTarget {
  readonly hostId: string;
  readonly path: string;
}

export function matchHostProxyPath(url: string): HostProxyTarget | undefined {
  const match = PROXY_PATH.exec(url);
  if (match === null) return undefined;
  let hostId: string;
  try {
    hostId = decodeURIComponent(match[1]!);
  } catch {
    return undefined;
  }
  return { hostId, path: `${match[2] ?? '/'}${match[3] ?? ''}` };
}

export function upstreamHeaders(
  headers: IncomingHttpHeaders,
  clientKind?: ClientKind,
): IncomingHttpHeaders {
  const forwarded: IncomingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (!HOP_BY_HOP.has(lower) && !STRIPPED_REQUEST_HEADERS.has(lower)) forwarded[name] = value;
  }
  forwarded['host'] = '127.0.0.1';
  forwarded[CALLER_CLIENT_KIND_HEADER] = clientKind;
  return forwarded;
}

function proxyRequestTimeout(method: string, path: string): number | undefined {
  if (method === 'POST' && /^\/api\/v1\/feedback\/\d+\/attachments(?:\/session)?(?:\?|$)/.test(path)) return Infinity;
  return /^\/api\/v1\/sessions\/[^/]+\/export(?:\?|$)/.test(path) ? 5 * 60_000 : undefined;
}

async function resolveSession(
  manager: HostConnections,
  hostId: string,
): Promise<HostSession> {
  return manager.session(hostId) ?? manager.connect(hostId);
}

async function proxyHttp(
  manager: HostConnections,
  req: FastifyRequest,
  reply: FastifyReply,
  clientKind?: ClientKind,
): Promise<void> {
  const target = matchHostProxyPath(req.raw.url ?? '');
  if (target === undefined) {
    await reply.code(404).send(errEnvelope(ErrorCode.ENVIRONMENT_NOT_FOUND, 'unknown host route', req.id));
    return;
  }
  const cancellation = new AbortController();
  const shutdown = serverShutdownSignalOf(reply.raw);
  const cancel = (): void => {
    cancellation.abort();
  };
  const onReqClose = (): void => {
    if (!req.raw.readableEnded) cancel();
  };
  const onReplyClose = (): void => {
    if (!reply.raw.writableFinished) cancel();
  };
  req.raw.once('aborted', cancel);
  req.raw.once('close', onReqClose);
  reply.raw.once('close', onReplyClose);
  shutdown?.addEventListener('abort', cancel, { once: true });
  if (reply.raw.destroyed && !reply.raw.writableFinished) cancel();
  else if (shutdown?.aborted === true) cancel();
  try {
    if (cancellation.signal.aborted) {
      if (!reply.raw.destroyed) {
        await reply.code(shutdown?.aborted === true ? 503 : 499).send(
          errEnvelope(
            ErrorCode.ENVIRONMENT_UNAVAILABLE,
            shutdown?.aborted === true ? SERVER_SHUTTING_DOWN_MESSAGE : 'host request cancelled',
            req.id,
          ),
        );
      }
      return;
    }
    let session: HostSession;
    try {
      session = await new Promise<HostSession>((resolve, reject) => {
        const onAbort = (): void => {
          reject(new HostRequestError('cancelled', shutdown?.aborted === true ? SERVER_SHUTTING_DOWN_MESSAGE : 'host request cancelled'));
        };
        cancellation.signal.addEventListener('abort', onAbort, { once: true });
        void resolveSession(manager, target.hostId).then(
          (resolved) => {
            cancellation.signal.removeEventListener('abort', onAbort);
            resolve(resolved);
          },
          (error: unknown) => {
            cancellation.signal.removeEventListener('abort', onAbort);
            reject(error instanceof Error ? error : new Error(String(error)));
          },
        );
      });
    } catch (error) {
      if (!reply.raw.destroyed) {
        const shuttingDown = shutdown?.aborted === true;
        const message = shuttingDown
          ? SERVER_SHUTTING_DOWN_MESSAGE
          : error instanceof Error
            ? error.message
            : String(error);
        await reply.code(shuttingDown ? 503 : 502).send(
          errEnvelope(ErrorCode.ENVIRONMENT_UNAVAILABLE, message, req.id),
        );
      }
      return;
    }
    const request = async (): Promise<void> => {
      const declaredLength = Number(req.headers['content-length'] ?? 0);
      if (declaredLength > HOST_RPC_MAX_BODY_BYTES) throw bodyTooLarge();
      const chunks: Buffer[] = [];
      let size = 0;
      if (!req.raw.readableEnded) {
        const abortBodyRead = (): void => {
          if (!req.raw.readableEnded && !req.raw.destroyed) req.raw.destroy();
        };
        cancellation.signal.addEventListener('abort', abortBodyRead, { once: true });
        try {
          if (cancellation.signal.aborted) {
            throw new HostRequestError('cancelled', shutdown?.aborted === true ? SERVER_SHUTTING_DOWN_MESSAGE : 'host request cancelled');
          }
          for await (const chunk of req.raw) {
            if (cancellation.signal.aborted) {
              throw new HostRequestError('cancelled', shutdown?.aborted === true ? SERVER_SHUTTING_DOWN_MESSAGE : 'host request cancelled');
            }
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += buffer.length;
            if (size > HOST_RPC_MAX_BODY_BYTES) throw bodyTooLarge();
            chunks.push(buffer);
          }
        } catch (error) {
          if (cancellation.signal.aborted) {
            throw new HostRequestError('cancelled', shutdown?.aborted === true ? SERVER_SHUTTING_DOWN_MESSAGE : 'host request cancelled');
          }
          throw error;
        } finally {
          cancellation.signal.removeEventListener('abort', abortBodyRead);
        }
      }
      if (cancellation.signal.aborted) {
        throw new HostRequestError('cancelled', shutdown?.aborted === true ? SERVER_SHUTTING_DOWN_MESSAGE : 'host request cancelled');
      }
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const response = await session.request({
        method: req.method,
        path: target.path,
        headers: upstreamHeaders(req.headers, clientKind),
        body,
        signal: cancellation.signal,
        timeoutMs: proxyRequestTimeout(req.method, target.path),
      });
      for (const [name, value] of Object.entries(response.headers)) {
        if (value !== undefined && !HOP_BY_HOP.has(name.toLowerCase())) {
          reply.header(name, value);
        }
      }
      if (!reply.raw.destroyed) await reply.code(response.status).send(response.body);
    };
    try {
      await request();
    } catch (error) {
      if (reply.raw.destroyed) return;
      if (shutdown?.aborted === true && error instanceof HostRequestError && error.failure === 'cancelled') {
        await reply.code(503).send(
          errEnvelope(ErrorCode.ENVIRONMENT_UNAVAILABLE, SERVER_SHUTTING_DOWN_MESSAGE, req.id),
        );
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof HostRequestError && error.failure === 'body_too_large') {
        await reply.code(413).send(errEnvelope(ErrorCode.FILE_TOO_LARGE, message, req.id));
        return;
      }
      const status = error instanceof HostRequestError && error.failure === 'timeout' ? 504 : 502;
      const cancelled = error instanceof HostRequestError && error.failure === 'cancelled';
      await reply.code(cancelled ? 499 : status).send(
        errEnvelope(ErrorCode.ENVIRONMENT_UNAVAILABLE, message, req.id),
      );
    }
  } finally {
    req.raw.off('aborted', cancel);
    req.raw.off('close', onReqClose);
    reply.raw.off('close', onReplyClose);
    shutdown?.removeEventListener('abort', cancel);
  }
}

export function registerHostProxyRoutes(
  app: FastifyInstance,
  manager: HostConnections,
  clientKind?: ClientKind,
): void {
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_req, payload, done) => {
      done(null, payload);
    });
    for (const url of ['/api/v1/hosts/:id/proxy', '/api/v1/hosts/:id/proxy/*']) {
      scope.route({
        method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
        url,
        handler: async (req, reply) => {
          await proxyHttp(manager, req, reply, clientKind);
        },
      });
    }
  });
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function parseFrame(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function shouldForwardHostEvent(
  frame: Record<string, unknown>,
  view: VisibilityClientKind | undefined,
  subscribedSessions: ReadonlySet<string>,
): boolean {
  if (frame['type'] === 'session') {
    const session = frame['session'] as { id?: unknown; visibility?: unknown } | undefined;
    if (isVisibleToClient(parseVisibility(session?.visibility), view)) return true;
    return (
      frame['change'] === 'deleted' &&
      typeof session?.id === 'string' &&
      subscribedSessions.has(session.id)
    );
  }
  if (frame['type'] === 'workspace') {
    const workspace = frame['workspace'] as { visibility?: unknown } | undefined;
    return isVisibleToClient(parseVisibility(workspace?.visibility), view);
  }
  return true;
}

const proxyWss = new WebSocketServer({
  noServer: true,
  handleProtocols: selectWsBearerProtocol,
  maxPayload: HOST_RPC_MAX_BODY_BYTES,
});

export async function proxyHostWebSocket(
  manager: HostBridgeManager,
  target: HostProxyTarget,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  clientKind?: ClientKind,
): Promise<void> {
  let session: HostSession;
  try {
    session = await resolveSession(manager, target.hostId);
  } catch {
    socket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  proxyWss.handleUpgrade(req, socket, head, (ws) => {
    let closed = false;
    const view = visibilityClientKind(clientKind);
    const subscribedSessions = new Set<string>();
    const upstream = session.openWebSocket(target.path, {
      onMessage: (data) => {
        if (closed || ws.readyState !== ws.OPEN) return;
        const frame = parseFrame(data);
        if (frame !== undefined && !shouldForwardHostEvent(frame, view, subscribedSessions)) return;
        ws.send(data);
      },
      onClose: (code, reason) => {
        if (closed) return;
        closed = true;
        try {
          ws.close(code ?? 1000, reason);
        } catch {
          ws.terminate();
        }
      },
      onBackpressure: (blocked) => {
        if (!closed) {
          if (blocked) ws.pause();
          else ws.resume();
        }
      },
    });
    ws.on('message', (data: RawData) => {
      const raw = rawDataToString(data);
      const frame = parseFrame(raw);
      const sessionId = frame?.['session_id'];
      if (typeof sessionId === 'string') {
        if (frame?.['type'] === 'subscribe') subscribedSessions.add(sessionId);
        else if (frame?.['type'] === 'unsubscribe' && frame['agent_ids'] === undefined) {
          subscribedSessions.delete(sessionId);
        }
      }
      upstream.send(raw);
    });
    ws.on('close', (code, reason) => {
      if (closed) return;
      closed = true;
      upstream.close(code, reason.toString('utf8'));
    });
    ws.on('error', () => {
      if (closed) return;
      closed = true;
      upstream.close(1011, 'client error');
    });
  });
}
