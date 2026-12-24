import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'pathe';

import type { UserMessage } from '@moonshot-ai/core/llm/message';

import { Disposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import type { ProjectMessageOrigin } from '#/agent/contextMemory/types';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { historyEntryFromContext } from '#/agent/loop/history';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionEventBus } from '#/app/event/eventBus';
import { Error2, ErrorCodes, NotImplementedError } from '#/errors';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import type { PendingProjectMessage, ProjectMessageRecord } from './projectTypes';
import {
  ISessionMessagingService,
  type SendProjectMessageInput,
  type SendProjectMessageResult,
} from './sessionMessaging';
import { ISessionThreadsService } from './sessionThreads';

const MESSAGES_LOG_FILE = 'messages.jsonl';
const MAX_UNATTENDED_BOUNCES = 12;

interface QueuedTargetMessage {
  readonly pending: PendingProjectMessage;
  readonly userMessage: UserMessage;
}

export class SessionMessagingService extends Disposable implements ISessionMessagingService {
  declare readonly _serviceBrand: undefined;

  private readonly _onDidChangePendingMessages = this._register(new Emitter<void>());
  readonly onDidChangePendingMessages: Event<void> = this._onDidChangePendingMessages.event;

  private readonly logPath: string;
  private readonly sentToCoordinatorTurns = new Set<string>();
  private readonly pendingByTarget = new Map<string, QueuedTargetMessage[]>();
  private unattendedBounces = 0;
  private appendQueue: Promise<unknown> = Promise.resolve();

  constructor(
    @ISessionContext private readonly sessionCtx: ISessionContext,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @ISessionEventBus eventBus: ISessionEventBus,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.logPath = join(this.sessionCtx.sessionDir, MESSAGES_LOG_FILE);

    this._register(
      onCoreTurnLifecycle(eventBus, {
        onStarted: (_turnId, envelope) => {
          const handle = this.agentLifecycle.handleOf(envelope.agentId);
          const history = handle?.accessor.get(IAgentLoopService).history();
          const lastUser = history?.findLast((msg) => msg.role === 'user');
          if (lastUser?.origin?.kind === 'user') {
            this.unattendedBounces = 0;
          }
        },
        onEnded: (_event, envelope) => {
          queueMicrotask(() => {
            void this.drainPendingFor(envelope.agentId);
          });
        },
      }),
    );

    this._register(
      this.agentLifecycle.onDidClose((closed) => {
        if (this.pendingByTarget.delete(closed.agentId)) {
          this._onDidChangePendingMessages.fire();
        }
      }),
    );
  }

  hasSentToCoordinatorInTurn(agentId: string, turnId: number): boolean {
    return this.sentToCoordinatorTurns.has(`${agentId}:${String(turnId)}`);
  }

  clearTurnTracking(agentId: string, turnId: number): void {
    this.sentToCoordinatorTurns.delete(`${agentId}:${String(turnId)}`);
  }

  resetBounceCounter(): void {
    this.unattendedBounces = 0;
  }

  listPendingMessages(targetAgentId?: string): readonly PendingProjectMessage[] {
    if (targetAgentId !== undefined) {
      return (this.pendingByTarget.get(targetAgentId) ?? []).map((item) => item.pending);
    }
    const all: PendingProjectMessage[] = [];
    for (const list of this.pendingByTarget.values()) {
      for (const item of list) all.push(item.pending);
    }
    return all.toSorted((a, b) => a.createdAt - b.createdAt);
  }

