import { MAIN_AGENT_ID, type ClientKind, type Scope } from '@moonshot-ai/agent-core-v2';
import { subscribeMessageSchema, unsubscribeMessageSchema } from '../../../protocol/ws-control';
import { ulid } from 'ulid';
import type { RawData, WebSocket } from 'ws';

import { ErrorCode } from '../../../protocol/error-codes';
import { mapError } from '../../errors';
import { HOST_BRIDGE_REMOTE_ADDRESS } from '../../jsonlRpcStream';
import type { IConnectionRegistry } from '../connectionRegistry';
import {
  PLUGIN_WS_COMMAND_TYPES,
  PLUGIN_WS_REPLY_TYPES,
  PluginWsBridge,
} from './pluginRequests';
import { buildPing, buildResponse } from './protocol';
import type {
  BroadcastDelivery,
  BroadcastFrame,
  BroadcastTarget,
  SessionEventBroadcaster,
} from './sessionEventBroadcaster';
import { TaskRequests, type TaskSource } from './taskRequests';

const COMMAND_TYPES: ReadonlySet<string> = new Set([
  'subscribe',
  'unsubscribe',
  'task.watch',
  'task.unwatch',
  'task.stop',
  'task.background',
]);
const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const HEARTBEAT_MISS_LIMIT = 2;
const HEARTBEAT_STALL_FACTOR = 1.25;

const DEFAULT_FLUSH_INTERVAL_MS = 16;
const DEFAULT_MAX_BATCH_SIZE = 64;
const DEFAULT_HIGH_WATER_MARK_BYTES = 1 << 20;
const DEFAULT_BACKPRESSURE_RETRY_MS = 5;
const DEFAULT_BACKPRESSURE_MAX_DELAY_MS = 100;

interface InboundFrame {
  type: string;
  request_id?: unknown;
  debug_context?: unknown;
}

export interface WsConnectionV1Options {
  readonly socket: WebSocket;
  readonly core?: Scope;
  readonly broadcaster: SessionEventBroadcaster;
  readonly taskSource: TaskSource;
  readonly connectionRegistry: IConnectionRegistry;
  readonly remoteAddress: string | null;
  readonly userAgent: string | null;
  readonly clientKind?: ClientKind;
  readonly flushIntervalMs?: number;
  readonly maxBatchSize?: number;
  readonly highWaterMarkBytes?: number;
  readonly heartbeatIntervalMs?: number;
}

export class WsConnectionV1 implements BroadcastTarget {
  readonly id: string;
  readonly connectedAt: string;
  readonly remoteAddress: string | null;
  readonly userAgent: string | null;
  readonly viaHostBridge: boolean;
  readonly clientKind: ClientKind | undefined;

  private readonly socket: WebSocket;
  private readonly broadcaster: SessionEventBroadcaster;
  private readonly flushIntervalMs: number;
  private readonly maxBatchSize: number;
  private readonly highWaterMarkBytes: number;
  private readonly heartbeatIntervalMs: number;
  private readonly taskRequests: TaskRequests;
  private readonly pluginBridge: PluginWsBridge | undefined;

  private closed = false;
  private controlQueue: Promise<void> = Promise.resolve();

  private outbound: unknown[] = [];
  private flushTimer?: ReturnType<typeof setTimeout>;
  private backpressureRetryTimer?: ReturnType<typeof setTimeout>;
  private backpressureSince?: number;

  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private lastHeartbeatAt = performance.now();
  private lastInboundAt = performance.now();

