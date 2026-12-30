import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'pathe';
import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { QuestionAnswers, QuestionRequest, QuestionResponse, QuestionResult } from '#/features/interaction/question';
import { interactions } from '#/human/interaction/facade';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
  INTERACTION_TAG_TOOL_CALL_ID,
  INTERACTION_TAG_TURN_ID,
  isInteractionCancellation,
  type InteractionCancellation,
} from '#/human/interaction/interaction';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';

import { userMessageWaits, userWroteInTurn } from '../forwardedWords';
import { canonicalPath, isSameOrInsidePath } from '../projectPaths';
import { ISessionThreadsService, type ThreadMoveDestination } from '../sessionThreads';

export const ThreadMoveInputSchema = z.object({
  thread_id: z.string().min(1).describe('The thread to move.'),
  to: z
    .enum(['worktree', 'main', 'folder'])
    .describe('"worktree": a new git worktree of the project; "main": back to the project\'s main folder; "folder": another folder on this computer, given in `path`.'),
  path: z.string().min(1).optional().describe('For "folder": the absolute path of the folder, or one starting with ~/.'),
  base: z.string().min(1).optional().describe('For "worktree": branch or commit it starts from. Defaults to the last commit of the main folder.'),
  branch: z.string().min(1).optional().describe('For "worktree": name of the new branch. Defaults to a generated name.'),
  include_uncommitted: z
    .boolean()
    .optional()
    .describe('For "worktree": whether to copy the uncommitted changes of the main folder into it. Leave it out unless the user said what they want.'),
});

export type ThreadMoveInput = z.infer<typeof ThreadMoveInputSchema>;

export interface IThreadMoveTool extends NativeAgentTool<ThreadMoveInput> {
  readonly _serviceBrand: undefined;
}

export const IThreadMoveTool = createDecorator<IThreadMoveTool>('projectThreadMoveTool');

/** Marks the question that asks the user to trust a folder; only the user may answer it. */
export const FOLDER_TRUST_QUESTION_TAG = 'folderTrust';
export const FOLDER_TRUST_YES = 'Trust and move';
export const FOLDER_TRUST_NO = "Don't move";

const DESCRIPTION =
  'Move a Project Thread to another folder: a new worktree of the project, back to the main folder, or another folder on this computer. It keeps its conversation, role and model. A running thread finishes its present step and goes on there by itself. Nothing is deleted: a worktree it leaves stays with its branch and changes. You may move a thread into a new worktree or back to the main folder by yourself, for example when two threads get in each other\'s way. Move it to another folder only when the user asked for it; the user is asked to trust a folder that is not trusted yet.';

const ASK_FIRST =
  'The user did not ask in this turn to move this thread to that folder, so it was not moved. Ask the user with WrapUp, `ask` and `options`, and move it when they agree.';

