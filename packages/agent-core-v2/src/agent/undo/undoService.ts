/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { BugIndicatingError } from '#/_base/errors/errors';
import { ILogService } from '#/_base/log/log';
import { IAgentConversationUndoParticipantRegistry } from '#/agent/contextMemory/conversationUndoParticipants';
import { formatUndoUnavailableMessage } from '#/agent/contextMemory/contextOps';
import { cutTurnUndo, isValidUndoCount, projectTurnUndo, type TurnUndoCutResult } from '#/wire/v1x/undo1x';
import { activeChain, parseTree } from '#/wire/tree/tree';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentLoopService } from '#/agent/loop/loop';
import { AgentLoopService } from '#/agent/loop/loopService';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { AgentEvent2 } from '#/app/event/event2';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ErrorCodes, Error2 } from '#/errors';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { WireRecord } from '#/wire/record';
import type { WireLine } from '#/wire/tree/tree';
import { ForkLineError, IWireService } from '#/wire/wire';

import { IAgentConversationUndoService, type SentPrompt, type UndoAvailability } from './undo';

export class ContextUndone extends AgentEvent2<{
  readonly agentId: string;
  readonly turns: number;
  readonly fromTurnId?: number;
}> {
  static override readonly type = 'context.undone';
  static override readonly observable = true;
}
export interface ContextUndone {
  readonly agentId: string;
  readonly turns: number;
  readonly fromTurnId?: number;
}

export class AgentConversationUndoService
  extends Service
  implements IAgentConversationUndoService
{
  declare readonly _serviceBrand: undefined;

  private undoQueue: Promise<void> = Promise.resolve();

  constructor(
    @IAgentLoopService private readonly loop: AgentLoopService,
    @IAgentFullCompactionService private readonly fullCompaction: IAgentFullCompactionService,
    @IAgentConversationUndoParticipantRegistry
    private readonly participants: IAgentConversationUndoParticipantRegistry,
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IWireService private readonly wire: IWireService,
    @ILogService private readonly log: ILogService,
    @ISessionRunGate private readonly runGate: ISessionRunGate,
  ) {
    super();
  }

  availability(): UndoAvailability {
    const result = this.undoResult(Number.MAX_SAFE_INTEGER);
    return {
      maxTurns: result.anchors.length,
      stoppedAtCompaction: result.stoppedAtCompaction,
    };
  }

  sentPrompts(): readonly SentPrompt[] {
    const { chain, pairedLegacyUndoLines } = this.activeUndoChain();
    return projectSentPrompts(chain, pairedLegacyUndoLines);
  }

  async undo(turns: number): Promise<number> {
    if (!isValidUndoCount(turns)) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        'Undo count must be a positive safe integer',
        { details: { field: 'count' } },
      );
    }
    const run = this.undoQueue.then(() => this.undoNow(turns));
    this.undoQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async undoNow(turns: number): Promise<number> {
    let quiescence: IDisposable | undefined;
    try {
      quiescence = this.loop.tryAcquireHold('quiescence');
      if (quiescence === undefined) {
        throw this.busyError('loop');
      }
      if (this.fullCompaction.compacting !== null || this.fullCompaction.pendingManual !== null) {
        throw this.busyError('compaction');
      }
      if (this.dispatcher.restorePhase !== 'ready') {
        throw new BugIndicatingError(
          `Conversation undo requires a restored dispatcher (phase '${this.dispatcher.restorePhase}')`,
        );
      }
      this.runGate.begin();
      const fromTurnId = this.assertUndoAvailable(turns);
      try {
        await this.wire.switchBranch({ turns, fromTurnId });
      } catch (error) {
        throw this.forkError(error, turns);
      }
      try {
        await this.dispatcher.restore();
      } catch (error) {
        this.log.warn('undo state restore failed; retrying once', { error });
        await this.dispatcher.restore();
      }
      await this.loop.resetLoop();
      await this.dispatcher.dispatch(
        new AgentStatusUpdated({ agentId: this.agentCtx.agentId }),
      );
      await this.reconcileParticipants();
      await this.flushAfterReconcile();
      await this.reconcileParticipants('after-flush');
      this.loop.flushReminders();
      this.telemetry.track2('conversation_undo', { count: turns });
      await this.dispatcher.dispatch(
        new ContextUndone({ agentId: this.agentCtx.agentId, turns, fromTurnId }),
      );
      return turns;
    } finally {
      quiescence?.dispose();
    }
  }

  private forkError(error: unknown, turns: number): unknown {
    if (!(error instanceof ForkLineError)) return error;
    return new Error2(
      ErrorCodes.SESSION_UNDO_UNAVAILABLE,
      formatUndoUnavailableMessage({
        ok: false,
        reason: error.reason,
        requested: turns,
        undoable: error.available,
      }),
      {
        details: {
          reason: error.reason,
          requestedCount: turns,
          undoableCount: error.available,
        },
      },
    );
  }

  private activeUndoChain() {
    const entries = this.wire.readHumanJournal();
    const tree = parseTree(entries, entries.at(-1)?.line ?? 0);
    return {
      chain: activeChain(entries, tree),
      pairedLegacyUndoLines: tree.pairedLegacyUndoLines,
    };
  }

  private undoResult(turns: number): TurnUndoCutResult {
    const { chain, pairedLegacyUndoLines } = this.activeUndoChain();
    return cutTurnUndo(chain, turns, pairedLegacyUndoLines);
  }

  private busyError(reason: 'loop' | 'compaction'): Error2 {
    const message = reason === 'loop'
      ? 'Cannot undo while a turn is active or queued. Wait for it to finish, then retry.'
      : 'Cannot undo while conversation compaction is running. Wait for it to finish, then retry.';
    return new Error2(ErrorCodes.SESSION_BUSY, message, { details: { reason } });
  }

  private assertUndoAvailable(turns: number): number | undefined {
    const result = this.undoResult(turns);
    if (result.cut !== undefined) return result.cut.anchor.turnId;
    const check = {
      ok: false as const,
      reason: result.stoppedAtCompaction
        ? 'compaction_boundary' as const
        : result.anchors.length === 0
          ? 'empty' as const
          : 'insufficient' as const,
      requested: turns,
      undoable: result.anchors.length,
    };
    throw new Error2(
      ErrorCodes.SESSION_UNDO_UNAVAILABLE,
      formatUndoUnavailableMessage(check),
      {
        details: {
          reason: check.reason,
          requestedCount: check.requested,
          undoableCount: check.undoable,
        },
      },
    );
  }

  private async reconcileParticipants(phase?: 'after-flush'): Promise<void> {
    const participants = this.participants.list().filter((participant) => participant.phase === phase);
    const results = await Promise.allSettled(
      participants.map((participant) => participant.reconcileAfterUndo()),
    );
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') return;
      this.log.error('undo participant reconciliation failed', {
        participantId: participants[index]?.id,
        error: result.reason,
      });
    });
  }

  private async flushAfterReconcile(): Promise<void> {
    try {
      await this.dispatcher.flush();
    } catch (error) {
      this.log.error('undo wire flush failed after in-memory commit', {
        stage: 'state reconciliation',
        error,
      });
      throw error;
    }
  }
}