  constructor(opts: WsConnectionV1Options) {
    this.id = `conn_${ulid()}`;
    this.connectedAt = new Date().toISOString();
    this.remoteAddress = opts.remoteAddress;
    this.viaHostBridge = opts.remoteAddress === HOST_BRIDGE_REMOTE_ADDRESS;
    this.userAgent = opts.userAgent;
    this.clientKind = opts.clientKind;
    this.socket = opts.socket;
    this.broadcaster = opts.broadcaster;
    this.flushIntervalMs = opts.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.maxBatchSize = opts.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
    this.highWaterMarkBytes = opts.highWaterMarkBytes ?? DEFAULT_HIGH_WATER_MARK_BYTES;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.taskRequests = new TaskRequests(opts.taskSource, {
      respond: (requestId, code, msg, task) => {
        this.sendImmediateFrame(buildResponse(requestId, code, msg, task));
      },
      output: (frame) => {
        this.sendSubscribedFrame(frame);
      },
    });
    this.pluginBridge =
      opts.core === undefined
        ? undefined
        : new PluginWsBridge(this.id, opts.core, {
            respond: (requestId, code, msg) => {
              this.respond(requestId, code, msg);
            },
            sendFrame: (frame) => {
              this.sendImmediateFrame(frame);
            },
          });

    this.socket.on('message', (data: RawData) => this.onMessage(data));
    this.socket.on('close', () => this.onClose());
    this.socket.on('error', () => this.onClose());

    opts.connectionRegistry.add(this);
    this.broadcaster.addGlobalTarget(this);
    this.heartbeatTimer = setInterval(() => {
      this.onHeartbeat();
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  get subscriptionSessionIds(): readonly string[] {
    return this.broadcaster.sessionsOf(this);
  }

  send(frame: BroadcastFrame, delivery: BroadcastDelivery = 'subscription'): void {
    if (delivery === 'immediate') this.sendImmediateFrame(frame);
    else this.sendSubscribedFrame(frame);
  }

  private onMessage(data: RawData): void {
    if (this.closed) return;
    let frame: InboundFrame;
    try {
      frame = JSON.parse(rawDataToString(data)) as InboundFrame;
    } catch {
      return;
    }
    if (typeof frame?.type !== 'string') return;
    this.lastInboundAt = performance.now();
    if (PLUGIN_WS_REPLY_TYPES.has(frame.type)) {
      this.pluginBridge?.handleReply(frame);
      return;
    }
    const isPluginCommand = PLUGIN_WS_COMMAND_TYPES.has(frame.type);
    if (!COMMAND_TYPES.has(frame.type) && !isPluginCommand) return;

    const requestId = frame.request_id;
    if (typeof requestId !== 'string' || requestId.length === 0) {
      this.close(1008, 'invalid message');
      return;
    }
    if (isPluginCommand) {
      if (this.pluginBridge === undefined) {
        this.respond(requestId, ErrorCode.INTERNAL_ERROR, 'plugin runtime bridge unavailable');
        return;
      }
      this.enqueueControl(() => this.pluginBridge!.handleCommand(requestId, frame));
      return;
    }
    if (frame.type === 'subscribe') {
      this.enqueueControl(() => this.onSubscribe(requestId, frame));
    } else if (frame.type === 'unsubscribe') {
      this.enqueueControl(() => this.onUnsubscribe(requestId, frame));
    } else {
      this.taskRequests.handle(requestId, frame);
    }
  }

  private enqueueControl(task: () => Promise<void>): void {
    this.controlQueue = this.controlQueue.then(task).catch(() => {
    });
  }

  private onHeartbeat(): void {
    const now = performance.now();
    const sinceLastHeartbeat = now - this.lastHeartbeatAt;
    this.lastHeartbeatAt = now;
    if (!this.heartbeatExpired(now)) {
      this.sendImmediateFrame(buildPing());
      return;
    }
    if (sinceLastHeartbeat > this.heartbeatIntervalMs * HEARTBEAT_STALL_FACTOR) {
      this.lastInboundAt = now;
      this.sendImmediateFrame(buildPing());
      return;
    }
    setImmediate(() => {
      if (this.closed) return;
      if (this.heartbeatExpired(performance.now())) {
        this.close(1001, 'heartbeat timeout');
        return;
      }
      this.sendImmediateFrame(buildPing());
    });
  }

  private heartbeatExpired(now: number): boolean {
    return now - this.lastInboundAt >= this.heartbeatIntervalMs * HEARTBEAT_MISS_LIMIT;
  }

  private async onSubscribe(requestId: string, frame: InboundFrame): Promise<void> {
    const parsed = subscribeMessageSchema.safeParse(frame);
    if (!parsed.success) {
      this.respond(requestId, ErrorCode.VALIDATION_FAILED, 'invalid subscribe message');
      return;
    }
    const { session_id: sid, agent_ids: agentIds } = parsed.data;
    try {
      await this.broadcaster.subscribe(sid, this, agentIds ?? [MAIN_AGENT_ID], () => {
        this.respond(requestId, ErrorCode.SUCCESS);
        this.broadcaster.sendPendingInteractions(sid, this);
      }, { debugContext: frame.debug_context === true });
    } catch (error) {
      const failure = mapError(error, requestId);
      this.respond(requestId, failure.code, failure.msg);
      return;
    }
    if (this.closed) this.broadcaster.removeTarget(this);
  }

  private async onUnsubscribe(requestId: string, frame: InboundFrame): Promise<void> {
    const parsed = unsubscribeMessageSchema.safeParse(frame);
    if (!parsed.success) {
      this.respond(requestId, ErrorCode.VALIDATION_FAILED, 'invalid unsubscribe message');
      return;
    }
    this.broadcaster.unsubscribe(parsed.data.session_id, this, parsed.data.agent_ids);
    this.respond(requestId, ErrorCode.SUCCESS);
  }

  private respond(requestId: string, code: number, msg?: string): void {
    this.sendImmediateFrame(buildResponse(requestId, code, msg));
  }

  private sendSubscribedFrame(msg: unknown): void {
    if (this.closed) return;
    this.outbound.push(msg);
    if (this.outbound.length >= this.maxBatchSize) {
      this.flush();
      return;
    }
    this.scheduleFlush();
  }

  private sendImmediateFrame(msg: unknown): void {
    if (this.closed) return;
    this.outbound.push(msg);
    this.flush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== undefined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, this.flushIntervalMs);
    this.flushTimer.unref?.();
  }

  private flush(force = false): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (this.outbound.length === 0) return;
    if (this.closed || this.socket.readyState !== this.socket.OPEN) {
      this.outbound = [];
      return;
    }

    if (!force && this.socket.bufferedAmount > this.highWaterMarkBytes) {
      this.deferForBackpressure();
      return;
    }
    this.backpressureSince = undefined;

    const frames = this.outbound;
    this.outbound = [];
    for (const frame of frames) {
      if (this.closed || this.socket.readyState !== this.socket.OPEN) return;
      try {
        this.socket.send(JSON.stringify(frame));
      } catch {
      }
    }
  }

  private deferForBackpressure(): void {
    const now = Date.now();
    if (this.backpressureSince === undefined) this.backpressureSince = now;
    if (now - this.backpressureSince >= DEFAULT_BACKPRESSURE_MAX_DELAY_MS) {
      this.flush(true);
      return;
    }
    if (this.backpressureRetryTimer !== undefined) return;
    this.backpressureRetryTimer = setTimeout(() => {
      this.backpressureRetryTimer = undefined;
      this.flush();
    }, DEFAULT_BACKPRESSURE_RETRY_MS);
    this.backpressureRetryTimer.unref?.();
  }

  close(code = 1000, reason?: string): void {
    if (this.closed) return;
    this.flush(true);
    try {
      this.socket.close(code, reason);
    } catch {
    }
  }

  private onClose(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
    if (this.backpressureRetryTimer !== undefined) clearTimeout(this.backpressureRetryTimer);
    if (this.heartbeatTimer !== undefined) clearInterval(this.heartbeatTimer);
    this.outbound = [];
    this.taskRequests.dispose();
    this.pluginBridge?.dispose();
    this.broadcaster.removeTarget(this);
  }
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data as ArrayBuffer).toString('utf8');
}
