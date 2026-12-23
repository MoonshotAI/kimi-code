import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionThreadsService } from '../sessionThreads';

export const ThreadCreateInputSchema = z.object({
  title: z.string().min(1).max(120).describe('Short human-readable thread title (3–8 words).'),
  brief: z.string().min(1).describe('Complete, actionable task brief with goal, context, constraints, and expected outputs.'),
  model: z.string().min(1).optional().describe('Optional model id from ListModels. Defaults to project default or coordinator model.'),
  thinking: z.string().min(1).optional().describe('Optional thinking effort supported by the selected model (e.g. "low", "medium", "high").'),
  role: z.string().min(1).optional().describe('Optional custom role name from project roles or agent profiles.'),
  role_prompt: z.string().min(1).optional().describe('Optional lightweight specialization instructions appended for this thread.'),
  read_only: z.boolean().optional().describe('Set true to restrict workspace file access to read-only (memory/ and outputs/ remain writable).'),
  disallowed_tools: z.array(z.string().min(1)).optional().describe('Optional list of tool names to disable for this thread.'),
});

export type ThreadCreateInput = z.infer<typeof ThreadCreateInputSchema>;

export interface IThreadCreateTool extends NativeAgentTool<ThreadCreateInput> {
  readonly _serviceBrand: undefined;
}

export const IThreadCreateTool = createDecorator<IThreadCreateTool>('projectThreadCreateTool');

const DESCRIPTION =
  'Create and launch a persistent Project Thread worker for substantive research, coding, analysis, or browser work. Each thread runs asynchronously in the background with its own context, model, and thinking intensity, and automatically sends a completion message back to you when done—NEVER poll ThreadList after creating threads.';

export class ThreadCreateTool implements IThreadCreateTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ThreadCreate' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ThreadCreateInputSchema);

  constructor(
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
  ) {}

  prepare({ args }: ToolPrepareContext<ThreadCreateInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Creating thread: ${args.title}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<ThreadCreateInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    try {
      const created = await this.threads.create({
        title: args.title,
        brief: args.brief,
        model: args.model,
        thinking: args.thinking,
        role: args.role,
        rolePrompt: args.role_prompt,
        readOnly: args.read_only,
        disallowedTools: args.disallowed_tools,
        autoStart: true,
      });
      return textToolReturn(
        JSON.stringify({
          thread_id: created.id,
          title: created.title,
          status: created.status,
          model: created.model ?? null,
          thinking: created.thinking ?? null,
          role: created.role ?? null,
          read_only: created.readOnly === true,
          note: 'Thread launched asynchronously. It will automatically message you when finished or blocked—end your turn cleanly without polling ThreadList.',
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}
