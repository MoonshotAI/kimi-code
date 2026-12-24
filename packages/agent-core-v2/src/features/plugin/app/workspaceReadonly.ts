import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';

import { classifyTextSample, decodeUtfText } from '#/_base/text/encoding';
import type { Scope } from '#/_base/di/scope';
import { FS_BINARY_SAMPLE_BYTES } from '#/_base/utils/fileMeta';
import {
  PersistedPermissionRuleSchema,
  readUserPermissionRules,
} from '#/agent/permissionRules/configSection';
import { deniedPathMatcher, pathRuleArgs, realPathContext } from '#/agent/permissionRules/deniedPaths';
import type { PermissionRule } from '#/agent/permissionRules/permissionRules';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IEnvironmentService } from '#/app/environment/environment';
import { IGitService } from '#/app/git/git';
import { collapseFileChange } from '#/app/git/gitParsers';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IProjectService } from '#/app/project/project';
import { IProjectLocalConfigService } from '#/app/projectLocalConfig/projectLocalConfig';
import { resumeSessionById } from '#/app/sessionManager/sessionLookup';
import { LOCAL_ENVIRONMENT_ID, type Environment } from '#/environment/environment';
import { Error2, ErrorCodes } from '#/errors';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { isSensitiveFile, isWithinDirectory, type PathClass } from '#/tool/path-access';
import { restrictivePathMatcher } from '#/tool/rule-match';

export const PLUGIN_WORKSPACE_LIST_DEFAULT_MAX_ENTRIES = 2000;
export const PLUGIN_WORKSPACE_LIST_MAX_ENTRIES = 10_000;
export const PLUGIN_WORKSPACE_READ_DEFAULT_MAX_BYTES = 256 * 1024;
export const PLUGIN_WORKSPACE_READ_MAX_BYTES = 1024 * 1024;

const DEFAULT_SKIPPED_DIR_NAMES = new Set(['.git', '.hg', '.svn', 'node_modules']);
const FORBIDDEN_PATH_SEGMENTS = new Set(['.git', '.hg', '.svn', '.ssh', '.gnupg']);
const DEFAULT_PATH_CLASS: PathClass = process.platform === 'win32' ? 'win32' : 'posix';

export class PluginWorkspaceSecurityError extends Error {
  readonly code = 'PERMISSION_DENIED' as const;

  constructor(message: string) {
    super(message);
    this.name = 'PluginWorkspaceSecurityError';
  }
}

export interface PluginWorkspaceGitEntry {
  readonly path: string;
  readonly status: string;
  readonly staged: boolean;
  readonly indexStatus?: string;
  readonly worktreeStatus?: string;
  readonly renamedFrom?: string;
}

export interface PluginWorkspaceGitStatusResult {
  readonly cwd: string;
  readonly branch: string;
  readonly headSha: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly detached: boolean;
  readonly clean: boolean;
  readonly upstream?: string;
  readonly entries: readonly PluginWorkspaceGitEntry[];
}

export interface PluginWorkspaceListFilesResult {
  readonly files: readonly string[];
  readonly truncated: boolean;
}

export interface PluginWorkspaceReadTextResult {
  readonly path: string;
  readonly content: string;
  readonly sizeBytes: number;
}

export interface ResolveAuthorizedPluginWorkspaceRootInput {
  readonly primaryRoot: string;
  readonly allowedRoots: readonly string[];
  readonly requestedCwd?: string;
  readonly pathClass?: PathClass;
}

export interface PluginWorkspaceGuardContext {
  readonly rootDir: string;
  readonly rules?: readonly PermissionRule[];
  readonly homeDir?: string;
  readonly pathClass?: PathClass;
  readonly environment?: Environment;
}

export interface ListPluginWorkspaceFilesInput extends PluginWorkspaceGuardContext {
  readonly subPath?: string;
  readonly glob?: string;
  readonly maxEntries?: number;
  readonly includeHidden?: boolean;
}

export interface ReadPluginWorkspaceTextInput extends PluginWorkspaceGuardContext {
  readonly relativePath: string;
  readonly maxBytes?: number;
}

export interface GetPluginWorkspaceGitStatusInput extends PluginWorkspaceGuardContext {
  readonly git: IGitService;
}

