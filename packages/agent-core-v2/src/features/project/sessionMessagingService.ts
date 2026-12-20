import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'pathe';

import type { UserMessage } from '@moonshot-ai/core/llm/message';

import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import type { ProjectMessageOrigin } from '#/agent/contextMemory/types';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { historyEntryFromContext } from '#/agent/loop/history';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionEventBus } from '#/app/event/eventBus';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import type { ProjectMessageRecord } from './projectTypes';
import {
  ISessionMessagingService,
  type SendProjectMessageInput,
  type SendProjectMessageResult,
} from './sessionMessaging';
import { ISessionThreadsService } from './sessionThreads';

const MESSAGES_LOG_FILE = 'messages.jsonl';
const MAX_UNATTENDED_BOUNCES = 12;

export class SessionMessagingService extends Disposable implements ISessionMessagingService {
  declare readonly _serviceBrand: undefined;

  private readonly logPath: string;
  private readonly sentToCoordinatorTurns = new Set<string>();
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

  async sendMessage(input: SendProjectMessageInput): Promise<SendProjectMessageResult> {
    const fromAgentId = input.fromAgentId;
    const rawTo = input.to.trim();
    const summary = input.summary.trim();
    const content = input.content.trim();
    const delivery = input.delivery ?? 'turn';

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

    if (this.unattendedBounces >= MAX_UNATTENDED_BOUNCES) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `Automatic message bounce limit (${String(MAX_UNATTENDED_BOUNCES)}) reached without user input. Summarize current state for the user instead of continuing automated exchanges.`,
      );
    }
    this.unattendedBounces += 1;

    const targetHandle =
      targetAgentId === MAIN_AGENT_ID
        ? this.agentLifecycle.handleOf(MAIN_AGENT_ID)
        : await this.threads.ensureLiveAgent(targetAgentId);

    if (targetHandle === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Target agent "${targetAgentId}" is not available`);
    }

    const messageId = `msg_${randomUUID().slice(0, 12)}`;
    const record: ProjectMessageRecord = {
      id: messageId,
      from: fromAgentId,
      to: targetAgentId,
      summary,
      content,
      delivery,
      createdAt: Date.now(),
    };

    const origin: ProjectMessageOrigin = {
      kind: 'project_message',
      messageId,
      fromAgentId,
      fromLabel,
      summary,
      delivery,
    };

    const userMessage = historyEntryFromContext({
      id: messageId,
      role: 'user',
      content: [{ type: 'text', text: content }],
      origin,
    }) as UserMessage;

    const loop = targetHandle.accessor.get(IAgentLoopService);
    const snapshot = loop.snapshot();
    const submitResult =
      delivery === 'steer' && snapshot.state === 'running'
        ? loop.sendNow(userMessage)
        : loop.submit(userMessage);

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
      acceptedAs: submitResult.acceptedAs,
    };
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
