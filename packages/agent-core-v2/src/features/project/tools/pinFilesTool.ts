import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentToolContext, AgentToolFields, NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';

import { changeThreadPins, PIN_LIMIT, PIN_NOTE_MAX, type ProjectPinEntry } from '../pinnedFiles';
import { ISessionProjectService } from '../projectSession';
import { IProjectStoreService } from '../projectStore';
import { ISessionThreadsService } from '../sessionThreads';

export const PIN_FILES_TOOL_NAME = 'PinFiles';

export const PinFilesInputSchema = z.object({
  pin: z
    .array(
      z.object({
        path: z.string().min(1).describe("An existing file or folder, absolute or relative to your thread's folder."),
        note: z.string().max(PIN_NOTE_MAX).optional().describe('One short line saying what it is.'),
      }),
    )
    .max(PIN_LIMIT)
    .optional()
    .describe('Files or folders to pin. Pinning a path again only changes its note.'),
  unpin: z.array(z.string().min(1)).optional().describe('Paths of your pins to take away. The files stay.'),
});

export type PinFilesInput = z.infer<typeof PinFilesInputSchema>;

export interface IPinFilesTool extends NativeAgentTool<PinFilesInput> {
  readonly _serviceBrand: undefined;
}

export const IPinFilesTool = createDecorator<IPinFilesTool>('projectPinFilesTool');

export const PIN_FILES_DESCRIPTION = [
  'Pin the finished result of your work, so that the user finds it under "Made by threads" in the project\'s details.',
  'Pin only what the user would want to open: usually one file, often none.',
  'Do not pin source files you changed along the way, logs, drafts, temporary files, or one file per step.',
  'Many files that belong together: pin their folder. Unpin what a newer file replaces.',
  'Large or temporary sets of files do not belong in the outputs folder.',
  `A thread has at most ${PIN_LIMIT} pins; a call that would exceed that pins nothing. No file is changed.`,
].join(' ');

export class PinFilesTool implements IPinFilesTool {
  declare readonly _serviceBrand: undefined;
  readonly name = PIN_FILES_TOOL_NAME;
  readonly description = PIN_FILES_DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(PinFilesInputSchema);

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @IProjectStoreService private readonly store: IProjectStoreService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
  ) {}

  prepare(_ctx: ToolPrepareContext<PinFilesInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: { description: 'Pinning files', concurrencySafe: false, approvalRule: this.name },
    };
  }

  async execute(
    ctx: ToolExecuteContext<PinFilesInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { projectId } = this.sessionProject;
    const threadId = this.threads.threadIdOf(this.scopeContext.agentId);
    if (projectId === undefined || threadId === undefined) return failedToolReturn('Only a thread of a project can pin files.');
    const pin = ctx.args.pin ?? [];
    const unpin = ctx.args.unpin ?? [];
    if (pin.length === 0 && unpin.length === 0) return failedToolReturn('Give the paths to pin or to unpin.');
    const workspace = this.threads.getSync(threadId)?.workspace;
    const mainFolder = (await this.store.get(projectId))?.workspacePath;
    const result = await changeThreadPins(this.store, projectId, {
      threadId,
      folder: workspace?.path ?? mainFolder,
      worktree: workspace?.kind === 'worktree' ? workspace.path : undefined,
      pin,
      unpin,
      userAskedFor: (name, path) => this.userAskedFor(name, path),
    });
    if (!result.ok) return failedToolReturn(result.message);
    return textToolReturn(
      JSON.stringify({
        ok: true,
        pinned: result.pinned.map(brief),
        unpinned: result.unpinned.map(brief),
        ...(result.notPinned.length === 0 ? {} : { not_pinned: result.notPinned }),
        pins: result.pins.map(brief),
      }),
    );
  }

  /** The user's latest message in this thread names the file. */
  private userAskedFor(name: string, path: string): boolean {
    const message = this.loop.history().findLast(
      (entry) => entry.role === 'user' && (entry.origin === undefined || entry.origin.kind === 'user'),
    );
    if (message === undefined) return false;
    const text = JSON.stringify(message.content ?? '');
    return text.includes(name) || text.includes(path);
  }
}

function brief(pin: ProjectPinEntry): Record<string, unknown> {
  return {
    name: pin.name,
    path: pin.path,
    kind: pin.kind,
    ...(pin.note === undefined ? {} : { note: pin.note }),
  };
}
