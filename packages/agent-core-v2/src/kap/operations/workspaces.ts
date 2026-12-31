import { isAbsolute, join, normalize, resolve } from 'node:path';

import type { Scope } from '#/_base/di/scope';
import { isError2 } from '#/_base/errors/errors';
import { homeRelativePath } from '#/_base/utils/paths';
import { normalizeDir, sameDir, toAbsoluteDir, workspaceRootKey } from '#/_base/utils/workdir-slug';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  isVisibleToClient,
  visibilityClientKind,
  type ClientKind,
  type VisibilityClientKind,
} from '#/app/clientKind/clientKind';
import { locateCheckout } from '#/app/git/workTree';
import { IProjectService, type Project } from '#/app/project/project';
import { IProjectAliases } from '#/app/projectAliases/projectAliases';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ErrorCodes } from '#/errors';
import { canonicalPath } from '#/features/worktree/app/worktreeCheckout';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IProjectTrust } from '#/project/projectTrust/projectTrust';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';

import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';
import type {
  CreateWorkspaceRequest,
  DeleteWorkspaceResponse,
  ListWorkspacesResponse,
  ProjectConfigDirsQuery,
  ProjectConfigDirsResponse,
  SetPrimaryRequest,
  UpdateWorkspaceRequest,
  WorkspaceIdParam,
  WorkspaceTrustResponse,
} from '../protocol/rest-workspace';
import type { WorkspaceGitBranchesResponse } from '../protocol/rest-worktree';
import type { Workspace as WorkspaceWire } from '../protocol/workspace';
import { isDirty, listLocalBranches } from '../worktrees/gitRefs';
import type { KapOperationContext } from './context';

export interface WorkspaceCallOptions {
  /** The client that asked, as it is recorded on what the call creates. */
  readonly clientKind?: ClientKind;
}

export interface WorkspaceListOptions {
  /** Whose view to list: workspaces hidden from this kind of client are left out. */
  readonly visibleTo?: VisibilityClientKind;
}

function validationFailed(path: string, message: string): KapError {
  return new KapError(ErrorCode.VALIDATION_FAILED, `${path}: ${message}`, [{ path, message }]);
}

function workspaceNotFound(workspaceId: string): KapError {
  return new KapError(ErrorCode.WORKSPACE_NOT_FOUND, `workspace ${workspaceId} does not exist`);
}

function duplicateDir(index: number, dir: string): KapError {
  const directory = normalizeDir(resolve(dir));
  return new KapError(ErrorCode.WORKSPACE_DUPLICATE_DIR, `Duplicate source folder: ${directory}`, [
    { path: `additional_dirs.${index}`, directory },
  ]);
}

export async function toWireWorkspace(
  core: Scope,
  ws: Project,
  clientKind: VisibilityClientKind | undefined = visibilityClientKind(core.accessor.get(IBootstrapService).clientKind),
): Promise<WorkspaceWire> {
  const projectIds = await core.accessor.get(IProjectAliases).resolveAliasIds(ws.id);
  const sessionCount = await core.accessor.get(ISessionIndex).count({
    projectIds,
    includeArchived: true,
    visibility: clientKind,
  });
  return {
    id: ws.id,
    root: ws.root,
    name: ws.name,
    kind: ws.kind,
    additional_dirs: [...ws.additionalDirs],
    created_at: new Date(ws.createdAt).toISOString(),
    last_opened_at: new Date(ws.lastOpenedAt).toISOString(),
    session_count: sessionCount,
    client_kind: ws.clientKind,
    visibility: ws.visibility === undefined ? undefined : [...ws.visibility],
  };
}

function resolveAdditionalDirPath(core: Scope, root: string, input: string): string {
  const trimmed = input.trim();
  const osHomeDir = core.accessor.get(IBootstrapService).osHomeDir;
  const inHome = homeRelativePath(trimmed, osHomeDir);
  const expanded = inHome === undefined ? trimmed : join(osHomeDir, inHome);
  return normalizeDir(isAbsolute(expanded) ? normalize(expanded) : resolve(root, expanded));
}