  async sendMessage(input: SendProjectMessageInput): Promise<SendProjectMessageResult> {
    const fromAgentId = input.fromAgentId;
    const rawTo = input.to.trim();
    const summary = input.summary.trim();
    const content = input.content.trim();
    const delivery = input.delivery ?? 'turn';
    const forwarded = input.forwarded === true;
    const note =
      input.note !== undefined && input.note.trim().length > 0 ? input.note.trim() : undefined;

    if (rawTo.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Target "to" must not be empty');
    }
    if (summary.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Message summary must not be empty');
    }
    if (content.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Message content must not be empty');
    }

    const { targetAgentId, targetLabel, fromLabel } = await this.resolveEndpoints(
      fromAgentId,
      rawTo,
    );

    if (forwarded) {
      this.unattendedBounces = 0;
    } else if (this.unattendedBounces >= MAX_UNATTENDED_BOUNCES) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `Automatic message bounce limit (${String(MAX_UNATTENDED_BOUNCES)}) reached without user input. Summarize current state for the user instead of continuing automated exchanges.`,
      );
    } else {
      this.unattendedBounces += 1;
    }

    const targetHandle =
      targetAgentId === MAIN_AGENT_ID
        ? this.agentLifecycle.handleOf(MAIN_AGENT_ID)
        : await this.threads.ensureLiveAgent(targetAgentId);

    if (targetHandle === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Target agent "${targetAgentId}" is not available`);
    }

    const loop = targetHandle.accessor.get(IAgentLoopService);
    await loop.ready();

    const messageId = `msg_${randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const record: ProjectMessageRecord = {
      id: messageId,
      from: fromAgentId,
      to: targetAgentId,
      summary,
      content,
      delivery,
      ...(forwarded ? { forwarded: true } : {}),
      ...(note !== undefined ? { note } : {}),
      createdAt: now,
    };

    const snapshot = loop.snapshot();
    const steerNow = delivery === 'steer' && snapshot.state === 'running';

    const origin: ProjectMessageOrigin = {
      kind: 'project_message',
      messageId,
      fromAgentId,
      fromLabel,
      summary,
      delivery,
      ...(forwarded ? { forwarded: true } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(steerNow ? { inTurn: true } : {}),
    };

    const formattedText = formatProjectMessageContent({
      fromLabel,
      summary,
      content,
      delivery: steerNow ? 'steer' : 'turn',
      forwarded,
      note,
    });

    const userMessage = historyEntryFromContext({
      id: messageId,
      role: 'user',
      content: [{ type: 'text', text: formattedText }],
      origin,
    }) as UserMessage;

    let acceptedAs: 'turn' | 'steer' | 'queue';
    if (steerNow) {
      const sent = loop.sendNow(userMessage);
      acceptedAs = sent.acceptedAs;
    } else if (loop.canDispatchImmediately() && (this.pendingByTarget.get(targetAgentId)?.length ?? 0) === 0) {
      const sent = loop.submit(userMessage);
      acceptedAs = sent.acceptedAs;
    } else {
      const list = this.pendingByTarget.get(targetAgentId) ?? [];
      list.push({
        pending: {
          ...record,
          fromLabel,
          targetLabel,
        },
        userMessage,
      });
      this.pendingByTarget.set(targetAgentId, list);
      acceptedAs = 'queue';
      this._onDidChangePendingMessages.fire();
      queueMicrotask(() => {
        void this.drainPendingFor(targetAgentId);
      });
    }

    if (fromAgentId !== MAIN_AGENT_ID && targetAgentId === MAIN_AGENT_ID) {
      const turnId = input.turnId ?? this.activeTurnIdOf(fromAgentId);
      if (turnId !== undefined) {
        this.sentToCoordinatorTurns.add(`${fromAgentId}:${String(turnId)}`);
      }
      if (input.isSystemFallback !== true) {
        const current = this.threads.getSync(fromAgentId);
        if (current !== undefined) {
          await this.threads
            .updateStatus(fromAgentId, current.status, { lastSummary: summary })
            .catch(() => undefined);
        }
      }
    }

    await this.appendMessageLog(record);

    return {
      message: record,
      targetAgentId,
      targetLabel,
      acceptedAs,
    };
  }

  private async drainPendingFor(targetAgentId: string): Promise<void> {
    const queue = this.pendingByTarget.get(targetAgentId);
    if (queue === undefined || queue.length === 0) return;

    const handle =
      targetAgentId === MAIN_AGENT_ID
        ? this.agentLifecycle.handleOf(MAIN_AGENT_ID)
        : this.threads.hasThread(targetAgentId)
          ? await this.threads.ensureLiveAgent(targetAgentId).catch(() => undefined)
          : undefined;
    if (handle === undefined) return;

    const loop = handle.accessor.get(IAgentLoopService);
    await loop.ready().catch(() => undefined);
    if (!loop.canDispatchImmediately()) return;

    const next = queue.shift();
    if (next === undefined) return;
    if (queue.length === 0) {
      this.pendingByTarget.delete(targetAgentId);
    }
    this._onDidChangePendingMessages.fire();
    loop.submit(next.userMessage);
  }

  async sendNow(_messageId: string): Promise<void> {
    throw new NotImplementedError('ISessionMessagingService.sendNow');
  }

  async listMessages(opts?: { readonly limit?: number }): Promise<readonly ProjectMessageRecord[]> {
    try {
      const raw = await readFile(this.logPath, 'utf8');
      const records: ProjectMessageRecord[] = [];
      for (const line of raw.split(/\r?\n/)) {
        if (line.trim().length === 0) continue;
        try {
          records.push(JSON.parse(line) as ProjectMessageRecord);
        } catch {
        }
      }
      if (opts?.limit !== undefined && opts.limit > 0 && records.length > opts.limit) {
        return records.slice(-opts.limit);
      }
      return records;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      this.log.warn('failed to read project messages.jsonl', {
        sessionId: this.sessionCtx.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async resolveEndpoints(
    fromAgentId: string,
    rawTo: string,
  ): Promise<{
    readonly targetAgentId: string;
    readonly targetLabel: string;
    readonly fromLabel: string;
  }> {
    if (fromAgentId === MAIN_AGENT_ID) {
      if (rawTo === 'coordinator' || rawTo === MAIN_AGENT_ID) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          'Coordinator cannot send a message to itself. Specify a target thread_id.',
        );
      }
      const target = await this.threads.get(rawTo);
      if (target === undefined) {
        throw new Error2(
          ErrorCodes.AGENT_NOT_FOUND,
          `Thread "${rawTo}" was not found. Call ThreadList to see active thread IDs.`,
        );
      }
      return {
        targetAgentId: target.id,
        targetLabel: target.title,
        fromLabel: 'Coordinator',
      };
    }

    if (rawTo !== 'coordinator' && rawTo !== MAIN_AGENT_ID) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        'Threads communicate exclusively with the Coordinator (use to="coordinator"). Ask the Coordinator to relay updates to other threads.',
      );
    }

    const sender = await this.threads.get(fromAgentId);
    return {
      targetAgentId: MAIN_AGENT_ID,
      targetLabel: 'Coordinator',
      fromLabel: sender?.title ?? fromAgentId,
    };
  }

  private activeTurnIdOf(agentId: string): number | undefined {
    const handle = this.agentLifecycle.handleOf(agentId);
    return handle?.accessor.get(IAgentLoopService).snapshot().activeTurnId;
  }

  private appendMessageLog(record: ProjectMessageRecord): Promise<void> {
    const work = async (): Promise<void> => {
      await mkdir(this.sessionCtx.sessionDir, { recursive: true });
      await appendFile(this.logPath, `${JSON.stringify(record)}\n`, 'utf8');
    };
    const next = this.appendQueue.then(work, work);
    this.appendQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

function formatProjectMessageContent(opts: {
  readonly fromLabel: string;
  readonly summary: string;
  readonly content: string;
  readonly delivery: 'turn' | 'steer';
  readonly forwarded: boolean;
  readonly note?: string;
}): string {
  if (opts.forwarded) {
    const notePart = opts.note !== undefined ? ` — Note from Coordinator: ${opts.note}` : '';
    return `[Forwarded from User via ${opts.fromLabel}${notePart}]\n\n${opts.content}`;
  }
  const kind = opts.delivery === 'steer' ? 'Steer' : 'Message';
  return `[${kind} from ${opts.fromLabel} — ${opts.summary}]\n\n${opts.content}`;
}
