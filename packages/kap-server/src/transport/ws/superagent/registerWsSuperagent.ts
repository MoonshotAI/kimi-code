import { randomUUID } from 'node:crypto';

import type { Scope } from '@moonshot-ai/agent-core-v2';
import type { RawData, WebSocket } from 'ws';
import { WebSocketServer } from 'ws';

import { SYSTEM_CLOCK, type Clock, type TimerHandle } from '../../../lib/clock';
import { ErrorCode } from '../../../protocol/error-codes';
import {
  resolveSuperAgentService,
  superAgentSnapshotPayload,
  SUPERAGENT_SNAPSHOT_INTERVAL_MS,
  type SuperAgentSnapshotPayload,
  type SuperAgentSnapshotReader,
} from '../../../routes/superagent';
import { selectWsBearerProtocol } from '../bearerProtocol';
import type { ConnectionLike, IConnectionRegistry } from '../connectionRegistry';
import type { BroadcastLogger } from '../v1/sessionEventBroadcaster';

export const WS_SUPERAGENT_PATH = '/api/v1/superagent/ws';

export const SUPERAGENT_WS_HEARTBEAT_INTERVAL_MS = 10_000;

export const SUPERAGENT_WS_IDLE_TIMEOUT_MS = 20_000;

export const SUPERAGENT_WS_UNAVAILABLE_CLOSE_CODE = 1011;

export const SUPERAGENT_WS_DEFER_BUFFERED_BYTES = 512 * 1024;

export const SUPERAGENT_WS_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

export interface SuperAgentSnapshotFrame {
  readonly type: 'superagent.snapshot';
  readonly data: SuperAgentSnapshotPayload;
}

export interface SuperAgentUnavailableFrame {
  readonly type: 'superagent.unavailable';
  readonly code: number;
}

export interface SuperAgentAttentionFrameData {
  readonly attention_id: string;
  readonly ticket_id: string;
  readonly title: string;
  readonly question: string;
}

export interface SuperAgentAttentionFrame {
  readonly type: 'superagent.attention';
  readonly data: SuperAgentAttentionFrameData;
}

export interface SuperAgentPongFrame {
  readonly type: 'pong';
}

const PONG_FRAME: SuperAgentPongFrame = { type: 'pong' };

export const SUPERAGENT_PONG_FRAME = JSON.stringify(PONG_FRAME);

export function formatSuperAgentSnapshotFrame(payload: SuperAgentSnapshotPayload): string {
  const frame: SuperAgentSnapshotFrame = { type: 'superagent.snapshot', data: payload };
  return JSON.stringify(frame);
}

export function formatSuperAgentAttentionFrame(data: SuperAgentAttentionFrameData): string {
  const frame: SuperAgentAttentionFrame = { type: 'superagent.attention', data };
  return JSON.stringify(frame);
}

export function formatSuperAgentUnavailableFrame(
  code: number = ErrorCode.SUPERAGENT_UNAVAILABLE,
): string {
  const frame: SuperAgentUnavailableFrame = { type: 'superagent.unavailable', code };
  return JSON.stringify(frame);
}

export interface RegisterWsSuperagentOptions {
  readonly logger?: BroadcastLogger;
  readonly intervalMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly idleTimeoutMs?: number;
  readonly resolveService?: () => SuperAgentSnapshotReader | undefined;
  readonly clock?: Clock;
  readonly registry?: IConnectionRegistry;
  readonly deferBufferedBytes?: number;
  readonly maxBufferedBytes?: number;
}

interface SnapshotStreamOptions {
  readonly logger?: BroadcastLogger;
  readonly remoteAddress: string | null;
  readonly intervalMs: number;
  readonly heartbeatIntervalMs: number;
  readonly idleTimeoutMs: number;
  readonly clock: Clock;
  readonly snapshot: () => SuperAgentSnapshotPayload;
  readonly deferBufferedBytes: number;
  readonly maxBufferedBytes: number;
}

interface SnapshotCache {
  read(service: SuperAgentSnapshotReader, now: number): SuperAgentSnapshotPayload;
}

function createSnapshotCache(ttlMs: number): SnapshotCache {
  let entry:
    | {
        readonly service: SuperAgentSnapshotReader;
        readonly at: number;
        readonly payload: SuperAgentSnapshotPayload;
      }
    | undefined;
  return {
    read(service, now) {
      if (entry !== undefined && entry.service === service && now - entry.at < ttlMs) {
        return entry.payload;
      }
      const payload = superAgentSnapshotPayload(service, now);
      entry = { service, at: now, payload };
      return payload;
    },
  };
}

