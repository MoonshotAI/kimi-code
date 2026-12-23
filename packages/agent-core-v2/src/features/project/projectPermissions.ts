import { isAbsolute, normalize, relative, resolve } from 'pathe';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import type { ToolAuthorizationDecision } from '#/agent/permissionPolicy/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { denyToolExecution, IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { type AgentToolDecisionContext } from '#/agent/toolExecutor/toolExecutor';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { sessionMetadataDataKey } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionStateService } from '#/session/state/sessionState';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import {
  PROJECT_THREAD_READ_ONLY_LABEL_KEY,
  type ProjectDirectoryPaths,
} from './projectTypes';

export interface IAgentProjectGuardService {
  readonly _serviceBrand: undefined;
}

export const IAgentProjectGuardService: ServiceIdentifier<IAgentProjectGuardService> =
  createDecorator<IAgentProjectGuardService>('agentProjectGuardService');

export class AgentProjectGuardService extends Disposable implements IAgentProjectGuardService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly projectStore: IProjectStoreService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ISessionStateService private readonly sessionState: ISessionStateService,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @IAgentPermissionGate permissionGate: IAgentPermissionGate,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
  ) {
    super();
    this._register(
      permissionGate.registerAuthorization((context) => this.authorizeToolExecution(context)),
    );
  }

  private async authorizeToolExecution(
    context: AgentToolDecisionContext,
  ): Promise<ToolAuthorizationDecision | undefined> {
    if (context.context.origin === 'shellCommand') return undefined;
    const projectId = this.sessionProject.projectId;
    const paths = this.sessionProject.paths;
    if (projectId === undefined || paths === undefined) return undefined;

    const toolName = context.call.name;
    if (toolName !== 'Write' && toolName !== 'Edit') return undefined;

    const targetPath = this.resolveMutationTarget(context);
    if (targetPath === undefined) return undefined;

    if (isInsideDir(targetPath, paths.memoryDir) || isInsideDir(targetPath, paths.outputsDir)) {
      return { kind: 'approve', final: true };
    }

    if (this.scopeContext.agentId === MAIN_AGENT_ID && isInsideDir(targetPath, paths.rolesDir)) {
      return { kind: 'approve', final: true };
    }

    if (isProtectedProjectPath(targetPath, paths)) {
      return {
        kind: 'deny',
        result: denyToolExecution(
          this.toolApproval.formatDenyMessage(
            'Project configuration, instructions, roles, and reference files are read-only for threads. Write shared notes to memory/ or deliverables to outputs/ instead.',
          ),
        ),
      };
    }

    const meta = await this.projectStore.get(projectId).catch(() => undefined);
    const authorizedPaths = meta?.authorizedPaths ?? [];
    if (
      authorizedPaths.some((authorized) => isSameOrInsidePath(targetPath, authorized)) &&
      !isSameOrInsidePath(targetPath, this.workspaceCtx.workDir)
    ) {
      return {
        kind: 'deny',
        result: denyToolExecution(
          this.toolApproval.formatDenyMessage(
            'Pinned external project context files outside the workspace are read-only.',
          ),
        ),
      };
    }

    if (this.scopeContext.agentId === MAIN_AGENT_ID) {
      return {
        kind: 'deny',
        result: denyToolExecution(
          this.toolApproval.formatDenyMessage(
            'As the Project Coordinator, you cannot edit workspace files directly. Delegate workspace edits to a Thread via ThreadCreate, or write custom roles to roles/, notes to memory/, and deliverables to outputs/.',
          ),
        ),
      };
    }

    if (await this.isReadOnlyThread()) {
      return {
        kind: 'deny',
        result: denyToolExecution(
          this.toolApproval.formatDenyMessage(
            'This Thread is configured as read-only for the workspace. You may read workspace files and write notes/deliverables to the project memory/ or outputs/ directories.',
          ),
        ),
      };
    }

    return undefined;
  }

  private resolveMutationTarget(context: AgentToolDecisionContext): string | undefined {
    const prepared = context.prepared as { readonly path?: unknown } | undefined;
    if (typeof prepared?.path === 'string' && prepared.path.length > 0) {
      return normalize(prepared.path);
    }
    const args = context.args as { readonly path?: unknown } | undefined;
    if (typeof args?.path !== 'string' || args.path.trim().length === 0) return undefined;
    const raw = args.path.trim();
    return isAbsolute(raw) ? normalize(raw) : resolve(this.workspaceCtx.workDir, raw);
  }

  private async isReadOnlyThread(): Promise<boolean> {
    const cached = this.sessionState.has(sessionMetadataDataKey)
      ? this.sessionState.get(sessionMetadataDataKey)
      : undefined;
    const meta = cached ?? (await this.sessionMetadata.read());
    const agentMeta = meta.agents?.[this.scopeContext.agentId];
    return agentMeta?.labels?.[PROJECT_THREAD_READ_ONLY_LABEL_KEY] === 'true';
  }
}

export function isProtectedProjectPath(
  targetPath: string,
  paths: ProjectDirectoryPaths,
): boolean {
  const normalized = normalize(targetPath);
  if (normalized === normalize(paths.projectFile)) return true;
  if (normalized === normalize(paths.instructionsFile)) return true;
  if (isInsideDir(normalized, paths.filesDir)) return true;
  if (isInsideDir(normalized, paths.rolesDir)) return true;
  return false;
}

export function isInsideDir(targetPath: string, dirPath: string): boolean {
  const rel = relative(normalize(dirPath), normalize(targetPath));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function isSameOrInsidePath(targetPath: string, rootPath: string): boolean {
  const rel = relative(normalize(rootPath), normalize(targetPath));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
