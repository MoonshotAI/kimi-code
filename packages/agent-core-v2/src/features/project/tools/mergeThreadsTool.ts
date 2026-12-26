import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { userMessageWaits, userWroteInTurn } from '../forwardedWords';
import { ISessionProjectService } from '../projectSession';
import { IProjectWorktreeService, type ProjectMergeResult } from '../projectWorktrees';
import { ISessionThreadsService } from '../sessionThreads';
import { workIsFinished } from '../threadOverview';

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
      "Only when the user asked to commit their own changes first: a short commit message that says what they are. The commit is made before the merge and holds only the user's files that are in the way.",
    ),
  cancel: z
    .boolean()
    .optional()
    .describe('True when the user changed their mind while a conflict is being solved: takes the approval back and merges nothing.'),
});

export type MergeThreadsInput = z.infer<typeof MergeThreadsInputSchema>;

/** The metadata of a call that auto-review allowed. Set by the permission gate, never by the model. */
export interface ReviewedMerge {
  readonly mergeAllowedByReview: true;
}

function wasAllowedByReview(context: AgentToolContext): boolean {
  return (context.metadata as Partial<ReviewedMerge> | undefined)?.mergeAllowedByReview === true;
}

export interface IMergeThreadsTool extends NativeAgentTool<MergeThreadsInput> {
  readonly _serviceBrand: undefined;
}

export const IMergeThreadsTool = createDecorator<IMergeThreadsTool>('projectMergeThreadsTool');

const DESCRIPTION = [
  'Add the committed work of finished Project Threads to the branch it is meant for, in the main folder on this computer. It never pushes and never touches GitHub.',
  'Call it when the user writes or clicks that they want this. After the report of a thread, call it only when the user said so in advance or the Instructions of the project say so: auto-review then checks it, and without a clear yes nothing is merged.',
  'On a conflict the thread solves it, and the app then completes the merge by itself and tells you: do not call this again for it and do not ask again.',
  "It leaves the user's own uncommitted changes alone and says when they are in the way. A thread with an open pull request is left out.",
].join(' ');

const NOT_ASKED_FOR =
  'The user wrote nothing in this turn and no auto-review could confirm that they want this, so nothing was merged. Ask the user with WrapUp, `ask` and `options`, unless they were asked already.';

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
      if (!userWroteInTurn(this.loop, context.turnId, call.id)) {
        const refused = wasAllowedByReview(context) ? await this.notFitInAdvance(ids, args) : NOT_ASKED_FOR;
        if (refused !== undefined) return failedToolReturn(refused);
      }
      const message = args.commit_user_changes?.trim();
      const records = await this.worktrees.list(projectId).catch(() => []);
      const hasWorktree = (id: string): boolean =>
        records.some((record) => (record.threadId ?? record.lastThreadId) === id && (record.state === 'in_use' || record.state === 'kept'));
      const elsewhere = ids.filter((id) => this.threads.getSync(id)?.workspace?.kind === 'folder' && !hasWorktree(id));
      const inRepo = ids.filter((id) => !elsewhere.includes(id));
      const results = inRepo.length === 0 ? [] : await this.worktrees.merge(projectId, inRepo, message ? { commitUserFiles: message } : {});
      const leftBehind = await this.leftBehind(projectId, results.filter((result) => result.status === 'merged').map((result) => result.threadId));
      return textToolReturn(
        JSON.stringify({
          results: [...results.map((result) => this.describe(result)), ...elsewhere.map((id) => this.outsideRepository(id))],
          ...(leftBehind.length === 0
            ? {}
            : {
                left_behind: leftBehind,
                note: 'Not everything of these threads was added: the worktrees in left_behind still hold work that is not in the branch. Tell the user.',
              }),
          pushed: false,
        }),
      );
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }

  /** What the user said in advance is about finished work, and their own files need their word of the moment. */
  private async notFitInAdvance(ids: readonly string[], args: MergeThreadsInput): Promise<string | undefined> {
    if (args.commit_user_changes !== undefined) {
      return "Nothing was merged. The user's own changes are only committed in a turn in which the user asks for it. Ask them.";
    }
    if (userMessageWaits(this.loop)) return 'Nothing was merged. The user has just written something: read that first.';
    for (const id of ids) {
      const thread = await this.threads.get(id);
      if (thread === undefined || !workIsFinished(thread)) return `Nothing was merged. The work of ${thread?.title ?? id} is not finished.`;
    }
    return undefined;
  }

  /** Other worktrees of a merged thread that still hold work: one merge takes one worktree of a thread. */
  private async leftBehind(projectId: string, ids: readonly string[]): Promise<readonly Record<string, unknown>[]> {
    if (ids.length === 0) return [];
    const records = (await this.worktrees.list(projectId).catch(() => [])).filter((record) => {
      const owner = record.threadId ?? record.lastThreadId;
      return owner !== undefined && ids.includes(owner) && (record.state === 'in_use' || record.state === 'kept');
    });
    if (records.length === 0) return [];
    const checks = await this.worktrees.inspect(projectId, records.map((record) => record.id)).catch(() => []);
    return records.flatMap((record) => {
      const check = checks.find((item) => item.worktreeId === record.id);
      if (check === undefined || (check.unmergedCommits === 0 && check.uncommittedFiles.length === 0)) return [];
      const threadId = (record.threadId ?? record.lastThreadId)!;
      const thread = this.threads.getSync(threadId);
      const working = record.threadId !== undefined && thread?.status === 'working';
      return [{
        thread_id: threadId,
        title: thread?.title,
        worktree: record.path,
        ...(record.branch === undefined ? {} : { branch: record.branch }),
        ...(check.unmergedCommits === 0 ? {} : { unmerged_commits: check.unmergedCommits }),
        ...(check.uncommittedFiles.length === 0 ? {} : { uncommitted_files: check.uncommittedFiles.length }),
        next: working
          ? 'The thread still works in this worktree; add it when the thread has finished.'
          : 'Not in the branch yet. Call MergeThreads again for this thread to add it.',
      }];
    });
  }

  /** MergeThreads adds work to the project's own repository only. */
  private outsideRepository(threadId: string): Record<string, unknown> {
    const thread = this.threads.getSync(threadId);
    return {
      thread_id: threadId,
      title: thread?.title,
      result: 'failed',
      reason: `${thread?.title ?? threadId} works in ${thread?.workspace?.path ?? 'another folder'}, outside the project's repository. MergeThreads adds work to the project's repository only, so there is nothing to merge; its changes are already in that folder.`,
    };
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