function toPosixRelative(fromRoot: string, target: string): string {
  const rel = path.relative(fromRoot, target);
  if (rel === '' || rel === '.') return '';
  return rel.split(path.sep).join('/');
}

function hasForbiddenSegment(relOrAbsPath: string): boolean {
  const normalized = relOrAbsPath.replaceAll('\\', '/');
  for (const seg of normalized.split('/')) {
    if (!seg) continue;
    if (FORBIDDEN_PATH_SEGMENTS.has(seg.toLowerCase())) return true;
  }
  return false;
}

function isAbsoluteOrDrivePath(rawPath: string): boolean {
  return (
    rawPath.startsWith('/') ||
    rawPath.startsWith('\\') ||
    path.isAbsolute(rawPath) ||
    /^[A-Za-z]:/.test(rawPath)
  );
}

async function realpathExistingPrefixLocal(targetPath: string): Promise<string> {
  const tail: string[] = [];
  let current = path.resolve(targetPath);
  for (let depth = 0; depth < 256; depth += 1) {
    try {
      const resolved = await realpath(current);
      return tail.length === 0 ? resolved : path.join(resolved, ...tail.toReversed());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw error;
      }
      const parent = path.dirname(current);
      if (parent === current) return current;
      tail.push(path.basename(current));
      current = parent;
    }
  }
  return path.resolve(targetPath);
}

