import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionThreadsService } from '../sessionThreads';

export const ThreadCompactInputSchema = z.object({
  thread_id: z.string().min(1).describe('The thread to compact.'),
  keep: z
    .string()
    .min(1)
    .optional()
    .describe('What the summary must keep in detail, for example decisions or file names that the next work needs.'),
});

export type ThreadCompactInput = z.infer<typeof ThreadCompactInputSchema>;

export interface IThreadCompactTool extends NativeAgentTool<ThreadCompactInput> {
  readonly _serviceBrand: undefined;
}

export const IThreadCompactTool = createDecorator<IThreadCompactTool>('projectThreadCompactTool');

const DESCRIPTION =
  'Compact the conversation of a Project Thread: a summary replaces its older messages, which frees its context window. Use it before you give more work to a thread that is nearly full (80% or more, see `context` in ThreadList) and not working. For unrelated work create a new thread instead. Threads also compact by themselves when they run full, so do not compact one that has room. Returns at once and sends no report; you can message the thread right away, the message is delivered when the compaction is over.';

export class ThreadCompactTool implements IThreadCompactTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ThreadCompact' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ThreadCompactInputSchema);

  constructor(
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
  ) {}

  prepare({ args }: ToolPrepareContext<ThreadCompactInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Compacting thread ${args.thread_id}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<ThreadCompactInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { thread_id: threadId, keep } = ctx.args;
    try {
      const { promptId } = await this.threads.compact(threadId, {
        by: 'coordinator',
        ...(keep === undefined || keep.trim() === '' ? {} : { instruction: keep.trim() }),
      });
      return textToolReturn(
        JSON.stringify({
          thread_id: threadId,
          title: this.threads.getSync(threadId)?.title,
          compaction_id: promptId,
          note: 'Compaction started; no report follows. Messages you send now are delivered when it is over.',
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}