export function registerWsSuperagent(
  core: Scope,
  opts: RegisterWsSuperagentOptions = {},
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, handleProtocols: selectWsBearerProtocol });
  const clock = opts.clock ?? SYSTEM_CLOCK;
  const intervalMs = opts.intervalMs ?? SUPERAGENT_SNAPSHOT_INTERVAL_MS;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? SUPERAGENT_WS_HEARTBEAT_INTERVAL_MS;
  const idleTimeoutMs = opts.idleTimeoutMs ?? SUPERAGENT_WS_IDLE_TIMEOUT_MS;
  const deferBufferedBytes = opts.deferBufferedBytes ?? SUPERAGENT_WS_DEFER_BUFFERED_BYTES;
  const maxBufferedBytes = opts.maxBufferedBytes ?? SUPERAGENT_WS_MAX_BUFFERED_BYTES;
  const resolveService = opts.resolveService ?? (() => resolveSuperAgentService(core));
  const snapshots = createSnapshotCache(Math.max(1, Math.floor(intervalMs / 2)));

  wss.on('connection', (socket, req) => {
    const remoteAddress = req.socket.remoteAddress ?? null;
    const connectionId = `superagent-${randomUUID()}`;
    const connection: ConnectionLike = {
      id: connectionId,
      connectedAt: new Date().toISOString(),
      remoteAddress,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      subscriptionSessionIds: [],
      close: (code, reason) => {
        try {
          socket.close(code, reason);
        } catch {
          socket.terminate();
        }
      },
    };
    opts.registry?.add(connection);
    socket.once('close', () => {
      opts.registry?.remove(connectionId);
    });
    let service: SuperAgentSnapshotReader | undefined;
    try {
      service = resolveService();
    } catch (error) {
      opts.logger?.warn(
        { err: error, remoteAddress },
        'superagent websocket service resolution failed',
      );
      service = undefined;
    }
    if (service === undefined) {
      socket.on('error', (error: unknown) => {
        opts.logger?.warn(
          { err: error, remoteAddress },
          'superagent websocket failed after the unavailable frame',
        );
      });
      socket.send(formatSuperAgentUnavailableFrame());
      socket.close(SUPERAGENT_WS_UNAVAILABLE_CLOSE_CODE, 'superagent unavailable');
      return;
    }
    const reader = service;
    streamSnapshots(socket, {
      logger: opts.logger,
      remoteAddress,
      intervalMs,
      heartbeatIntervalMs,
      idleTimeoutMs,
      clock,
      snapshot: () => snapshots.read(reader, clock.now()),
      deferBufferedBytes,
      maxBufferedBytes,
    });
  });

  return wss;
}

function streamSnapshots(socket: WebSocket, opts: SnapshotStreamOptions): void {
  let closed = false;
  let lastInboundAt = opts.clock.monotonicNow();
  let snapshotTimer: TimerHandle | undefined;
  let heartbeatTimer: TimerHandle | undefined;
  let seenAttention = new Set<string>();
  let baseline = false;

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    if (snapshotTimer !== undefined) opts.clock.clearInterval(snapshotTimer);
    if (heartbeatTimer !== undefined) opts.clock.clearInterval(heartbeatTimer);
    socket.off('message', onMessage);
    socket.off('pong', onPong);
    socket.off('close', cleanup);
  };

  const onPong = (): void => {
    lastInboundAt = opts.clock.monotonicNow();
  };

  const onMessage = (data: RawData): void => {
    lastInboundAt = opts.clock.monotonicNow();
    let frame: { type?: unknown };
    try {
      frame = JSON.parse(rawDataToString(data)) as { type?: unknown };
    } catch {
      return;
    }
    if (frame?.type === 'ping') socket.send(SUPERAGENT_PONG_FRAME);
  };

  const attentionFrames = (payload: SuperAgentSnapshotPayload): string[] => {
    const pending = payload.tickets.flatMap((ticket) =>
      ticket.attention_id === undefined || ticket.attention_question === undefined
        ? []
        : [
            {
              attention_id: ticket.attention_id,
              ticket_id: ticket.id,
              title: ticket.title,
              question: ticket.attention_question,
            },
          ],
    );
    const current = new Set<string>();
    if (!baseline) {
      baseline = true;
      for (const entry of pending) current.add(entry.attention_id);
      seenAttention = current;
      return [];
    }
    const frames: string[] = [];
    for (const entry of pending) {
      current.add(entry.attention_id);
      if (seenAttention.has(entry.attention_id)) continue;
      frames.push(formatSuperAgentAttentionFrame(entry));
    }
    seenAttention = current;
    return frames;
  };

  const sendSnapshot = (): void => {
    if (closed) return;
    if (socket.readyState !== socket.OPEN) {
      cleanup();
      return;
    }
    const bufferedAmount = socket.bufferedAmount;
    if (bufferedAmount >= opts.maxBufferedBytes) {
      opts.logger?.warn(
        { remoteAddress: opts.remoteAddress, bufferedAmount },
        'superagent websocket client is not draining; terminating the connection',
      );
      cleanup();
      socket.terminate();
      return;
    }
    if (bufferedAmount >= opts.deferBufferedBytes) return;
    try {
      const payload = opts.snapshot();
      socket.send(formatSuperAgentSnapshotFrame(payload));
      for (const frame of attentionFrames(payload)) socket.send(frame);
    } catch (error) {
      opts.logger?.warn(
        { err: error, remoteAddress: opts.remoteAddress },
        'superagent snapshot frame failed',
      );
      cleanup();
      socket.terminate();
    }
  };

  const onHeartbeat = (): void => {
    if (closed) return;
    if (opts.clock.monotonicNow() - lastInboundAt >= opts.idleTimeoutMs) {
      cleanup();
      socket.terminate();
      return;
    }
    socket.ping();
  };

  socket.on('message', onMessage);
  socket.on('pong', onPong);
  socket.on('close', cleanup);
  socket.on('error', cleanup);

  sendSnapshot();
  if (closed) return;
  snapshotTimer = opts.clock.setInterval(sendSnapshot, opts.intervalMs);
  snapshotTimer.unref?.();
  heartbeatTimer = opts.clock.setInterval(onHeartbeat, opts.heartbeatIntervalMs);
  heartbeatTimer.unref?.();
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}