export async function resolveAuthorizedPluginWorkspaceRoot(
  input: ResolveAuthorizedPluginWorkspaceRootInput,
): Promise<string> {
  const pathClass = input.pathClass ?? DEFAULT_PATH_CLASS;
  const candidateRoots = [input.primaryRoot, ...input.allowedRoots].filter(
    (item) => typeof item === 'string' && item.trim().length > 0,
  );
  const allowedRealRoots: string[] = [];
  for (const candidate of candidateRoots) {
    const resolved = await realpath(candidate).catch(() => undefined);
    if (resolved !== undefined && !allowedRealRoots.includes(resolved)) {
      allowedRealRoots.push(resolved);
    }
  }
  if (allowedRealRoots.length === 0) {
    throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Workspace directory not found: ${input.primaryRoot}`);
  }

  const primaryReal =
    (await realpath(input.primaryRoot).catch(() => undefined)) ?? allowedRealRoots[0]!;
  if (!allowedRealRoots.some((allowed) => isWithinDirectory(primaryReal, allowed, pathClass))) {
    throw new PluginWorkspaceSecurityError(
      'Requested workspace root is outside authorized workspaces',
    );
  }

  if (input.requestedCwd === undefined || input.requestedCwd.trim() === '') {
    return primaryReal;
  }

  const rawCwd = input.requestedCwd.trim();
  if (rawCwd.includes('\0')) {
    throw new PluginWorkspaceSecurityError('Invalid workspace path');
  }
  const resolvedCandidate = path.isAbsolute(rawCwd)
    ? path.resolve(rawCwd)
    : path.resolve(primaryReal, rawCwd);
  const prefixReal = await realpathExistingPrefixLocal(resolvedCandidate);
  if (!allowedRealRoots.some((allowed) => isWithinDirectory(prefixReal, allowed, pathClass))) {
    throw new PluginWorkspaceSecurityError(
      `Path "${input.requestedCwd}" escapes the authorized workspace boundary`,
    );
  }

  let targetReal: string;
  try {
    targetReal = await realpath(resolvedCandidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error2(
        ErrorCodes.FS_DIRECTORY_NOT_FOUND,
        `Directory not found: ${input.requestedCwd}`,
      );
    }
    throw error;
  }
  if (!allowedRealRoots.some((allowed) => isWithinDirectory(targetReal, allowed, pathClass))) {
    throw new PluginWorkspaceSecurityError(
      `Path "${input.requestedCwd}" escapes the authorized workspace boundary`,
    );
  }
  const st = await stat(targetReal).catch(() => undefined);
  if (st === undefined || !st.isDirectory()) {
    throw new Error2(
      ErrorCodes.FS_DIRECTORY_NOT_FOUND,
      `Directory not found: ${input.requestedCwd}`,
    );
  }
  return targetReal;
}

async function createWorkspacePathBlocker(ctx: PluginWorkspaceGuardContext, rootReal: string) {
  const pathClass = ctx.pathClass ?? DEFAULT_PATH_CLASS;
  const denyArgs = pathRuleArgs(ctx.rules, ['Read', 'Glob', 'Grep'], ['deny']);
  const realCtx =
    ctx.environment !== undefined && denyArgs.length > 0
      ? await realPathContext(
          ctx.environment,
          rootReal,
          { workspaceDir: rootReal, homeDir: ctx.homeDir, pathClass },
          denyArgs,
        )
      : undefined;
  const denyMatcher =
    denyArgs.length > 0
      ? deniedPathMatcher(
          denyArgs,
          rootReal,
          { workspaceDir: rootReal, homeDir: ctx.homeDir, pathClass },
          realCtx,
        )
      : undefined;

  const plainMatcher =
    denyArgs.length > 0
      ? restrictivePathMatcher(denyArgs, { cwd: rootReal, pathClass, homeDir: ctx.homeDir })
      : undefined;

  const isDeniedByRules = (absPath: string): boolean => {
    if (denyArgs.length === 0) return false;
    if (denyMatcher?.(absPath) === true) return true;
    return plainMatcher?.(absPath) === true;
  };

  return (relFromRoot: string, realTarget: string): boolean => {
    if (hasForbiddenSegment(relFromRoot)) return true;
    const relFromReal = toPosixRelative(rootReal, realTarget);
    if (hasForbiddenSegment(relFromReal)) return true;
    if (relFromRoot !== '' && isSensitiveFile(relFromRoot)) return true;
    if (isSensitiveFile(realTarget)) return true;

    if (denyArgs.length > 0) {
      const lexicalAbs = relFromRoot === '' ? rootReal : path.join(rootReal, relFromRoot);
      if (isDeniedByRules(lexicalAbs) || isDeniedByRules(realTarget)) return true;
      const parts = relFromRoot.split('/').filter(Boolean);
      let prefix = rootReal;
      for (let i = 0; i < parts.length - 1; i += 1) {
        prefix = path.join(prefix, parts[i]!);
        if (isDeniedByRules(prefix)) return true;
      }
    }
    return false;
  };
}

export async function listPluginWorkspaceFiles(
  input: ListPluginWorkspaceFilesInput,
): Promise<PluginWorkspaceListFilesResult> {
  const pathClass = input.pathClass ?? DEFAULT_PATH_CLASS;
  let rootReal: string;
  try {
    rootReal = await realpath(input.rootDir);
  } catch {
    throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Workspace root not found: ${input.rootDir}`);
  }

  const maxEntries = Math.min(
    PLUGIN_WORKSPACE_LIST_MAX_ENTRIES,
    Math.max(1, Math.trunc(input.maxEntries ?? PLUGIN_WORKSPACE_LIST_DEFAULT_MAX_ENTRIES)),
  );
  const includeHidden = input.includeHidden === true;
  const globPattern =
    typeof input.glob === 'string' && input.glob.trim().length > 0 ? input.glob.trim() : undefined;
  const isBlocked = await createWorkspacePathBlocker(input, rootReal);

  let startLexical = rootReal;
  let startReal = rootReal;
  let subPrefix = '';

  if (input.subPath !== undefined && input.subPath.trim() !== '' && input.subPath.trim() !== '.') {
    const rawSub = input.subPath.trim();
    if (rawSub.includes('\0') || isAbsoluteOrDrivePath(rawSub)) {
      throw new PluginWorkspaceSecurityError(
        `Subpath "${input.subPath}" must be a relative path inside the workspace`,
      );
    }
    const candidate = path.resolve(rootReal, rawSub);
    if (!isWithinDirectory(candidate, rootReal, pathClass)) {
      throw new PluginWorkspaceSecurityError(
        `Subpath "${input.subPath}" escapes the workspace boundary`,
      );
    }
    const candidateRel = toPosixRelative(rootReal, candidate);
    if (isBlocked(candidateRel, candidate)) {
      throw new PluginWorkspaceSecurityError(
        `Access to "${input.subPath}" is blocked by workspace security rules`,
      );
    }
    const prefixReal = await realpathExistingPrefixLocal(candidate);
    if (!isWithinDirectory(prefixReal, rootReal, pathClass)) {
      throw new PluginWorkspaceSecurityError(
        `Subpath "${input.subPath}" escapes the workspace boundary via symbolic link`,
      );
    }
    let resolvedSubReal: string;
    try {
      resolvedSubReal = await realpath(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Path not found: ${input.subPath}`);
      }
      throw error;
    }
    if (!isWithinDirectory(resolvedSubReal, rootReal, pathClass)) {
      throw new PluginWorkspaceSecurityError(
        `Subpath "${input.subPath}" escapes the workspace boundary via symbolic link`,
      );
    }
    if (isBlocked(candidateRel, resolvedSubReal)) {
      throw new PluginWorkspaceSecurityError(
        `Access to "${input.subPath}" is blocked by workspace security rules`,
      );
    }
    const subStat = await stat(resolvedSubReal).catch(() => undefined);
    if (subStat === undefined || !subStat.isDirectory()) {
      throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Directory not found: ${input.subPath}`);
    }
    startLexical = candidate;
    startReal = resolvedSubReal;
    subPrefix = candidateRel;
  }

  const files: string[] = [];
  let truncated = false;

  const matchesGlob =
    globPattern === undefined
      ? undefined
      : (relFromRoot: string): boolean => {
          if (picomatch.isMatch(relFromRoot, globPattern, { dot: includeHidden })) return true;
          if (subPrefix !== '' && relFromRoot.startsWith(`${subPrefix}/`)) {
            const relFromSub = relFromRoot.slice(subPrefix.length + 1);
            if (picomatch.isMatch(relFromSub, globPattern, { dot: includeHidden })) return true;
          }
          return false;
        };

  async function walk(
    dirLexical: string,
    dirReal: string,
    relPrefix: string,
    ancestors: ReadonlySet<string>,
  ): Promise<void> {
    if (truncated) return;
    let dirEntries;
    try {
      dirEntries = await readdir(dirLexical, { withFileTypes: true });
    } catch {
      return;
    }
    dirEntries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of dirEntries) {
      if (truncated) return;
      const name = entry.name;
      if (DEFAULT_SKIPPED_DIR_NAMES.has(name) || DEFAULT_SKIPPED_DIR_NAMES.has(name.toLowerCase())) {
        continue;
      }
      if (!includeHidden && name.startsWith('.')) {
        continue;
      }

      const childLexical = path.join(dirLexical, name);
      const childRel = relPrefix === '' ? name : `${relPrefix}/${name}`;

      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      let entryReal = path.join(dirReal, name);

      if (entry.isSymbolicLink()) {
        const resolved = await realpath(childLexical).catch(() => undefined);
        if (resolved === undefined || !isWithinDirectory(resolved, rootReal, pathClass)) {
          continue;
        }
        const targetStat = await stat(resolved).catch(() => undefined);
        if (targetStat === undefined) continue;
        entryReal = resolved;
        isDir = targetStat.isDirectory();
        isFile = targetStat.isFile();
      }

      if (isBlocked(childRel, entryReal)) {
        continue;
      }

      if (isDir) {
        if (ancestors.has(entryReal)) continue;
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(entryReal);
        await walk(childLexical, entryReal, childRel, nextAncestors);
      } else if (isFile) {
        if (matchesGlob !== undefined && !matchesGlob(childRel)) {
          continue;
        }
        if (files.length >= maxEntries) {
          truncated = true;
          return;
        }
        files.push(childRel);
      }
    }
  }

  await walk(startLexical, startReal, subPrefix, new Set([rootReal, startReal]));
  return { files, truncated };
}

