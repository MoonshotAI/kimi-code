import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionThreadsService } from '../sessionThreads';

export const ThreadConfigureInputSchema = z.object({
  thread_id: z.string().min(1).describe('Target thread_id to configure.'),
  title: z.string().min(1).max(120).optional().describe('Updated thread title.'),
  model: z.string().min(1).optional().describe('New model id from ListModels. The thread then keeps this model and no longer moves on to the other models of its role.'),
  thinking: z.string().min(1).optional().describe('New thinking effort supported by the model, within the range of the role if it has one for the model.'),
  role: z.string().min(1).optional().describe('New role: a role id or its display name.'),
  role_prompt: z.string().optional().describe('Updated specialization note.'),
  read_only: z.boolean().optional().describe('Toggle workspace read-only restriction.'),
  disallowed_tools: z.array(z.string().min(1)).optional().describe('Replace disallowed tool list.'),
  status: z.enum(['idle', 'waiting_on_you', 'done']).optional().describe('Update thread lifecycle status.'),
});

export type ThreadConfigureInput = z.infer<typeof ThreadConfigureInputSchema>;

export interface IThreadConfigureTool extends NativeAgentTool<ThreadConfigureInput> {
  readonly _serviceBrand: undefined;
}

export const IThreadConfigureTool = createDecorator<IThreadConfigureTool>('projectThreadConfigureTool');

const DESCRIPTION =
  'Reconfigure an existing Project Thread (title, model, thinking effort, read-only constraint, disallowed tools, or status) dynamically.';

export class ThreadConfigureTool implements IThreadConfigureTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ThreadConfigure' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ThreadConfigureInputSchema);

  constructor(
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
  ) {}

  prepare({ args }: ToolPrepareContext<ThreadConfigureInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: `Configuring thread ${args.thread_id}`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<ThreadConfigureInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    try {
      const updated = await this.threads.configure(args.thread_id, {
        title: args.title,
        model: args.model,
        thinking: args.thinking,
        role: args.role,
        rolePrompt: args.role_prompt,
        readOnly: args.read_only,
        disallowedTools: args.disallowed_tools,
        status: args.status,
        keepInRange: true,
      });
      return textToolReturn(
        JSON.stringify({
          thread_id: updated.id,
          title: updated.title,
          status: updated.status,
          model: updated.model ?? null,
          thinking: updated.thinking ?? null,
          role: updated.role ?? null,
          read_only: updated.readOnly === true,
          ...(updated.movedThinking === undefined
            ? {}
            : {
                thinking_moved: {
                  ...updated.movedThinking,
                  note: 'The thinking effort was outside the range of the role for this model and was moved to the nearest end.',
                },
              }),
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}
