import { dirname, isAbsolute, join, normalize, resolve } from 'pathe';

import { createDecorator, IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { toPermissionPolicyContext } from '#/agent/permissionPolicy/context';
import { BashReadOnlyApprovePermissionPolicyService } from '#/agent/permissionPolicy/policies/bash-read-only';
import type { ToolAuthorizationDecision } from '#/agent/permissionPolicy/types';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { isToolActive } from '#/agent/toolPolicy/evaluate';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { denyToolExecution, IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { type AgentToolDecisionContext } from '#/agent/toolExecutor/toolExecutor';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { subagentParentAgentId } from '#/session/agentLifecycle/subagentMetadata';
import { type AgentMeta, ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { sessionMetadataDataKey } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionStateService } from '#/session/state/sessionState';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { mcpToolOriginOf } from '#/mcpCore/tool-naming';
import { isMcpToolName } from '#/tool/toolContract';

import { COORDINATOR_TOOLS, coordinatorToolRefusal } from './coordinatorTools';
import { canonicalPath, isInsideDir, isSameOrInsidePath } from './projectPaths';
import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import {
  PROJECT_THREAD_LABEL_KEY,
  PROJECT_THREAD_LABEL_VALUE,
  PROJECT_THREAD_READ_ONLY_LABEL_KEY,
  PROJECT_THREAD_ROLE_LABEL_KEY,
  type KimiProjectMeta,
  type ProjectDirectoryPaths,
  type ProjectThreadRecord,
  type RoleLimits,
} from './projectTypes';
import type { ProjectScriptKind } from './projectWorktrees';
import { BUILT_IN_BROWSER_TOOL, isReadOnlyAccess, refusedByRole } from './roleAccess';
import { NO_ACCESS } from './roleFields';
import { ISessionThreadsService } from './sessionThreads';
import { readShellPaths, type ShellReading, type ShellScope, shellReaches } from './shellPaths';

const FILE_MUTATION_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'NotebookEdit']);
const NO_PROJECT_MESSAGE =
  'The project of this conversation was deleted or cannot be read, so its agents may not use tools.';
const READ_ONLY_CALL_MESSAGE =
  'This thread is read-only. Run only commands that change nothing (for example ls, cat, git log), or use Write for notes in memory/ and deliverables in outputs/.';
const ROLE_UNREADABLE_MESSAGE =
  'The role of this thread cannot be read, so it is not known what the role allows. Tell the coordinator.';
const MAX_AGENT_DEPTH = 16;

export interface IAgentProjectGuardService {
  readonly _serviceBrand: undefined;
}

export const IAgentProjectGuardService: ServiceIdentifier<IAgentProjectGuardService> =
  createDecorator<IAgentProjectGuardService>('agentProjectGuardService');

interface OwningThread {
  readonly record?: ProjectThreadRecord;
  readonly readOnly: boolean;
  readonly limits: RoleLimits;
}

interface FileTarget {
  readonly path: string;
  readonly write: boolean;
  readonly searchesBelow: boolean;
}

export class AgentProjectGuardService extends Disposable implements IAgentProjectGuardService {
  declare readonly _serviceBrand: undefined;

