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

import { ISessionInteractionBridge } from '../sessionInteractionBridge';
import { ISessionThreadsService } from '../sessionThreads';

export const ThreadListInputSchema = z.object({});

export type ThreadListInput = z.infer<typeof ThreadListInputSchema>;

export interface IThreadListTool extends NativeAgentTool<ThreadListInput> {
  readonly _serviceBrand: undefined;
}

export const IThreadListTool = createDecorator<IThreadListTool>('projectThreadListTool');

const DESCRIPTION =
  'List Project Threads in this session to look up thread IDs or pending interactions. STRICT RULE: NEVER call ThreadList repeatedly to poll or wait for working threads—running threads execute asynchronously and automatically message you when they finish or need input.';

const MAX_CALLS_PER_TURN_BEFORE_STOP = 3;

export class ThreadListTool implements IThreadListTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ThreadList' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ThreadListInputSchema);

  private trackedTurnId: number | undefined;
  private callsInTurn = 0;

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
    const turnId = ctx.context?.turnId;
    if (turnId !== undefined) {
      if (this.trackedTurnId === turnId) {
        this.callsInTurn += 1;
      } else {
        this.trackedTurnId = turnId;
        this.callsInTurn = 1;
      }
    } else {
      this.callsInTurn = 1;
    }

    const items = await this.threads.list();
    const repeated = this.callsInTurn > 1;
    const stopPolling = this.callsInTurn >= MAX_CALLS_PER_TURN_BEFORE_STOP;
    const payload = {
      threads: items.map((thread) => {
        const pending = this.interactionBridge.pendingForThread(thread.id);
        return {
          thread_id: thread.id,
          title: thread.title,
          status: thread.status,
          status_note: thread.statusNote ?? null,
          model: thread.model ?? null,
          thinking: thread.thinking ?? null,
          role: thread.role ?? null,
          works_in: this.threads.folderSummary(thread.id),
          wait_reason: thread.waitReason ?? null,
          last_turn: thread.lastTurn ?? null,
          read_only: thread.readOnly === true,
          last_summary: thread.lastSummary ?? null,
          turn_progress: thread.turnProgress ?? [],
          pending_interactions: pending.map((item) => ({
            interaction_id: item.id,
            kind: item.kind,
          })),
        };
      }),
      ...(repeated
        ? {
            warning:
              'Do NOT poll ThreadList in a loop. Working threads run asynchronously and will automatically notify you when they finish or need input. Summarize current state briefly for the user and end your turn now.',
          }
        : {}),
    };
    return textToolReturn(
      JSON.stringify(payload, null, 2),
      stopPolling
        ? {
            stopTurn: true,
            stopTurnReason: 'thread_list_polling_guard',
          }
        : undefined,
    );
  }
}
