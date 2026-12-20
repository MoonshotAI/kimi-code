import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { type NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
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
  'List all Project Threads in this session along with their status, model, thinking effort, latest summary, active turn progress, and any pending interactions.';

export class ThreadListTool implements IThreadListTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ThreadList' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ThreadListInputSchema);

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

  async execute(): Promise<ToolReturn> {
    const items = await this.threads.list();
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
          read_only: thread.readOnly === true,
          last_summary: thread.lastSummary ?? null,
          turn_progress: thread.turnProgress ?? [],
          pending_interactions: pending.map((item) => ({
            interaction_id: item.id,
            kind: item.kind,
          })),
        };
      }),
    };
    return textToolReturn(JSON.stringify(payload, null, 2));
  }
}