  private readonly bashReadOnly: BashReadOnlyApprovePermissionPolicyService;

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly projectStore: IProjectStoreService,
    @ISessionThreadsService private readonly threads: ISessionThreadsService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @ISessionStateService private readonly sessionState: ISessionStateService,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentPermissionGate permissionGate: IAgentPermissionGate,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
    @IInstantiationService instantiation: IInstantiationService,
  ) {
    super();
    this.bashReadOnly = instantiation.createInstance(BashReadOnlyApprovePermissionPolicyService);
    this._register(
      permissionGate.registerAuthorization((context) => this.authorizeToolExecution(context), {
        repeatBeforeExecution: true,
      }),
    );
  }

  private async authorizeToolExecution(
    context: AgentToolDecisionContext,
  ): Promise<ToolAuthorizationDecision | undefined> {
    if (context.context.origin === 'shellCommand') return undefined;
    const projectId = this.sessionProject.projectId;
    const paths = this.sessionProject.paths;
    const isMain = this.scopeContext.agentId === MAIN_AGENT_ID;
    const thread = isMain ? undefined : await this.findOwningThread();
    if (projectId === undefined || paths === undefined) {
      return thread === undefined ? undefined : this.deny(NO_PROJECT_MESSAGE);
    }
    const meta = await this.projectStore.get(projectId).catch(() => undefined);
    if (meta === undefined) return this.deny(NO_PROJECT_MESSAGE);

    const refused = thread === undefined ? undefined : this.refuse(context.call.name, thread);
    if (refused !== undefined && !(refused.exceptNotes && FILE_MUTATION_TOOLS.has(context.call.name))) {
      return this.deny(refused.message);
    }

    const targets = this.resolveTargets(context, thread);
    const readings = this.readTexts(context, thread, paths);

    const approvalsDir = join(dirname(this.projectStore.projectsDir), 'approvals');
    if (await reaches(approvalsDir, targets, readings, { named: context.call.name === 'Bash' })) {
      return this.deny(
        'The approvals folder belongs to the app. Agents cannot read, search or change it, or a folder that contains it.',
      );
    }

    const revoked = await this.findRevoked(meta, targets, readings, thread, paths);
    if (revoked !== undefined) {
      return this.deny(
        `The user took back access to ${revoked}. Do not read, search or change it, or a folder that contains it.`,
      );
    }

    if (isMain && !COORDINATOR_TOOLS.has(context.call.name)) return this.deny(coordinatorToolRefusal(context.call.name));

    const writes = await Promise.all(
      targets.filter((target) => target.write).map((target) => canonicalPath(target.path)),
    );
    if (writes.length > 0) {
      const inProject = await this.authorizeProjectFiles(projectId, paths, writes, thread);
      if (inProject !== undefined) return inProject;
    }

    if (refused !== undefined) return this.deny(refused.message);
    if (thread?.readOnly === true) {
      const denied = await this.authorizeReadOnly(context, writes.length > 0);
      if (denied !== undefined) return denied;
    }

    if (await this.changesProjectFromOutside(context, readings, paths)) {
      return this.deny(
        "Shell commands and MCP tools may not change the project's settings, instructions, roles, reference files or worktree records. Commands that only read them may run. The coordinator changes roles with RoleWrite.",
      );
    }

    if (writes.length === 0) return undefined;

    if (isMain) {
      return this.deny(
        'As the Project Coordinator, you cannot edit workspace files directly. Delegate workspace edits to a Thread via ThreadCreate, change roles with RoleWrite, and write notes to memory/ and deliverables to outputs/.',
      );
    }

    const mainFolders = await Promise.all(
      [this.workspaceCtx.workDir, meta.workspacePath]
        .filter((dir): dir is string => dir !== undefined && dir.length > 0)
        .map(canonicalPath),
    );
    const authorized = await Promise.all((meta.authorizedPaths ?? []).map(canonicalPath));
    const worktree =
      thread?.record?.workspace?.kind === 'worktree' ? thread.record.workspace.path : undefined;
    const worktreeRoot = worktree === undefined ? undefined : await canonicalPath(worktree);

    for (const target of writes) {
      if (worktreeRoot !== undefined && isSameOrInsidePath(target, worktreeRoot)) continue;
      const inMainFolder = mainFolders.some((dir) => isSameOrInsidePath(target, dir));
      if (!inMainFolder && authorized.some((dir) => isSameOrInsidePath(target, dir))) {
        return this.deny(
          'Pinned external project context files outside the workspace are read-only.',
        );
      }
      if (inMainFolder && worktree !== undefined) {
        return this.deny(`Work in your worktree: ${worktree}`);
      }
    }
    return undefined;
  }

  /** Without the right to edit files a thread may still write notes and deliverables of the project. */
  private refuse(
    toolName: string,
    { record, limits }: OwningThread,
  ): { readonly message: string; readonly exceptNotes: boolean } | undefined {
    const source = isMcpToolName(toolName) ? 'mcp' : 'builtin';
    if (
      !isToolActive({ disallowedTools: record?.disallowedTools }, toolName, source) ||
      !isToolActive({ disallowedTools: limits.disallowedTools }, toolName, source)
    ) {
      return { message: `This thread may not use the tool ${toolName}.`, exceptNotes: false };
    }
    const called = { name: toolName, origin: mcpToolOriginOf(this.toolRegistry.resolve(toolName)) };
    const byList = refusedByRole({ tools: limits.tools }, called);
    if (byList !== undefined) return { message: byList, exceptNotes: false };
    const byAccess = refusedByRole({ access: limits.access }, called);
    if (byAccess === undefined) return undefined;
    return {
      message: limits.access === NO_ACCESS ? `${ROLE_UNREADABLE_MESSAGE} ${byAccess}` : byAccess,
      exceptNotes: limits.access !== NO_ACCESS,
    };
  }

  private async authorizeProjectFiles(
    projectId: string,
    paths: ProjectDirectoryPaths,
    writes: readonly string[],
    thread: OwningThread | undefined,
  ): Promise<ToolAuthorizationDecision | undefined> {
    const root = await canonicalPath(paths.rootDir);
    const at = (path: string): string => join(root, path.slice(paths.rootDir.length));
    const scripts: ReadonlyMap<string, ProjectScriptKind> = new Map([
      [at(paths.setupScriptFile), 'setup'],
      [at(paths.cleanupScriptFile), 'cleanup'],
    ]);
    const protectedFiles = new Set(
      [paths.projectFile, paths.instructionsFile, paths.worktreesFile].map((path) => at(path).toLowerCase()),
    );

    if (
      writes.some(
        (path) =>
          protectedFiles.has(path.toLowerCase()) ||
          isSameOrInsidePath(path, at(paths.filesDir)) ||
          isSameOrInsidePath(path, at(paths.rolesDir)),
      )
    ) {
      return this.deny(
        'Project configuration, instructions, roles, and reference files cannot be edited directly; they are read-only. The coordinator changes roles with RoleWrite and RoleDelete. Write shared notes to memory/ or deliverables to outputs/ instead.',
      );
    }

    const allApproved = writes.every(
      (path) =>
        scripts.has(path) ||
        isInsideDir(path, at(paths.memoryDir)) ||
        isInsideDir(path, at(paths.outputsDir)),
    );
    if (!allApproved) return undefined;
    for (const path of writes) {
      const kind = scripts.get(path);
      if (kind === undefined) continue;
      await this.projectStore
        .recordScriptChange(projectId, kind, {
          threadId: thread?.record?.id ?? this.scopeContext.agentId,
          title: thread?.record?.title ?? this.scopeContext.agentId,
        })
        .catch(() => undefined);
    }
    return { kind: 'approve', final: true };
  }

  private async authorizeReadOnly(
    context: AgentToolDecisionContext,
    writesFiles: boolean,
  ): Promise<ToolAuthorizationDecision | undefined> {
    const toolName = context.call.name;
    if (writesFiles || FILE_MUTATION_TOOLS.has(toolName)) {
      return this.deny(
        'This thread is read-only. You may read workspace files and write notes/deliverables to the project memory/ or outputs/ directories.',
      );
    }
    if (
      isMcpToolName(toolName) &&
      toolName !== BUILT_IN_BROWSER_TOOL &&
      context.prepared?.readOnlyHint !== true
    ) {
      return this.deny(READ_ONLY_CALL_MESSAGE);
    }
    if (toolName === 'Bash') {
      const verdict = await this.bashReadOnly.evaluate(toPermissionPolicyContext(context));
      if (verdict?.kind !== 'approve') return this.deny(READ_ONLY_CALL_MESSAGE);
    }
    return undefined;
  }

  private async findRevoked(
    meta: KimiProjectMeta,
    targets: readonly FileTarget[],
    readings: readonly ShellReading[],
    thread: OwningThread | undefined,
    paths: ProjectDirectoryPaths,
  ): Promise<string | undefined> {
    if (meta.revokedPaths === undefined) return undefined;
    const allowed = await Promise.all(
      [
        ...(meta.authorizedPaths ?? []),
        this.baseDirOf(thread),
        this.workspaceCtx.workDir,
        ...this.workspaceCtx.additionalDirs.filter((dir) => meta.revokedPaths?.includes(dir) !== true),
        paths.rootDir,
      ].map(canonicalPath),
    );
    for (const revoked of meta.revokedPaths) {
      const root = await canonicalPath(revoked);
      if (allowed.some((dir) => isSameOrInsidePath(root, dir))) continue;
      const except = allowed.filter((dir) => isSameOrInsidePath(dir, root));
      if (await reaches(revoked, targets, readings, { except })) return revoked;
    }
    return undefined;
  }

  private async changesProjectFromOutside(
    context: AgentToolDecisionContext,
    readings: readonly ShellReading[],
    paths: ProjectDirectoryPaths,
  ): Promise<boolean> {
    if (readings.length === 0 || context.prepared?.readOnlyHint === true) return false;
    const settings = [paths.projectFile, paths.instructionsFile, paths.worktreesFile, paths.rolesDir];
    for (const path of settings) {
      if (await reaches(path, [], readings, {})) return !(await this.onlyReads(context));
    }
    return reaches(paths.filesDir, [], readings, { writesOnly: true });
  }

  private async onlyReads(context: AgentToolDecisionContext): Promise<boolean> {
    if (context.call.name !== 'Bash') return false;
    return (await this.bashReadOnly.evaluate(toPermissionPolicyContext(context)))?.kind === 'approve';
  }

  private readTexts(
    context: AgentToolDecisionContext,
    thread: OwningThread | undefined,
    paths: ProjectDirectoryPaths,
  ): readonly ShellReading[] {
    const isBash = context.call.name === 'Bash';
    if (!isBash && !isMcpToolName(context.call.name)) return [];
    const args = context.args as { readonly command?: unknown; readonly cwd?: unknown } | undefined;
    const base = this.baseDirOf(thread);
    const cwd = isBash && typeof args?.cwd === 'string' ? resolve(base, args.cwd) : base;
    const scope: ShellScope = {
      cwd,
      osHomeDir: this.bootstrap.osHomeDir,
      env: {
        KIMI_CODE_HOME: dirname(this.projectStore.projectsDir),
        KIMI_PROJECT_FILES: paths.filesDir,
        KIMI_PROJECT_MEMORY: paths.memoryDir,
        KIMI_PROJECT_OUTPUTS: paths.outputsDir,
        KIMI_PROJECT_ROLES: paths.rolesDir,
      },
    };
    if (!isBash) return stringLeaves(context.args).map((text) => readShellPaths(text, scope));
    const reading = readShellPaths(typeof args?.command === 'string' ? args.command : '', scope);
    return [{ ...reading, paths: [...reading.paths, { pattern: cwd, written: false, recursive: false }] }];
  }

  private resolveTargets(
    context: AgentToolDecisionContext,
    thread: OwningThread | undefined,
  ): readonly FileTarget[] {
    const isMutation = FILE_MUTATION_TOOLS.has(context.call.name);
    const targets: FileTarget[] = [];
    for (const access of context.prepared?.accesses ?? []) {
      if (access.kind !== 'file') continue;
      targets.push({
        path: normalize(access.path),
        write: isMutation || access.operation === 'write' || access.operation === 'readwrite',
        searchesBelow: access.recursive === true,
      });
    }
    const prepared = context.prepared as { readonly path?: unknown } | undefined;
    const args = context.args as { readonly path?: unknown } | undefined;
    const raw = [prepared?.path, targets.length === 0 ? args?.path : undefined].find(
      (path): path is string => typeof path === 'string' && path.trim().length > 0,
    );
    if (raw !== undefined && !isMcpToolName(context.call.name)) {
      const trimmed = raw.trim();
      targets.push({
        path: isAbsolute(trimmed) ? normalize(trimmed) : resolve(this.baseDirOf(thread), trimmed),
        write: isMutation,
        searchesBelow: false,
      });
    }
    return targets;
  }

  private baseDirOf(thread: OwningThread | undefined): string {
    return thread?.record?.workspace?.kind === 'worktree'
      ? thread.record.workspace.path
      : this.workspaceCtx.workDir;
  }

  private async findOwningThread(): Promise<OwningThread | undefined> {
    let agentId: string | undefined = this.scopeContext.agentId;
    let agents: Readonly<Record<string, AgentMeta>> | undefined;
    for (let depth = 0; agentId !== undefined && depth < MAX_AGENT_DEPTH; depth += 1) {
      if (agentId === MAIN_AGENT_ID) return undefined;
      const record = await this.threads.get(agentId);
      if (record !== undefined) {
        const limits = await this.threads.roleLimitsOf(record.id);
        return { record, readOnly: record.readOnly === true || isReadOnlyAccess(limits.access), limits };
      }
      let meta: AgentMeta | undefined =
        agentId === this.scopeContext.agentId ? this.scopeContext.meta : undefined;
      if (meta === undefined) {
        agents ??= await this.readAgents();
        meta = agents[agentId];
      }
      const limits: RoleLimits = meta?.labels?.[PROJECT_THREAD_ROLE_LABEL_KEY] === undefined ? {} : { access: NO_ACCESS };
      if (meta?.labels?.[PROJECT_THREAD_READ_ONLY_LABEL_KEY] === 'true') return { readOnly: true, limits };
      if (meta?.labels?.[PROJECT_THREAD_LABEL_KEY] === PROJECT_THREAD_LABEL_VALUE) return { readOnly: false, limits };
      agentId = subagentParentAgentId(meta);
    }
    return undefined;
  }

  private async readAgents(): Promise<Readonly<Record<string, AgentMeta>>> {
    const cached = this.sessionState.has(sessionMetadataDataKey)
      ? this.sessionState.get(sessionMetadataDataKey)
      : undefined;
    return (cached ?? (await this.sessionMetadata.read())).agents ?? {};
  }

  private deny(message: string): ToolAuthorizationDecision {
    return {
      kind: 'deny',
      result: denyToolExecution(this.toolApproval.formatDenyMessage(message)),
    };
  }
}

async function reaches(
  dir: string,
  targets: readonly FileTarget[],
  readings: readonly ShellReading[],
  opts: NonNullable<Parameters<typeof shellReaches>[2]>,
): Promise<boolean> {
  const root = await canonicalPath(dir);
  for (const target of targets) {
    const path = (await canonicalPath(target.path)).toLowerCase();
    const inside = isSameOrInsidePath(path, root.toLowerCase());
    if (inside && opts.except?.some((kept) => isSameOrInsidePath(path, kept.toLowerCase())) !== true) return true;
    if (target.searchesBelow && isSameOrInsidePath(root.toLowerCase(), path)) return true;
  }
  for (const reading of readings) {
    if (await shellReaches(reading, dir, opts)) return true;
  }
  return false;
}

function stringLeaves(value: unknown): readonly string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(stringLeaves);
  return [];
}
