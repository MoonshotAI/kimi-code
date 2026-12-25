import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionThreadsService } from '../sessionThreads';

export const ThreadStopInputSchema = z.object({
  thread_id: z.string().min(1).describe('Target thread_id to stop.'),
  reason: z.string().optional().describe('Optional short reason for stopping.'),
  mark_done: z.boolean().optional().describe('Set true to mark the thread as done instead of stopped.'),
});

export type ThreadStopInput = z.infer<typeof ThreadStopInputSchema>;

export interface IThreadStopTool extends NativeAgentTool<ThreadStopInput> {
  readonly _serviceBrand: undefined;
}

export const IThreadStopTool = createDecorator<IThreadStopTool>('projectThreadStopTool');

const DESCRIPTION =
  'Stop a Project Thread: its running turn ends and it stays stopped (or done) until it gets a new message. Its folder and work are kept. Not for redirecting: to give a working thread new instructions, send them with delivery "steer".';

export class ThreadStopTool implements IThreadStopTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ThreadStop' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ThreadStopInputSchema);

  constructor(
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
  ) {}

  prepare({ args }: ToolPrepareContext<ThreadStopInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Stopping thread ${args.thread_id}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<ThreadStopInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    try {
      const stopped = await this.threads.stop(args.thread_id, {
        reason: args.reason,
        markDone: args.mark_done,
        by: 'coordinator',
      });
      return textToolReturn(
        JSON.stringify({
          thread_id: stopped.id,
          title: stopped.title,
          status: stopped.status,
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}