export async function readPluginWorkspaceText(
  input: ReadPluginWorkspaceTextInput,
): Promise<PluginWorkspaceReadTextResult> {
  const pathClass = input.pathClass ?? DEFAULT_PATH_CLASS;
  let rootReal: string;
  try {
    rootReal = await realpath(input.rootDir);
  } catch {
    throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Workspace root not found: ${input.rootDir}`);
  }

  const rawPath = typeof input.relativePath === 'string' ? input.relativePath.trim() : '';
  if (rawPath === '' || rawPath === '.') {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, 'File path must not be empty');
  }
  if (rawPath.includes('\0') || isAbsoluteOrDrivePath(rawPath)) {
    throw new PluginWorkspaceSecurityError(
      `Path "${input.relativePath}" must be a relative path inside the workspace`,
    );
  }

  const lexicalTarget = path.resolve(rootReal, rawPath);
  if (lexicalTarget === rootReal || !isWithinDirectory(lexicalTarget, rootReal, pathClass)) {
    throw new PluginWorkspaceSecurityError(
      `Path "${input.relativePath}" escapes the workspace boundary`,
    );
  }

  const lexicalRel = toPosixRelative(rootReal, lexicalTarget);
  const isBlocked = await createWorkspacePathBlocker(input, rootReal);
  if (isBlocked(lexicalRel, lexicalTarget)) {
    throw new PluginWorkspaceSecurityError(
      `Access to "${input.relativePath}" is blocked to protect sensitive or denied files`,
    );
  }

  const prefixReal = await realpathExistingPrefixLocal(lexicalTarget);
  if (!isWithinDirectory(prefixReal, rootReal, pathClass)) {
    throw new PluginWorkspaceSecurityError(
      `Path "${input.relativePath}" escapes the workspace boundary via symbolic link`,
    );
  }

  const lexicalStat = await lstat(lexicalTarget).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  });
  if (lexicalStat === undefined) {
    throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `File not found: ${input.relativePath}`);
  }

  let realTarget: string;
  try {
    realTarget = await realpath(lexicalTarget);
  } catch (error) {
    if (lexicalStat.isSymbolicLink()) {
      const linkDest = await readlink(lexicalTarget).catch(() => undefined);
      if (linkDest !== undefined) {
        const resolvedLink = path.resolve(path.dirname(lexicalTarget), linkDest);
        if (
          !isWithinDirectory(resolvedLink, rootReal, pathClass) ||
          isSensitiveFile(resolvedLink)
        ) {
          throw new PluginWorkspaceSecurityError(
            `Symbolic link "${input.relativePath}" points outside the workspace or to a protected file`,
          );
        }
      }
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `File not found: ${input.relativePath}`);
    }
    throw error;
  }

  if (realTarget === rootReal || !isWithinDirectory(realTarget, rootReal, pathClass)) {
    throw new PluginWorkspaceSecurityError(
      `Path "${input.relativePath}" escapes the workspace boundary via symbolic link`,
    );
  }
  if (isBlocked(lexicalRel, realTarget)) {
    throw new PluginWorkspaceSecurityError(
      `Access to "${input.relativePath}" is blocked to protect sensitive or denied files`,
    );
  }

  const targetStat = await stat(realTarget);
  if (targetStat.isDirectory()) {
    throw new Error2(ErrorCodes.FS_IS_DIRECTORY, `Path is a directory: ${input.relativePath}`);
  }
  if (!targetStat.isFile()) {
    throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `File not found: ${input.relativePath}`);
  }

  const maxBytes = Math.min(
    PLUGIN_WORKSPACE_READ_MAX_BYTES,
    Math.max(1, Math.trunc(input.maxBytes ?? PLUGIN_WORKSPACE_READ_DEFAULT_MAX_BYTES)),
  );
  if (targetStat.size > maxBytes) {
    throw new Error2(
      ErrorCodes.FS_TOO_LARGE,
      `File "${input.relativePath}" exceeds readText limit (${targetStat.size} bytes > ${maxBytes} bytes)`,
    );
  }

  const buf = await readFile(realTarget);
  if (buf.byteLength > maxBytes) {
    throw new Error2(
      ErrorCodes.FS_TOO_LARGE,
      `File "${input.relativePath}" exceeds readText limit (${buf.byteLength} bytes > ${maxBytes} bytes)`,
    );
  }

  const sample = buf.subarray(0, Math.min(FS_BINARY_SAMPLE_BYTES, buf.byteLength));
  const classification = classifyTextSample(sample);
  if (classification.isBinary) {
    throw new Error2(ErrorCodes.FS_IS_BINARY, `File "${input.relativePath}" is binary`);
  }

  const content =
    classification.encoding !== 'utf-8'
      ? decodeUtfText(buf, classification.encoding)
      : buf.toString('utf8');

  return {
    path: lexicalRel,
    content,
    sizeBytes: buf.byteLength,
  };
}

export async function getPluginWorkspaceGitStatus(
  input: GetPluginWorkspaceGitStatusInput,
): Promise<PluginWorkspaceGitStatusResult> {
  const pathClass = input.pathClass ?? DEFAULT_PATH_CLASS;
  const rootReal = await realpath(input.rootDir).catch(() => input.rootDir);
  const raw = await input.git.status(rootReal, {
    includeFileDetails: true,
    includePullRequest: false,
    includeStats: false,
  });

  const isBlocked = await createWorkspacePathBlocker(input, rootReal);
  const isAllowedGitEntry = async (entryRelPath: string): Promise<boolean> => {
    const candidate = path.resolve(rootReal, entryRelPath);
    if (!isWithinDirectory(candidate, rootReal, pathClass)) return false;
    if (isBlocked(entryRelPath, candidate)) return false;
    const st = await lstat(candidate).catch(() => undefined);
    if (st?.isSymbolicLink()) {
      const resolved = await realpath(candidate).catch(() => undefined);
      if (resolved === undefined || !isWithinDirectory(resolved, rootReal, pathClass)) {
        return false;
      }
      if (isBlocked(entryRelPath, resolved)) return false;
    }
    return true;
  };

  const entries: PluginWorkspaceGitEntry[] = [];
  if (raw.files !== undefined) {
    for (const file of raw.files) {
      if (!(await isAllowedGitEntry(file.path))) {
        continue;
      }
      const status =
        raw.entries[file.path] ?? collapseFileChange(file.index_status, file.worktree_status);
      const staged = file.index_status !== 'unchanged' && file.index_status !== 'untracked';
      entries.push({
        path: file.path,
        status,
        staged,
        indexStatus: file.index_status,
        worktreeStatus: file.worktree_status,
        ...(file.renamed_from !== undefined ? { renamedFrom: file.renamed_from } : {}),
      });
    }
  } else {
    for (const [entryPath, status] of Object.entries(raw.entries)) {
      if (!(await isAllowedGitEntry(entryPath))) {
        continue;
      }
      entries.push({
        path: entryPath,
        status,
        staged: false,
      });
    }
  }

  return {
    cwd: rootReal,
    branch: raw.branch,
    headSha: raw.head ?? null,
    ahead: raw.ahead,
    behind: raw.behind,
    detached: raw.detached === true,
    clean: entries.length === 0,
    ...(raw.upstream !== undefined ? { upstream: raw.upstream } : {}),
    entries,
  };
}

export interface PluginWorkspaceScopeTargetInput {
  readonly workspaceId?: string;
  readonly sessionId?: string;
  readonly cwd?: string;
}

async function collectScopeDenyRules(core: Scope, rootDir: string): Promise<readonly PermissionRule[]> {
  const rules: PermissionRule[] = [];
  try {
    const managedPolicy = core.accessor.get(IManagedPolicyService);
    await managedPolicy.ready;
    for (const rule of managedPolicy.managedRules) {
      if (rule.decision === 'deny') rules.push(rule);
    }
  } catch {}

  try {
    const config = core.accessor.get(IConfigService);
    await config.ready;
    for (const rule of readUserPermissionRules(config)) {
      if (rule.decision === 'deny') rules.push(rule);
    }
  } catch {}

  try {
    const localConfig = core.accessor.get(IProjectLocalConfigService);
    const loaded = await localConfig.readPermissionRules(rootDir);
    for (const entry of loaded.rules) {
      const candidate =
        typeof entry === 'object' && entry !== null && !Array.isArray(entry)
          ? { scope: 'project', ...entry }
          : entry;
      const parsed = PersistedPermissionRuleSchema.safeParse(candidate);
      if (parsed.success && parsed.data.decision === 'deny') {
        rules.push(parsed.data);
      }
    }
  } catch {}

  return rules;
}

async function withResolvedScopeWorkspaceGuard<T>(
  core: Scope,
  target: PluginWorkspaceScopeTargetInput,
  work: (ctx: PluginWorkspaceGuardContext) => Promise<T>,
): Promise<T> {
  const bootstrap = core.accessor.get(IBootstrapService);
  const projects = core.accessor.get(IProjectService);

  const allowedRoots: string[] = [];
  let workspacePrimary: string | undefined;

  if (target.workspaceId !== undefined && target.workspaceId.trim().length > 0) {
    const ws = await projects.get(target.workspaceId.trim());
    if (ws !== undefined) {
      workspacePrimary = ws.root;
      allowedRoots.push(ws.root, ...ws.additionalDirs);
    }
  } else {
    const allProjects = await projects.list().catch(() => []);
    for (const proj of allProjects) {
      if (workspacePrimary === undefined) workspacePrimary = proj.root;
      allowedRoots.push(proj.root, ...proj.additionalDirs);
    }
    if (bootstrap.cwd) {
      allowedRoots.push(bootstrap.cwd);
    }
  }

  let sessionCwd: string | undefined;
  if (target.sessionId !== undefined && target.sessionId.trim().length > 0) {
    const session = await resumeSessionById(core.accessor, target.sessionId.trim()).catch(
      () => undefined,
    );
    if (session !== undefined) {
      try {
        const meta = session.accessor.get(ISessionMetadata);
        await meta.ready;
        if (meta.effectiveCwd) {
          sessionCwd = meta.effectiveCwd;
          allowedRoots.push(meta.effectiveCwd);
        }
      } catch {}
    }
  }

  if (allowedRoots.length === 0 && bootstrap.cwd) {
    allowedRoots.push(bootstrap.cwd);
  }

  const primaryRoot = sessionCwd ?? workspacePrimary ?? bootstrap.cwd;
  const environments = core.accessor.get(IEnvironmentService);
  const lease = environments.acquire({ environmentId: LOCAL_ENVIRONMENT_ID }, ['fs']);
  try {
    const pathClass = lease.environment.host?.pathClass ?? DEFAULT_PATH_CLASS;
    const homeDir = lease.environment.host?.homeDir;
    const rootDir = await resolveAuthorizedPluginWorkspaceRoot({
      primaryRoot,
      allowedRoots,
      ...(target.cwd !== undefined ? { requestedCwd: target.cwd } : {}),
      pathClass,
    });
    const rules = await collectScopeDenyRules(core, rootDir);
    return await work({
      rootDir,
      rules,
      ...(homeDir !== undefined ? { homeDir } : {}),
      pathClass,
      environment: lease.environment,
    });
  } finally {
    lease.dispose();
  }
}

export function executePluginWorkspaceListFiles(
  core: Scope,
  input: PluginWorkspaceScopeTargetInput & {
    readonly subPath?: string;
    readonly glob?: string;
    readonly maxEntries?: number;
    readonly includeHidden?: boolean;
  },
): Promise<PluginWorkspaceListFilesResult> {
  return withResolvedScopeWorkspaceGuard(core, input, (ctx) =>
    listPluginWorkspaceFiles({
      ...ctx,
      ...(input.subPath !== undefined ? { subPath: input.subPath } : {}),
      ...(input.glob !== undefined ? { glob: input.glob } : {}),
      ...(input.maxEntries !== undefined ? { maxEntries: input.maxEntries } : {}),
      ...(input.includeHidden !== undefined ? { includeHidden: input.includeHidden } : {}),
    }),
  );
}

export function executePluginWorkspaceReadText(
  core: Scope,
  input: PluginWorkspaceScopeTargetInput & {
    readonly path: string;
    readonly maxBytes?: number;
  },
): Promise<PluginWorkspaceReadTextResult> {
  return withResolvedScopeWorkspaceGuard(core, input, (ctx) =>
    readPluginWorkspaceText({
      ...ctx,
      relativePath: input.path,
      ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
    }),
  );
}

export function executePluginWorkspaceGitStatus(
  core: Scope,
  input: PluginWorkspaceScopeTargetInput,
): Promise<PluginWorkspaceGitStatusResult> {
  const git = core.accessor.get(IGitService);
  return withResolvedScopeWorkspaceGuard(core, input, (ctx) =>
    getPluginWorkspaceGitStatus({
      ...ctx,
      git,
    }),
  );
}