async function assertDirectory(core: Scope, path: string, shown: string): Promise<void> {
  let isDirectory: boolean;
  try {
    isDirectory = (await core.accessor.get(IHostFileSystem).stat(path)).isDirectory;
  } catch {
    throw new KapError(ErrorCode.FS_PATH_NOT_FOUND, `${shown} does not exist`);
  }
  if (!isDirectory) throw new KapError(ErrorCode.FS_PATH_NOT_FOUND, `${shown} is not a directory`);
}

async function normalizeAdditionalDirs(core: Scope, root: string, input: readonly string[]): Promise<string[]> {
  const rootKey = workspaceRootKey(root);
  const dirs: string[] = [];
  for (const [index, raw] of input.entries()) {
    const dir = resolveAdditionalDirPath(core, root, raw);
    await assertDirectory(core, dir, `path ${raw}`);
    const key = workspaceRootKey(dir);
    if (key === rootKey || dirs.some((kept) => workspaceRootKey(kept) === key)) throw duplicateDir(index, dir);
    dirs.push(dir);
  }
  return dirs;
}

async function existingWorkspace(core: Scope, workspaceId: string): Promise<Project> {
  const ws = await core.accessor.get(IProjectService).get(workspaceId);
  if (ws === undefined) throw workspaceNotFound(workspaceId);
  return ws;
}

async function trustOf(core: Scope, workspaceId: string): Promise<IProjectTrust> {
  return core.accessor.get(IProjectTrustStore).forProject(await existingWorkspace(core, workspaceId));
}

/** The workspaces registered here that the asking client may see. */
export async function listWorkspaces(
  { core }: KapOperationContext,
  options: WorkspaceListOptions = {},
): Promise<ListWorkspacesResponse> {
  const visible = (await core.accessor.get(IProjectService).list()).filter((ws) =>
    isVisibleToClient(ws.visibility, options.visibleTo),
  );
  return { items: await Promise.all(visible.map((ws) => toWireWorkspace(core, ws, options.visibleTo))) };
}

export async function createWorkspace(
  { core }: KapOperationContext,
  body: CreateWorkspaceRequest,
  options: WorkspaceCallOptions = {},
): Promise<WorkspaceWire> {
  const root = body.root;
  if (!isAbsolute(root)) throw validationFailed('root', 'root must be an absolute path');
  await assertDirectory(core, root, `root ${root}`);
  const additionalDirs = await normalizeAdditionalDirs(core, root, body.additional_dirs ?? []);
  const ws = await core.accessor.get(IProjectService).create({
    root,
    name: body.name,
    additionalDirs,
    idempotencyKey: body.idempotency_key,
    clientKind: options.clientKind,
  });
  return toWireWorkspace(core, ws);
}

export async function updateWorkspace(
  { core }: KapOperationContext,
  { workspace_id }: WorkspaceIdParam,
  body: UpdateWorkspaceRequest,
): Promise<WorkspaceWire> {
  const existing = await existingWorkspace(core, workspace_id);
  const additionalDirs =
    body.additional_dirs === undefined
      ? undefined
      : await normalizeAdditionalDirs(core, existing.root, body.additional_dirs);
  const ws = await core.accessor.get(IProjectService).update(workspace_id, { name: body.name, additionalDirs });
  if (ws === undefined) throw workspaceNotFound(workspace_id);
  return toWireWorkspace(core, ws);
}

/** Unregisters the workspace; what is on disk stays. */
export async function deleteWorkspace(
  { core }: KapOperationContext,
  { workspace_id }: WorkspaceIdParam,
): Promise<DeleteWorkspaceResponse> {
  await existingWorkspace(core, workspace_id);
  await core.accessor.get(IProjectService).delete(workspace_id);
  return { deleted: true };
}

export async function getWorkspaceTrust(
  { core }: KapOperationContext,
  { workspace_id }: WorkspaceIdParam,
): Promise<WorkspaceTrustResponse> {
  return { trusted: await (await trustOf(core, workspace_id)).get() };
}

