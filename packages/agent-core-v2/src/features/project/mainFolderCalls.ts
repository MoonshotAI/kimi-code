import { normalize, resolve } from 'pathe';

import { createDecorator, IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { toPermissionPolicyContext } from '#/agent/permissionPolicy/context';
import { BashReadOnlyApprovePermissionPolicyService } from '#/agent/permissionPolicy/policies/bash-read-only';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { type AgentToolDecisionContext, IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { isMcpToolName } from '#/tool/toolContract';

import { ISessionMainFolderWatch, type MainFolderCall } from './mainFolderWatch';
import { FILE_MUTATION_TOOLS, stringLeaves } from './projectPermissions';
import type { ProjectThreadRecord } from './projectTypes';
import { ISessionThreadsService } from './sessionThreads';
import { readShellPaths, type ShellScope } from './shellPaths';

/** Tells the watch of the main folder which tool calls of a thread and its helpers may change files, and when. */
export interface IAgentMainFolderCallsService {
  readonly _serviceBrand: undefined;
}

export const IAgentMainFolderCallsService: ServiceIdentifier<IAgentMainFolderCallsService> =
  createDecorator<IAgentMainFolderCallsService>('agentMainFolderCallsService');

export class AgentMainFolderCallsService extends Disposable implements IAgentMainFolderCallsService {
  declare readonly _serviceBrand: undefined;

  private readonly bashReadOnly: BashReadOnlyApprovePermissionPolicyService;

  constructor(
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @ISessionThreadsService threads: ISessionThreadsService,
    @ISessionMainFolderWatch watch: ISessionMainFolderWatch,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IInstantiationService instantiation: IInstantiationService,
  ) {
    super();
    this.bashReadOnly = instantiation.createInstance(BashReadOnlyApprovePermissionPolicyService);
    this._register(
      toolExecutor.registerHook({
        beforeExecute: async (context) => {
          // The user typed this command.
          if (context.context.origin === 'shellCommand') return;
          const threadId = threads.threadIdOf(scopeContext.agentId);
          const thread = threadId === undefined ? undefined : await threads.get(threadId);
          const call = thread === undefined ? undefined : await this.mayWrite(context, thread);
          if (thread !== undefined && call !== undefined) await watch.callStarted(thread, context.call.id, call);
        },
        observe: (event) => {
          if (event.type !== 'change' || ['running', 'stopping'].includes(event.snapshot.status)) return;
          watch.callEnded(event.call.id);
        },
      }),
    );
  }

  private async mayWrite(
    context: AgentToolDecisionContext,
    { workspace }: ProjectThreadRecord,
  ): Promise<MainFolderCall | undefined> {
    const { name } = context.call;
    if (FILE_MUTATION_TOOLS.has(name)) {
      const writes = (context.prepared?.accesses ?? []).flatMap((access) =>
        access.kind === 'file' && access.operation !== 'read' ? [normalize(access.path)] : [],
      );
      return { writes, readings: [] };
    }
    if (context.prepared?.readOnlyHint === true) return undefined;
    const base = workspace?.kind === 'worktree' ? workspace.path : this.workspaceCtx.workDir;
    const scope: ShellScope = { cwd: base, osHomeDir: this.bootstrap.osHomeDir, env: {} };
    if (isMcpToolName(name)) {
      return { writes: [], readings: stringLeaves(context.args).map((text) => readShellPaths(text, scope)) };
    }
    if (name !== 'Bash') return undefined;
    if ((await this.bashReadOnly.evaluate(toPermissionPolicyContext(context)))?.kind === 'approve') return undefined;
    const args = context.args as { readonly command?: unknown; readonly cwd?: unknown } | undefined;
    const cwd = typeof args?.cwd === 'string' ? resolve(base, args.cwd) : base;
    const reading = readShellPaths(typeof args?.command === 'string' ? args.command : '', { ...scope, cwd });
    return { writes: [], readings: [{ ...reading, paths: [...reading.paths, { pattern: cwd, written: false, recursive: false }] }] };
  }
}