function projectSentPrompts(
  records: readonly WireLine[],
  pairedLegacyUndoLines: ReadonlySet<number> = new Set(),
): readonly SentPrompt[] {
  const ended = (record: WireRecord): boolean => record.type === 'turn.ended';
  const sent = projectTurnUndo(records, pairedLegacyUndoLines).anchors.map(({ index, promptId }) => {
    const end = records.slice(index).find(({ record }) => ended(record))?.record;
    const failed = end?.['reason'] === 'failed';
    const message = asRecord(end?.['error'])?.['message'];
    const prompt: SentPrompt = {
      promptId,
      outcome: end === undefined ? 'open' : failed ? 'failed' : 'ended',
      error: failed && typeof message === 'string' ? message : undefined,
    };
    return { index, prompt };
  });
  const started = new Set<unknown>();
  let boundary = 0;
  records.forEach(({ record }, index) => {
    if (record.type === 'context.clear' || record.type === 'context.apply_compaction') boundary = index;
    if (record.type === 'turn.prompt') started.add(record['promptId']);
  });
  records.forEach(({ record }, index) => {
    if (index < boundary || !ended(record) || record['reason'] !== 'blocked') return;
    const promptIds = Array.isArray(record['promptIds']) ? record['promptIds'] as readonly unknown[] : [];
    const promptId = promptIds.find((id): id is string => typeof id === 'string');
    if (promptId === undefined || started.has(promptId)) return;
    sent.push({ index, prompt: { promptId, outcome: 'blocked' } });
  });
  return sent.toSorted((a, b) => a.index - b.index).map(({ prompt }) => prompt);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
