import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { isMcpToolName } from '#/tool/toolContract';

import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import { ISessionThreadsService } from './sessionThreads';

const WRITING_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'Bash']);

interface RunningCall {
  readonly projectId: string;
  readonly startedAt: number;
  readonly before: Promise<ReadonlySet<string> | undefined>;
}

/** Remembers which thread made a file in outputs/, whether with a file tool or with a command that names the folder. */
export interface IAgentOutputAuthorService {
  readonly _serviceBrand: undefined;
}

export const IAgentOutputAuthorService: ServiceIdentifier<IAgentOutputAuthorService> =
  createDecorator<IAgentOutputAuthorService>('agentOutputAuthorService');

export class AgentOutputAuthorService extends Disposable implements IAgentOutputAuthorService {
  declare readonly _serviceBrand: undefined;

  private readonly running = new Map<string, RunningCall>();

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @IProjectStoreService private readonly store: IProjectStoreService,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this._register(
      toolExecutor.registerHook({
        beforeExecute: async ({ call, args }) => {
          const { projectId, paths } = this.sessionProject;
          if (projectId === undefined || paths === undefined || !mayWriteTo(paths.outputsDir, call.name, args)) return;
          const before = this.outputsOf(projectId);
          this.running.set(call.id, { projectId, startedAt: Date.now(), before });
          await before;
        },
        observe: (event) => {
          if (event.type !== 'change' || event.snapshot.status === 'running') return;
          const running = this.running.get(event.call.id);
          this.running.delete(event.call.id);
          if (running !== undefined) void this.recordNew(running);
        },
      }),
    );
  }

  private async recordNew({ projectId, startedAt, before }: RunningCall): Promise<void> {
    const [old, now] = [await before, await this.outputsOf(projectId)];
    if (old === undefined || now === undefined) return;
    const made = [...now].filter((path) => !old.has(path));
    if (made.length === 0) return;
    try {
      await this.store.recordOutputAuthor(projectId, made, {
        threadId: this.threads.threadIdOf(this.scopeContext.agentId),
        since: startedAt,
      });
    } catch (error) {
      this.log.warn('could not record which thread made a file', {
        projectId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async outputsOf(projectId: string): Promise<ReadonlySet<string> | undefined> {
    try {
      return new Set((await this.store.listOutputs(projectId)).map((output) => output.path));
    } catch {
      return undefined;
    }
  }
}

function mayWriteTo(outputsDir: string, toolName: string, args: unknown): boolean {
  if (!WRITING_TOOLS.has(toolName) && !isMcpToolName(toolName)) return false;
  const text = JSON.stringify(args) ?? '';
  return text.includes(JSON.stringify(outputsDir).slice(1, -1)) || /KIMI_PROJECT_OUTPUTS|\boutputs\b/.test(text);
}
