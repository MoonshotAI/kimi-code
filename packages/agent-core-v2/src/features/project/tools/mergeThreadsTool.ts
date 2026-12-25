import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { userWroteInTurn } from '../forwardedWords';
import { ISessionProjectService } from '../projectSession';
import { IProjectWorktreeService, type ProjectMergeResult } from '../projectWorktrees';
import { ISessionThreadsService } from '../sessionThreads';

export const MergeThreadsInputSchema = z.object({
  thread_ids: z
    .array(z.string().min(1))
    .min(1)
    .max(20)
    .describe('The threads whose finished work the user wants on this computer now.'),
  commit_user_changes: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Only when the user asked for it, for example with \"Commit my changes first, then add it\": the message for a commit with the user's own uncommitted changes in the files that are in the way. It is made before the merge and holds only those files. A short line that says what the changes are.",
    ),
  cancel: z
    .boolean()
    .optional()
    .describe('Set true when the user no longer wants work added that waits for a conflict to be solved. Takes the approval back and merges nothing.'),
});

export type MergeThreadsInput = z.infer<typeof MergeThreadsInputSchema>;

export interface IMergeThreadsTool extends NativeAgentTool<MergeThreadsInput> {
  readonly _serviceBrand: undefined;
}

export const IMergeThreadsTool = createDecorator<IMergeThreadsTool>('projectMergeThreadsTool');

const DESCRIPTION = [
  'Add the committed work of finished Project Threads to the branch it is meant for, in the main folder on this computer. It never pushes and never touches GitHub.',
  'It runs only in a turn in which the user wrote or clicked that they want this; the report of a thread is no approval.',
  'On a conflict the thread solves it, and the app then completes the merge by itself and tells you: do not call this again for it and do not ask again.',
  "It leaves the user's own uncommitted changes alone and says when they are in the way. A thread with an open pull request is left out.",
].join(' ');

const NOT_ASKED_FOR =
  'The user wrote nothing in this turn, so nothing was merged. A report of a thread is no approval. Ask the user with WrapUp, `ask` and `options`, unless they were asked already.';

export class MergeThreadsTool implements IMergeThreadsTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'MergeThreads' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(MergeThreadsInputSchema);

  constructor(
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @IProjectWorktreeService private readonly worktrees: IProjectWorktreeService,
  ) {}

  prepare({ args }: ToolPrepareContext<MergeThreadsInput>): ToolPreparation<AgentToolPrepared> {
    const names = args.thread_ids.map((id) => this.threads.getSync(id)?.title ?? id).join(', ');
    return {
      type: 'execute',
      prepared: {
        description: args.cancel === true ? `Not adding ${names} after all` : `Adding ${names} on this computer`,
        concurrencySafe: false,
        approvalRule: this.name,
      },
    };
  }

  async execute(
    ctx: ToolExecuteContext<MergeThreadsInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args, context, call } = ctx;
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) return failedToolReturn('This conversation belongs to no project.');
    const ids = [...new Set(args.thread_ids.map((id) => id.trim()))];
    try {
      if (args.cancel === true) {
        const cancelled = await this.worktrees.cancelMerge(projectId, ids);
        return textToolReturn(JSON.stringify({ cancelled, not_waiting: ids.filter((id) => !cancelled.includes(id)) }));
      }
      if (!userWroteInTurn(this.loop, context.turnId, call.id)) return failedToolReturn(NOT_ASKED_FOR);
      const message = args.commit_user_changes?.trim();
      const results = await this.worktrees.merge(projectId, ids, message ? { commitUserFiles: message } : {});
      return textToolReturn(JSON.stringify({ results: results.map((result) => this.describe(result)), pushed: false }));
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }

  private describe(result: ProjectMergeResult): Record<string, unknown> {
    const { threadId, status, targetBranch, targetBefore, conflictFiles, dirtyFiles, committedFiles, pullRequest, error } = result;
    return {
      thread_id: threadId,
      title: this.threads.getSync(threadId)?.title,
      result: status === 'conflict' && error === undefined ? 'conflict_being_solved' : status,
      ...(status === 'merged' ? { branch: targetBranch, branch_was_at: targetBefore } : {}),
      ...(status === 'blocked' ? { blocked_by: result.blockedBy } : {}),
      ...(error === undefined ? {} : { reason: error }),
      ...(conflictFiles === undefined ? {} : { conflict_files: conflictFiles }),
      ...(dirtyFiles === undefined ? {} : { user_files_in_the_way: dirtyFiles }),
      ...(committedFiles === undefined ? {} : { user_files_committed: committedFiles }),
      ...(pullRequest === undefined ? {} : { pull_request: pullRequest }),
      ...(status === 'conflict' && error === undefined
        ? { next: 'The thread solves it. The app then adds the work by itself, and you hear of it with the report of the thread.' }
        : {}),
    };
  }
}
