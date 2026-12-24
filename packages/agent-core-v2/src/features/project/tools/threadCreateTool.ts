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
  model: z.string().min(1).optional().describe('Optional model id from ListModels. Leave it out for a role that lists models: the thread takes the first one it can use and moves on to the next when that fails; a model you name here has no such fallback. Defaults to project default or coordinator model.'),
  thinking: z.string().min(1).optional().describe('Optional thinking effort supported by the selected model (e.g. "low", "medium", "high"). When the role has a range for the model, choose within it by how hard the task is.'),
  role: z.string().min(1).optional().describe('Optional role: the id or display name of a project role, or an agent profile name.'),
  role_prompt: z.string().min(1).optional().describe('Optional lightweight specialization instructions appended for this thread.'),
  read_only: z.boolean().optional().describe('Set true to restrict workspace file access to read-only (memory/ and outputs/ remain writable).'),
  disallowed_tools: z.array(z.string().min(1)).optional().describe('Optional list of tool names to disable for this thread.'),
  worktree: z.boolean().optional().describe('Set true to give the thread its own git worktree and branch, so that its changes do not mix with those of other threads. Honoured only when the project leaves this choice to you; ignored for read-only threads.'),
  base: z.string().min(1).optional().describe('Branch or commit the worktree starts from. Defaults to the last commit of the main folder.'),
  branch: z.string().min(1).optional().describe('Name of the new branch of the worktree. Defaults to a generated name.'),
  include_uncommitted: z.boolean().optional().describe('Set true to copy the uncommitted changes of the main folder into the worktree. Defaults to false.'),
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
        worktree: args.worktree,
        base: args.base,
        branch: args.branch,
        includeUncommitted: args.include_uncommitted,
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
          note: 'Thread launched asynchronously; if its status is "queued" it starts by itself. It will automatically message you when finished or blocked—end your turn cleanly without polling ThreadList.',
          works_in: this.threads.folderSummary(created.id),
          ...(created.movedThinking === undefined
            ? {}
            : {
                thinking_moved: {
                  ...created.movedThinking,
                  note: 'The thinking effort was outside the range of the role for this model and was moved to the nearest end.',
                },
              }),
          ...(created.modelFallback === undefined
            ? {}
            : {
                model_fallback: {
                  setting: created.modelFallback.setting,
                  requested: created.modelFallback.requested,
                  used: created.modelFallback.used,
                  dropped_thinking: created.modelFallback.droppedThinking,
                  note: 'The stored model or thinking effort is no longer available. The setting was kept; tell the user once so that they can change it.',
                },
              }),
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }
}
