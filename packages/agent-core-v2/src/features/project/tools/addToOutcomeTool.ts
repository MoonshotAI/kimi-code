import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { toInputJsonSchema } from '#/tool/input-schema';

import { changeOutcome, OUTCOME_LIMIT, OUTCOME_NOTE_MAX } from '../outcomeFiles';
import { ISessionProjectService } from '../projectSession';
import { IProjectStoreService } from '../projectStore';
import type { ProjectOutcomeEntry } from '../projectTypes';
import { ISessionThreadsService } from '../sessionThreads';

export const AddToOutcomeInputSchema = z.object({
  add: z
    .array(
      z.object({
        path: z.string().min(1).optional().describe('A finished file or folder to copy, absolute or relative to your working folder.'),
        name: z.string().min(1).optional().describe('The file name in Outcome, such as plan.md. Needed with `content`; with `path` it is the name of the file unless you give another.'),
        content: z.string().optional().describe('The text of the file, instead of `path`.'),
        note: z.string().max(OUTCOME_NOTE_MAX).optional().describe('One short line saying what it is.'),
      }),
    )
    .max(OUTCOME_LIMIT)
    .optional()
    .describe('Results to add, each either by `path` or by `name` and `content`. The same name again replaces your earlier copy.'),
  remove: z.array(z.string().min(1)).optional().describe('Names of your own results to take away. Their copies are deleted; the originals stay.'),
});

export type AddToOutcomeInput = z.infer<typeof AddToOutcomeInputSchema>;

export interface IAddToOutcomeTool extends NativeAgentTool<AddToOutcomeInput> {
  readonly _serviceBrand: undefined;
}

export const IAddToOutcomeTool = createDecorator<IAddToOutcomeTool>('projectAddToOutcomeTool');

const DESCRIPTION = [
  'Put a finished result into Outcome, the folder outside the repository where the user finds what came out of the project.',
  'The app copies it there: add it again after a change, which replaces your copy.',
  'Add only what the user would want to open: usually one file, often none.',
  'Code and docs that belong in the repository stay there; do not add them, nor logs, drafts, temporary files, or one file per step.',
  'Give the path of a file or folder, or a name with the text when there is no file yet or you may not write files.',
  'Many files that belong together: add the folder that holds them. Take away what a newer result replaces.',
  `You may have at most ${String(OUTCOME_LIMIT)} results there; a call that would exceed that changes nothing.`,
  'The answer has the full path of each copy: link to that one.',
].join(' ');

export class AddToOutcomeTool implements IAddToOutcomeTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'AddToOutcome' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(AddToOutcomeInputSchema);

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @IProjectStoreService private readonly store: IProjectStoreService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
  ) {}

  prepare(_ctx: ToolPrepareContext<AddToOutcomeInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: { description: 'Adding to Outcome', concurrencySafe: false, approvalRule: this.name },
    };
  }

  async execute(
    ctx: ToolExecuteContext<AddToOutcomeInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { projectId } = this.sessionProject;
    const { agentId } = this.scopeContext;
    const by = agentId === MAIN_AGENT_ID ? agentId : this.threads.threadIdOf(agentId);
    if (projectId === undefined || by === undefined) return failedToolReturn('Only the agents of a project can add to its Outcome.');
    const { add = [], remove = [] } = ctx.args;
    if (add.length === 0 && remove.length === 0) return failedToolReturn('Give what to add or to remove.');
    const folder = this.threads.getSync(by)?.workspace?.path ?? (await this.store.get(projectId))?.workspacePath;
    const result = await changeOutcome(this.store, projectId, {
      by,
      folder,
      add,
      remove,
      userAskedFor: (name, path) => this.userAskedFor(name, path),
    });
    if (!result.ok) return failedToolReturn(result.message);
    return textToolReturn(
      JSON.stringify({
        ok: true,
        added: result.added.map((entry) => ({
          ...brief(entry),
          ...(entry.replaced ? { replaced: true } : {}),
          ...(entry.leftOut === 0 ? {} : { hidden_files_and_links_left_out: entry.leftOut }),
        })),
        removed: result.removed,
        ...(result.notFound.length === 0 ? {} : { not_yours_or_not_there: result.notFound }),
        yours: result.own.map(brief),
      }),
    );
  }

  /** The user's latest message in this chat names the file. */
  private userAskedFor(name: string, path: string | undefined): boolean {
    const message = this.loop.history().findLast(
      (entry) => entry.role === 'user' && (entry.origin === undefined || entry.origin.kind === 'user'),
    );
    if (message === undefined) return false;
    const text = JSON.stringify(message.content ?? '');
    return text.includes(name) || (path !== undefined && text.includes(path));
  }
}

function brief({ name, path, kind, note }: ProjectOutcomeEntry): Record<string, unknown> {
  return { name, path, kind, ...(note === undefined ? {} : { note }) };
}
