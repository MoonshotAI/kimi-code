import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
} from '@moonshot-ai/core/tool/types';
import type {
  AgentToolContext,
  AgentToolFields,
  NativeAgentTool,
} from '#/agent/toolExecutor/toolExecutor';
import { textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import type { ProjectThreadRecord } from '../projectTypes';
import { ISessionInteractionBridge } from '../sessionInteractionBridge';
import { ISessionThreadsService } from '../sessionThreads';
import { countByStatus, shorten, sortByAttention, THREAD_STATUS_ORDER } from '../threadOverview';
import { turnStepOf } from '../threadReport';

export const ThreadListInputSchema = z.object({
  status: z
    .array(z.enum(THREAD_STATUS_ORDER))
    .min(1)
    .optional()
    .describe('Only threads in one of these states.'),
  query: z
    .string()
    .min(1)
    .optional()
    .describe('Only threads whose title, id, role or last summary contains all of these words.'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Skip this many threads: pass next_offset of the previous answer to see the ones after it.'),
});

export type ThreadListInput = z.infer<typeof ThreadListInputSchema>;

export interface IThreadListTool extends NativeAgentTool<ThreadListInput> {
  readonly _serviceBrand: undefined;
}

export const IThreadListTool = createDecorator<IThreadListTool>('projectThreadListTool');

const DESCRIPTION =
  'List Project Threads in this session to look up thread IDs or pending interactions. Threads that need attention come first, at most 50 per call; the counts per state always cover all threads. Narrow a long list with status or query, or read on with offset. STRICT RULE: NEVER call ThreadList repeatedly to poll or wait for working threads—running threads execute asynchronously and automatically message you when they finish or need input.';

const MAX_CALLS_PER_TURN_BEFORE_STOP = 3;
const MAX_ROWS = 50;
/** Below the size at which a tool result is cut. */
const MAX_ROWS_CHARS = 30_000;
const MAX_TEXT_CHARS = 100;
const MAX_FOLDER_CHARS = 300;
const MAX_INTERACTIONS = 5;

export class ThreadListTool implements IThreadListTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ThreadList' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ThreadListInputSchema);

  private trackedTurnId: number | undefined;
  /** By arguments: reading on or searching is not polling, asking the same again is. */
  private readonly callsInTurn = new Map<string, number>();

  constructor(
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @ISessionInteractionBridge private readonly interactionBridge: ISessionInteractionBridge,
  ) {}

  prepare(_ctx: ToolPrepareContext<ThreadListInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: 'Listing project threads',
        concurrencySafe: true,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<ThreadListInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { status, query, offset = 0 } = ctx.args;
    const calls = this.countCall(ctx.context?.turnId, JSON.stringify([status?.toSorted(), query, offset]));
    const threads = await this.threads.list();
    const words = query?.toLowerCase().split(/\s+/).filter((word) => word.length > 0) ?? [];
    const matching = sortByAttention(threads).filter(
      (thread) => (status === undefined || status.includes(thread.status)) && matches(thread, words),
    );
    const rows: string[] = [];
    let chars = 0;
    for (const thread of matching.slice(offset, offset + MAX_ROWS)) {
      const row = JSON.stringify(this.rowOf(thread));
      chars += row.length;
      if (rows.length > 0 && chars > MAX_ROWS_CHARS) break;
      rows.push(row);
    }
    const next = offset + rows.length;
    const summary = {
      total: threads.length,
      by_status: countByStatus(threads),
      ...(status === undefined && query === undefined ? {} : { matching: matching.length }),
      ...(offset === 0 ? {} : { offset }),
      ...(next < matching.length ? { next_offset: next } : {}),
      ...(calls > 1
        ? {
            warning:
              'Do NOT poll ThreadList in a loop. Working threads run asynchronously and will automatically notify you when they finish or need input. Summarize current state briefly for the user and end your turn now.',
          }
        : {}),
    };
    return textToolReturn(
      `${JSON.stringify(summary).slice(0, -1)},"threads":[\n${rows.join(',\n')}\n]}`,
      calls >= MAX_CALLS_PER_TURN_BEFORE_STOP
        ? {
            stopTurn: true,
            stopTurnReason: 'thread_list_polling_guard',
          }
        : undefined,
    );
  }

  private countCall(turnId: number | undefined, args: string): number {
    if (turnId === undefined || this.trackedTurnId !== turnId) this.callsInTurn.clear();
    this.trackedTurnId = turnId;
    const calls = (this.callsInTurn.get(args) ?? 0) + 1;
    this.callsInTurn.set(args, calls);
    return calls;
  }

  private rowOf(thread: ProjectThreadRecord): Record<string, unknown> {
    const { lastTurn, turnProgress = [] } = thread;
    const { stepIndex, stepCount } = turnStepOf(turnProgress);
    const pending = this.interactionBridge.pendingForThread(thread.id);
    return {
      thread_id: thread.id,
      title: thread.title,
      status: thread.status,
      status_note: textOf(thread.statusNote),
      wait_reason: thread.waitReason,
      pending_interactions:
        pending.length === 0
          ? undefined
          : pending.slice(0, MAX_INTERACTIONS).map((item) => ({ interaction_id: item.id, kind: item.kind })),
      role: thread.role,
      model: thread.model,
      thinking: thread.thinking,
      read_only: thread.readOnly === true ? true : undefined,
      context: contextText(this.threads.contextPercent(thread.id), this.threads.isCompacting(thread.id)),
      works_in: shorten(this.threads.folderSummary(thread.id), MAX_FOLDER_CHARS),
      last_turn: lastTurn === undefined ? undefined : { ...lastTurn, turnNumber: undefined, reason: textOf(lastTurn.reason) },
      last_summary: textOf(thread.lastSummary),
      step:
        stepIndex === undefined || stepCount === undefined
          ? undefined
          : `${String(stepIndex)} of ${String(stepCount)}: ${shorten(turnProgress[stepIndex - 1]?.content ?? '', MAX_TEXT_CHARS)}`,
    };
  }
}

function contextText(percent: number | undefined, compacting: boolean): string | undefined {
  const parts = [percent === undefined ? undefined : `${String(percent)}% full`, compacting ? 'being compacted' : undefined];
  return parts.filter((part) => part !== undefined).join(', ') || undefined;
}

function textOf(text: string | undefined): string | undefined {
  return text === undefined ? undefined : shorten(text, MAX_TEXT_CHARS);
}

function matches(thread: ProjectThreadRecord, words: readonly string[]): boolean {
  const text = [thread.id, thread.title, thread.role, thread.roleName, thread.lastSummary].join('\n').toLowerCase();
  return words.every((word) => text.includes(word));
}
