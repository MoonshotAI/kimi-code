import {
  IAgentLifecycleService,
  IAgentTaskHistoryService,
  IAgentTaskOutputService,
  IAgentToolExecutorService,
  resumeSessionById,
  type AgentTaskOutputChunk,
  type AgentTaskOutputTail,
  type IDisposable,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { agentTaskInfo } from '@moonshot-ai/agent-core-v2/features/task/agent/handler';
import type { AgentTaskInfo } from '@moonshot-ai/agent-core-v2/features/task/agent/types';
import { userCancellationReason } from '@moonshot-ai/agent-core-v2/_base/utils/abort';
import { acquireAgent } from '@moonshot-ai/agent-core-v2/session/agentLifecycle/agentAccess';

import { ErrorCode } from '../../../protocol/error-codes';
import {
  TASK_OUTPUT_DEFAULT_TAIL_BYTES,
  taskBackgroundMessageSchema,
  taskStopMessageSchema,
  taskUnwatchMessageSchema,
  taskWatchMessageSchema,
  type TaskOutputMessage,
  type TaskState,
  type TaskWatchMessage,
} from '../../../protocol/ws-task';
import { toTaskState } from './taskState';

interface TaskChannel {
  readonly executor: IAgentToolExecutorService;
  readonly history: IAgentTaskHistoryService;
  readonly outputs: IAgentTaskOutputService;
}

export type TaskSourceResult =
  | { readonly kind: 'session_not_found' }
  | { readonly kind: 'task_not_found' }
  | {
      readonly kind: 'found';
      readonly channel: TaskChannel;
      readonly lease?: IDisposable & { allowReclaim?(): void };
      readonly onClose?: (listener: () => void) => IDisposable;
    };

export type TaskSource = (
  sessionId: string,
  agentId: string,
  taskId: string,
) => Promise<TaskSourceResult>;

export function createTaskSource(core: Scope): TaskSource {
  return async (sessionId, agentId, taskId) => {
    const session = await resumeSessionById(core.accessor, sessionId);
    if (session === undefined) return { kind: 'session_not_found' };
    const lease = await acquireAgent(session, agentId, 'read');
    if (!lease) return { kind: 'task_not_found' };
    try {
      const { accessor } = lease.handle;
      const channel = {
        executor: accessor.get(IAgentToolExecutorService),
        history: accessor.get(IAgentTaskHistoryService),
        outputs: accessor.get(IAgentTaskOutputService),
      };
      if (taskInfo(channel, taskId) === undefined) {
        lease.dispose();
        return { kind: 'task_not_found' };
      }
      const lifecycle = session.accessor.get(IAgentLifecycleService);
      return {
        kind: 'found', channel, lease,
        onClose: (listener) => lifecycle.onWillClose((agent) => {
          if (agent.agentId === agentId && agent.generation === lease.generation) listener();
        }),
      };
    } catch (error) {
      lease.dispose();
      throw error;
    }
  };
}

function taskInfo(channel: TaskChannel, taskId: string): AgentTaskInfo | undefined {
  const handler = channel.executor.handler(taskId);
  if (handler?.snapshot().fields.task !== undefined) return agentTaskInfo(handler);
  return channel.history.getTask(taskId);
}

export interface TaskRequestSink {
  respond(requestId: string, code: number, msg?: string, task?: TaskState): void;
  output(frame: TaskOutputMessage): void;
}

type TaskAddress = Pick<TaskWatchMessage, 'session_id' | 'agent_id' | 'task_id'>;

export class TaskRequests {
  private readonly watches = new Map<string, IDisposable>();
  private readonly queues = new Map<string, Promise<void>>();
  private disposed = false;

  constructor(
    private readonly source: TaskSource,
    private readonly sink: TaskRequestSink,
  ) {}

  handle(requestId: string, frame: unknown): void {
    const watch = taskWatchMessageSchema.safeParse(frame);
    if (watch.success) {
      this.enqueue(watchKey(watch.data), () => this.watch(watch.data));
      return;
    }
    const unwatch = taskUnwatchMessageSchema.safeParse(frame);
    if (unwatch.success) {
      const key = watchKey(unwatch.data);
      this.enqueue(key, async () => {
        if (this.disposed) return;
        this.unwatch(key);
        this.sink.respond(requestId, ErrorCode.SUCCESS);
      });
      return;
    }
    const stop = taskStopMessageSchema.safeParse(frame);
    if (stop.success) {
      this.enqueue(watchKey(stop.data), () =>
        this.command(requestId, stop.data, async ({ executor }, taskId) => {
          const handler = executor.handler(taskId);
          if (handler === undefined) return undefined;
          await handler.stop(userCancellationReason().message);
          return agentTaskInfo(handler);
        }),
      );
      return;
    }
    const background = taskBackgroundMessageSchema.safeParse(frame);
    if (background.success) {
      this.enqueue(watchKey(background.data), () =>
        this.command(
          requestId,
          background.data,
          async ({ executor }, taskId) => {
            const handler = executor.handler(taskId);
            handler?.detach();
            return handler === undefined ? undefined : agentTaskInfo(handler);
          },
          (info) =>
            info.status === 'running' && info.detached === false
              ? { code: ErrorCode.TASK_NOT_DETACHABLE, msg: 'task cannot be moved to the background' }
              : undefined,
        ),
      );
      return;
    }
    this.sink.respond(requestId, ErrorCode.VALIDATION_FAILED, 'invalid task message');
  }

  dispose(): void {
    this.disposed = true;
    for (const watch of this.watches.values()) watch.dispose();
    this.watches.clear();
  }

  private enqueue(key: string, run: () => Promise<void>): void {
    const next = (this.queues.get(key) ?? Promise.resolve()).then(run).catch(() => undefined);
    this.queues.set(key, next);
    void next.then(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
  }

  private async watch(request: TaskWatchMessage): Promise<void> {
    if (this.disposed) return;
    const { request_id: requestId, session_id: sessionId, agent_id: agentId, task_id: taskId } = request;
    const key = watchKey(request);
    this.unwatch(key);
    let responded = false;
    const fail = (code: number, msg: string): void => {
      this.unwatch(key);
      if (this.disposed || responded) return;
      responded = true;
      this.sink.respond(requestId, code, msg);
    };

    let resolved: TaskSourceResult;
    try {
      resolved = await this.source(sessionId, agentId, taskId);
    } catch {
      fail(ErrorCode.INTERNAL_ERROR, 'internal error');
      return;
    }
    if (resolved.kind === 'session_not_found') {
      fail(ErrorCode.SESSION_NOT_FOUND, 'session not found');
      return;
    }
    if (resolved.kind === 'task_not_found') {
      fail(ErrorCode.TASK_NOT_FOUND, 'task not found');
      return;
    }
    if (this.disposed) {
      resolved.lease?.dispose();
      return;
    }

    let close: IDisposable | undefined;
    let unobserve: (() => void) | undefined;
    let cancelRead!: () => void;
    const cancelled = new Promise<undefined>((resolve) => {
      cancelRead = () => resolve(undefined);
    });
    const watch = {
      dispose: () => {
        cancelRead();
        try {
          close?.dispose();
          unobserve?.();
        } finally {
          resolved.lease?.dispose();
        }
      },
    };
    this.watches.set(key, watch);
    try {
      close = resolved.onClose?.(() => {
        if (this.watches.get(key) === watch) fail(ErrorCode.TASK_NOT_FOUND, 'task not found');
      });
      const pending: AgentTaskOutputChunk[] = [];
      let live = false;
      const forward = (chunk: { readonly offset: number; readonly text: string }): void => {
        this.sink.output({
          type: 'task.output',
          session_id: sessionId,
          agent_id: agentId,
          task_id: taskId,
          offset: chunk.offset,
          text: chunk.text,
        });
      };
      const handler = resolved.channel.executor.handler(taskId);
      const outputs = resolved.channel.outputs;
      const cursor: { end?: number } = {};
      const onChunk = (chunk: AgentTaskOutputChunk): void => {
        if (live) forward(chunk);
        else pending.push(chunk);
      };
      unobserve = outputs.followTaskOutput !== undefined
        ? outputs.followTaskOutput(taskId, () => cursor.end, (text, offset) => onChunk({ taskId, offset, text }))
        : handler?.observe((event) => {
            if (event.type !== 'output') return;
            onChunk({ taskId, offset: event.offset, text: event.text });
          });

      let tail: AgentTaskOutputTail;
      try {
        const persisted = await Promise.race([
          outputs.readTaskOutputTail(taskId, request.tail_bytes ?? TASK_OUTPUT_DEFAULT_TAIL_BYTES),
          cancelled,
        ]);
        if (this.watches.get(key) !== watch) return;
        if (persisted !== undefined) {
          tail = persisted;
        } else {
          const output = handler?.output(request.tail_bytes ?? TASK_OUTPUT_DEFAULT_TAIL_BYTES);
          const data = Buffer.from(output?.preview ?? '', 'utf-8');
          tail = { offset: (output?.totalBytes ?? 0) - data.byteLength, data };
        }
      } catch {
        if (this.watches.get(key) === watch) fail(ErrorCode.PERSISTENCE_FAILURE, 'task output unavailable');
        return;
      }
      resolved.lease?.allowReclaim?.();

      const first = firstChunk(tail.offset, tail.data, request.since_offset);
      cursor.end = first.end;
      const info = taskInfo(resolved.channel, taskId);
      const state = info === undefined ? undefined : toTaskState(info);
      responded = true;
      this.sink.respond(requestId, ErrorCode.SUCCESS, undefined, state);
      forward(first);
      for (const chunk of pending) {
        const rest = chunkAfter(chunk, first.end);
        if (rest !== undefined) forward(rest);
      }
      live = true;
    } catch {
      fail(ErrorCode.INTERNAL_ERROR, 'internal error');
    }
  }

  private async command(
    requestId: string,
    request: TaskAddress,
    run: (channel: TaskChannel, taskId: string) => Promise<AgentTaskInfo | undefined>,
    refuse?: (info: AgentTaskInfo) => { readonly code: number; readonly msg: string } | undefined,
  ): Promise<void> {
    if (this.disposed) return;
    let lease: IDisposable | undefined;
    try {
      const resolved = await this.source(request.session_id, request.agent_id, request.task_id);
      if (resolved.kind === 'found') lease = resolved.lease;
      if (this.disposed) return;
      if (resolved.kind === 'session_not_found') {
        this.sink.respond(requestId, ErrorCode.SESSION_NOT_FOUND, 'session not found');
        return;
      }
      if (resolved.kind === 'task_not_found') {
        this.sink.respond(requestId, ErrorCode.TASK_NOT_FOUND, 'task not found');
        return;
      }
      const info = (await run(resolved.channel, request.task_id)) ?? taskInfo(resolved.channel, request.task_id);
      const state = info === undefined ? undefined : toTaskState(info);
      const refusal = info === undefined ? undefined : refuse?.(info);
      if (refusal !== undefined) {
        this.sink.respond(requestId, refusal.code, refusal.msg, state);
        return;
      }
      this.sink.respond(requestId, ErrorCode.SUCCESS, undefined, state);
    } catch {
      this.sink.respond(requestId, ErrorCode.INTERNAL_ERROR, 'internal error');
    } finally {
      lease?.dispose();
    }
  }

  private unwatch(key: string): void {
    this.watches.get(key)?.dispose();
    this.watches.delete(key);
  }
}

function firstChunk(
  tailOffset: number,
  data: Uint8Array,
  sinceOffset: number | undefined,
): { readonly offset: number; readonly text: string; readonly end: number } {
  const stop = completeUtf8Length(data);
  let start = 0;
  if (
    sinceOffset !== undefined &&
    sinceOffset >= tailOffset &&
    sinceOffset <= tailOffset + stop &&
    isCharBoundary(data, sinceOffset - tailOffset)
  ) {
    start = sinceOffset - tailOffset;
  } else {
    while (start < stop && isUtf8Continuation(data[start]!)) start += 1;
  }
  return {
    offset: tailOffset + start,
    text: Buffer.from(data.buffer, data.byteOffset + start, stop - start).toString('utf-8'),
    end: tailOffset + stop,
  };
}

function chunkAfter(
  chunk: AgentTaskOutputChunk,
  end: number,
): { readonly offset: number; readonly text: string } | undefined {
  if (chunk.offset >= end) return chunk;
  const bytes = Buffer.from(chunk.text, 'utf-8');
  if (chunk.offset + bytes.byteLength <= end) return undefined;
  return { offset: end, text: bytes.subarray(end - chunk.offset).toString('utf-8') };
}

function completeUtf8Length(data: Uint8Array): number {
  let lead = data.byteLength - 1;
  while (lead >= 0 && data.byteLength - lead < 4 && isUtf8Continuation(data[lead]!)) lead -= 1;
  if (lead < 0) return data.byteLength;
  return lead + utf8SequenceLength(data[lead]!) <= data.byteLength ? data.byteLength : lead;
}

function utf8SequenceLength(leadByte: number): number {
  if (leadByte >= 0xf0) return 4;
  if (leadByte >= 0xe0) return 3;
  if (leadByte >= 0xc0) return 2;
  return 1;
}

function isCharBoundary(data: Uint8Array, index: number): boolean {
  return index >= data.byteLength || !isUtf8Continuation(data[index]!);
}

function isUtf8Continuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

function watchKey(address: TaskAddress): string {
  return `${address.session_id}\u0000${address.agent_id}\u0000${address.task_id}`;
}