export class ThreadMoveTool implements IThreadMoveTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ThreadMove' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ThreadMoveInputSchema);

  constructor(
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionContext private readonly session: ISessionContext,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @IProjectTrustStore private readonly trust: IProjectTrustStore,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
  ) {}

  prepare({ args }: ToolPrepareContext<ThreadMoveInput>): ToolPreparation<AgentToolPrepared> {
    const title = this.threads.getSync(args.thread_id)?.title ?? args.thread_id;
    const where = args.to === 'worktree' ? 'a new worktree' : args.to === 'main' ? 'the main folder' : (args.path ?? 'another folder');
    return {
      type: 'execute',
      prepared: { description: `Moving ${title} to ${where}`, concurrencySafe: false, approvalRule: this.name },
    };
  }

  async execute(
    ctx: ToolExecuteContext<ThreadMoveInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args, call, context, signal } = ctx;
    const thread = this.threads.getSync(args.thread_id);
    if (thread === undefined) return failedToolReturn(`There is no thread "${args.thread_id}".`);
    try {
      let destination: ThreadMoveDestination;
      if (args.to === 'folder') {
        const folder = await this.checkFolder(args.path);
        if (typeof folder !== 'string') return failedToolReturn(folder.refused);
        if (await this.trust.forRoot(folder).get()) {
          if (!userWroteInTurn(this.loop, context.turnId, call.id)) return failedToolReturn(ASK_FIRST);
        } else {
          const answer = await this.askToTrust(folder, thread.title, { toolCallId: call.id, turnId: context.turnId, signal });
          if (answer === 'wrote') {
            return failedToolReturn(
              `${thread.title} was not moved: the user wrote a message instead of answering the trust question with one of its buttons, so ${folder} is not trusted. Read their message; if they still want the move, call ThreadMove again and the question comes again.`,
            );
          }
          if (answer === 'no') return failedToolReturn(`The user did not trust ${folder}, so ${thread.title} was not moved and works on where it was.`);
          await this.trust.forRoot(folder).trust();
        }
        destination = { kind: 'folder', path: folder };
      } else if (args.to === 'main') {
        destination = { kind: 'main' };
      } else {
        destination = {
          kind: 'worktree',
          ...(args.base === undefined ? {} : { base: args.base }),
          ...(args.branch === undefined ? {} : { branch: args.branch }),
          ...(args.include_uncommitted === undefined ? {} : { includeUncommitted: args.include_uncommitted }),
        };
      }
      const result = await this.threads.move(thread.id, destination);
      if (result.kind === 'uncommitted') {
        return failedToolReturn(
          `${thread.title} was not moved: the main folder has uncommitted changes (${result.files.join(', ')}). Ask the user with WrapUp, \`ask\` and \`options\`, whether to copy them into the new worktree, unless they said so already; then call ThreadMove again with include_uncommitted.`,
        );
      }
      const { workspace } = result.thread;
      return textToolReturn(
        JSON.stringify({
          thread_id: result.thread.id,
          title: result.thread.title,
          moved_to: workspace?.path,
          kind: workspace?.kind,
          ...(workspace?.kind === 'worktree' && workspace.branch !== undefined ? { branch: workspace.branch } : {}),
          from: result.from.path,
          ...(result.waits ? { note: 'It finishes its present step first and then goes on there by itself.' } : {}),
          ...(result.from.kind === 'worktree' ? { left: 'The worktree it left stays as it was, with its branch and changes.' } : {}),
          ...(result.notes.length === 0 ? {} : { notes: result.notes }),
        }),
      );
    } catch (error) {
      if (signal.aborted) throw error;
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }
  }

  private async checkFolder(path: string | undefined): Promise<string | { readonly refused: string }> {
    const given = path?.trim();
    if (given === undefined || given === '') return { refused: 'Give the folder in `path`.' };
    const home = this.bootstrap.osHomeDir;
    const expanded = given === '~' ? home : given.startsWith('~/') ? join(home, given.slice(2)) : given;
    if (!isAbsolute(expanded)) return { refused: `Give the whole path of the folder, not "${given}".` };
    const folder = await canonicalPath(normalize(expanded));
    const info = await stat(folder).catch(() => undefined);
    if (info === undefined) return { refused: `There is no folder ${folder}.` };
    if (!info.isDirectory()) return { refused: `${folder} is a file, not a folder.` };
    if (folder === '/' || /^[A-Za-z]:\/?$/.test(folder)) return { refused: 'A thread cannot work in the root of the file system.' };
    if (folder === (await canonicalPath(home))) return { refused: 'A thread cannot work in the home folder itself; choose a folder inside it.' };
    if (isSameOrInsidePath(folder, await canonicalPath(this.bootstrap.homeDir))) {
      return { refused: `${folder} belongs to the app's own data; a thread cannot work there.` };
    }
    const main = this.session.cwd;
    if (main !== '' && folder === (await canonicalPath(main))) {
      return { refused: 'That is the main folder of the project; move the thread there with `to: "main"`.' };
    }
    return folder;
  }

  /** Only the user answers this question; anything but a yes counts as no. */
  private async askToTrust(
    folder: string,
    title: string,
    { toolCallId, turnId, signal }: { readonly toolCallId: string; readonly turnId: number; readonly signal: AbortSignal },
  ): Promise<'yes' | 'no' | 'wrote'> {
    const shown = homeRelative(folder, await canonicalPath(this.bootstrap.osHomeDir));
    const question = `Trust ${shown} and move ${title} there?`;
    const id = `question_${randomUUID()}`;
    const payload: QuestionRequest = {
      turnId,
      toolCallId,
      questions: [
        {
          question,
          header: 'Trust folder',
          body: "This folder's instructions will apply to the sub-session and can direct the agent to run commands, so make sure you trust the people who wrote them. Trust is remembered for this folder.",
          folderTrust: { path: folder, shown, thread: title },
          options: [{ label: FOLDER_TRUST_YES }, { label: FOLDER_TRUST_NO }],
        },
      ],
    };
    const pending = interactions.request<QuestionRequest, unknown>({
      id,
      kind: 'question',
      payload,
      tags: {
        [INTERACTION_TAG_AGENT_ID]: this.scopeContext.agentId,
        [INTERACTION_TAG_SESSION_ID]: this.session.sessionId,
        [INTERACTION_TAG_TOOL_CALL_ID]: toolCallId,
        [INTERACTION_TAG_TURN_ID]: turnId,
        [FOLDER_TRUST_QUESTION_TAG]: folder,
      },
    });
    const stopped: InteractionCancellation = { cancelled: true, reason: 'turn_ended' };
    const onAbort = (): void => {
      interactions.respond(id, stopped);
    };
    let wrote = false;
    const onMessage = (): void => {
      if (!userMessageWaits(this.loop)) return;
      wrote = true;
      interactions.respond(id, { cancelled: true, reason: 'turn_ended' } satisfies InteractionCancellation);
    };
    const stopWatching = this.loop.loop.onDidChangeQueue(onMessage);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await pending;
      signal.throwIfAborted();
      if (wrote) return 'wrote';
      if (isInteractionCancellation(response)) return 'no';
      const result = response as QuestionResult;
      if (result === null) return 'no';
      const answers: QuestionAnswers = isQuestionResponse(result) ? result.answers : result;
      return answers[question] === FOLDER_TRUST_YES ? 'yes' : 'no';
    } finally {
      stopWatching();
      signal.removeEventListener('abort', onAbort);
    }
  }
}

function isQuestionResponse(result: QuestionAnswers | QuestionResponse): result is QuestionResponse {
  const answers = (result as { readonly answers?: unknown }).answers;
  return typeof answers === 'object' && answers !== null;
}

function homeRelative(folder: string, home: string): string {
  const root = home.replace(/\/+$/, '');
  return root !== '' && folder.startsWith(`${root}/`) ? `~${folder.slice(root.length)}` : folder;
}