export async function trustWorkspace(
  { core }: KapOperationContext,
  { workspace_id }: WorkspaceIdParam,
): Promise<WorkspaceTrustResponse> {
  await (await trustOf(core, workspace_id)).trust();
  return { trusted: true };
}

/** Revokes the stored trust. The answer can still be trusted when a process or config override applies. */
export async function untrustWorkspace(
  { core }: KapOperationContext,
  { workspace_id }: WorkspaceIdParam,
): Promise<WorkspaceTrustResponse> {
  const trust = await trustOf(core, workspace_id);
  await trust.untrust();
  return { trusted: await trust.get() };
}

export async function setWorkspacePrimaryDir(
  { core }: KapOperationContext,
  { workspace_id }: WorkspaceIdParam,
  body: SetPrimaryRequest,
): Promise<WorkspaceWire> {
  const existing = await existingWorkspace(core, workspace_id);
  const resolved = resolveAdditionalDirPath(core, existing.root, body.path);
  const resolvedKey = workspaceRootKey(resolved);
  const inSet =
    resolvedKey === workspaceRootKey(existing.root) ||
    existing.additionalDirs.some((dir) => workspaceRootKey(dir) === resolvedKey);
  if (!inSet) throw validationFailed('path', 'path is not in the workspace dir set');
  await assertDirectory(core, resolved, `path ${body.path}`);
  let ws: Project | undefined;
  try {
    ws = await core.accessor.get(IProjectService).setPrimary(workspace_id, resolved);
  } catch (error) {
    if (!isError2(error) || error.code !== ErrorCodes.WORKSPACE_PRIMARY_IMMUTABLE) throw error;
    throw new KapError(ErrorCode.WORKSPACE_PRIMARY_IMMUTABLE, error.message);
  }
  if (ws === undefined) throw workspaceNotFound(workspace_id);
  return toWireWorkspace(core, ws);
}

export async function readProjectConfigDirs(
  { core }: KapOperationContext,
  query: ProjectConfigDirsQuery,
): Promise<ProjectConfigDirsResponse> {
  return { additional_dirs: [...(await core.accessor.get(IProjectService).readProjectConfigDirs(query.root))] };
}

function noRepo(reason: NonNullable<WorkspaceGitBranchesResponse['worktree_unavailable_reason']>): WorkspaceGitBranchesResponse {
  return { is_repo: false, dirty: false, remotes: [], branches: [], worktree_unavailable_reason: reason };
}

/** Local branches of the workspace root, newest commit first. Never touches the network. */
export async function listWorkspaceGitBranches(
  { core }: KapOperationContext,
  { workspace_id }: WorkspaceIdParam,
): Promise<WorkspaceGitBranchesResponse> {
  const workspace = await existingWorkspace(core, workspace_id);
  const hostFs = core.accessor.get(IHostFileSystem);
  const rootDir = toAbsoluteDir(workspace.root);
  const location = rootDir === undefined ? undefined : await locateCheckout(hostFs, rootDir);
  if (rootDir === undefined || location?.kind !== 'grouped') {
    const invalid =
      location !== undefined &&
      (location.kind === 'rejected' || (location.kind === 'own' && location.reason !== 'not-a-repo'));
    return noRepo(invalid ? 'invalid_git_metadata' : 'not_git_repo');
  }
  if (!sameDir(await canonicalPath(hostFs, location.checkoutRoot), await canonicalPath(hostFs, rootDir))) {
    return noRepo('repo_subdirectory');
  }
  const [listed, dirty] = await Promise.all([listLocalBranches(workspace.root), isDirty(workspace.root)]);
  return {
    is_repo: true,
    head_branch: listed.headBranch,
    dirty,
    remotes: [...listed.remotes],
    branches: listed.branches.map((branch) => ({
      name: branch.name,
      committed_at: branch.committedAt,
      remote_ref: branch.remote?.ref,
      remote: branch.remote?.remote,
      remote_source: branch.remote?.source,
    })),
    ...(listed.unavailableReason === undefined ? {} : { worktree_unavailable_reason: listed.unavailableReason }),
  };
}
