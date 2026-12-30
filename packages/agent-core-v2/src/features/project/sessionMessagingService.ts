import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'pathe';

import { Disposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionEventBus } from '#/app/event/eventBus';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { newProjectMessageId } from './projectMessages';
import type { PendingProjectMessage, ProjectMessageRecord } from './projectTypes';
import {
  ISessionMessagingService,
  type SendProjectMessageInput,
  type SendProjectMessageResult,
} from './sessionMessaging';
import { ISessionThreadsService } from './sessionThreads';
import { plainThreadMentions } from './threadMentions';

const MESSAGES_LOG_FILE = 'messages.jsonl';
const MAX_UNATTENDED_BOUNCES = 12;

interface Endpoints {
  readonly targetAgentId: string;
  readonly targetLabel: string;
  readonly fromLabel: string;
}

export class SessionMessagingService extends Disposable implements ISessionMessagingService {
  declare readonly _serviceBrand: undefined;

  readonly onDidChangePendingMessages: Event<void>;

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
    this.onDidChangePendingMessages = this.threads.onDidChangePendingMessages;

    this._register(
      onCoreTurnLifecycle(eventBus, {
        onStarted: (_turnId, envelope) => {
          if (this.unattendedBounces === 0) return;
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

  listPendingMessages(targetAgentId?: string): readonly PendingProjectMessage[] {
    return this.threads.pendingMessages(targetAgentId);
  }

  async sendMessage(input: SendProjectMessageInput): Promise<SendProjectMessageResult> {
    const fromAgentId = input.fromAgentId;
    const several = typeof input.to !== 'string';
    const to = [...new Set((typeof input.to === 'string' ? [input.to] : input.to).map((id) => id.trim()))];
    const summary = plainThreadMentions(input.summary).trim();
    const content = input.content.trim();
    const forwarded = input.forwarded === true;
    // On one line: the note stands in the head of the message, above the user's words.
    const note = input.note?.trim().replaceAll(/\s*[\r\n]\s*/g, ' ');
    const attachments = input.attachments ?? [];

    if (to.length === 0 || to.includes('')) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Target "to" must not be empty');
    }
    if (several && fromAgentId !== MAIN_AGENT_ID) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Only the Coordinator can message several threads at once.');
    }
    if (summary.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Message summary must not be empty');
    }
    if (content.length === 0 && attachments.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Message content must not be empty');
    }

    if (forwarded && fromAgentId !== MAIN_AGENT_ID) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Only the Coordinator can forward messages of the user.');
    }

    const targets: Endpoints[] = [];
    for (const target of to) targets.push(await this.resolveEndpoints(fromAgentId, target));

    if (input.isSystemFallback !== true && input.isThreadBrief !== true) this.countBounce(forwarded);

    const record: ProjectMessageRecord = {
      id: input.id ?? newProjectMessageId(),
      from: fromAgentId,
      to: targets[0]!.targetAgentId,
      summary,
      content,
      delivery: input.delivery ?? 'turn',
      ...(forwarded ? { forwarded: true } : {}),
      ...(note === undefined || note.length === 0 ? {} : { note }),
      ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }),
      ...(input.report === undefined ? {} : { report: input.report }),
      ...(targets.length > 1 ? { recipients: targets.map((target) => target.targetAgentId) } : {}),
      createdAt: Date.now(),
    };
    const turnId = input.turnId ?? this.activeTurnIdOf(fromAgentId);

    const deliveries: SendProjectMessageResult['deliveries'][number][] = [];
    for (const { targetAgentId, targetLabel, fromLabel } of targets) {
      const acceptedAs = await this.threads.deliver({
        ...record,
        to: targetAgentId,
        fromLabel,
        targetLabel,
        ...(attachments.length === 0 ? {} : { attachments }),
      });
      deliveries.push({ targetAgentId, targetLabel, acceptedAs });
    }

    if (fromAgentId !== MAIN_AGENT_ID && input.isSystemFallback !== true) {
      if (turnId !== undefined) this.sentToCoordinatorTurns.add(`${fromAgentId}:${String(turnId)}`);
      const current = this.threads.getSync(fromAgentId);
      if (current !== undefined) {
        await this.threads
          .updateStatus(fromAgentId, current.status, { lastSummary: summary })
          .catch(() => undefined);
      }
    }

    await this.appendMessageLog(record);
    return { message: record, ...deliveries[0]!, deliveries };
  }

  sendNow(messageId: string): Promise<void> {
    return this.threads.deliverNow(messageId);
  }

  private countBounce(forwarded: boolean): void {
    if (forwarded) {
      this.unattendedBounces = 0;
      return;
    }
    if (this.unattendedBounces >= MAX_UNATTENDED_BOUNCES) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        `Automatic message bounce limit (${String(MAX_UNATTENDED_BOUNCES)}) reached without user input. Summarize current state for the user instead of continuing automated exchanges.`,
      );
    }
    this.unattendedBounces += 1;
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
  ): Promise<Endpoints> {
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
          ErrorCodes.THREAD_NOT_FOUND,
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
