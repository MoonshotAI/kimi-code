import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';
import type { Scope } from '#/_base/di/scope';
import { classifyTextSample, decodeUtfText } from '#/_base/text/encoding';
import { FS_BINARY_SAMPLE_BYTES } from '#/_base/utils/fileMeta';
import { PersistedPermissionRuleSchema, readUserPermissionRules } from '#/features/permission/agent/permissionRules/configSection';
import { deniedPathMatcher, pathRuleArgs, realPathContext } from '#/features/permission/agent/permissionRules/deniedPaths';
import type { PermissionRule } from '#/features/permission/agent/permissionRules/permissionRules';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IEnvironmentService } from '#/app/environment/environment';
import { IGitService } from '#/app/git/git';
import { collapseFileChange } from '#/app/git/gitParsers';
import { IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import { IProjectService } from '#/app/project/project';
import { IProjectLocalConfigService } from '#/app/projectLocalConfig/projectLocalConfig';
import { resumeSessionById } from '#/app/sessionManager/sessionLookup';
import { type Environment, LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { Error2, ErrorCodes } from '#/errors';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { isSensitiveFile, isWithinDirectory, type PathClass } from '#/tool/path-access';
import { restrictivePathMatcher } from '#/tool/rule-match';

const SKIPPED_DIRS = new Set(['.git', '.hg', '.svn', 'node_modules']);
const FORBIDDEN_SEGMENTS = new Set(['.git', '.hg', '.svn', '.ssh', '.gnupg']);
const DEFAULT_PC: PathClass = process.platform === 'win32' ? 'win32' : 'posix';

export class PluginWorkspaceSecurityError extends Error {
  readonly code = 'PERMISSION_DENIED' as const;
  constructor(message: string) { super(message); this.name = 'PluginWorkspaceSecurityError'; }
}

type GuardCtx = { readonly rootDir: string; readonly rules?: readonly PermissionRule[]; readonly homeDir?: string; readonly pathClass?: PathClass; readonly environment?: Environment };
type TargetInput = { readonly workspaceId?: string; readonly sessionId?: string; readonly cwd?: string };

const toPosixRel = (root: string, target: string): string => { const r = path.relative(root, target); return r === '' || r === '.' ? '' : r.split(path.sep).join('/'); };
const hasForbiddenSeg = (p: string): boolean => p.replaceAll('\\', '/').split('/').some((s) => s !== '' && FORBIDDEN_SEGMENTS.has(s.toLowerCase()));
const isAbsOrDrive = (p: string): boolean => p.startsWith('/') || p.startsWith('\\') || path.isAbsolute(p) || /^[A-Za-z]:/.test(p);

async function realpathPrefix(targetPath: string): Promise<string> {
  const tail: string[] = [];
  for (let cur = path.resolve(targetPath), d = 0; d < 256; d += 1) {
    try { const r = await realpath(cur); return tail.length === 0 ? r : path.join(r, ...tail.toReversed()); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && (e as NodeJS.ErrnoException).code !== 'ENOTDIR') throw e;
      const parent = path.dirname(cur);
      if (parent === cur) return cur;
      tail.push(path.basename(cur)); cur = parent;
    }
  }
  return path.resolve(targetPath);
}

export async function resolveAuthorizedPluginWorkspaceRoot(input: { readonly primaryRoot: string; readonly allowedRoots: readonly string[]; readonly requestedCwd?: string; readonly pathClass?: PathClass }): Promise<string> {
  const pc = input.pathClass ?? DEFAULT_PC, allowed: string[] = [];
  for (const c of [input.primaryRoot, ...input.allowedRoots]) {
    const r = c?.trim() ? await realpath(c).catch(() => undefined) : undefined;
    if (r && !allowed.includes(r)) allowed.push(r);
  }
  if (allowed.length === 0) throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Workspace directory not found: ${input.primaryRoot}`);
  const primary = (await realpath(input.primaryRoot).catch(() => undefined)) ?? allowed[0]!;
  const within = (p: string) => allowed.some((a) => isWithinDirectory(p, a, pc));
  if (!within(primary)) throw new PluginWorkspaceSecurityError('Requested workspace root is outside authorized workspaces');
  const raw = input.requestedCwd?.trim() ?? '';
  if (!raw) return primary;
  if (raw.includes('\0')) throw new PluginWorkspaceSecurityError('Invalid workspace path');
  const cand = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(primary, raw);
  if (!within(await realpathPrefix(cand))) throw new PluginWorkspaceSecurityError(`Path "${input.requestedCwd}" escapes the authorized workspace boundary`);
  const target = await realpath(cand).catch((e: unknown) => { if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') throw new Error2(ErrorCodes.FS_DIRECTORY_NOT_FOUND, `Directory not found: ${input.requestedCwd}`); throw e; });
  if (!within(target)) throw new PluginWorkspaceSecurityError(`Path "${input.requestedCwd}" escapes the authorized workspace boundary`);
  if (!(await stat(target).catch(() => undefined))?.isDirectory()) throw new Error2(ErrorCodes.FS_DIRECTORY_NOT_FOUND, `Directory not found: ${input.requestedCwd}`);
  return target;
}

async function createBlocker(ctx: GuardCtx, rootReal: string) {
  const pc = ctx.pathClass ?? DEFAULT_PC, denyArgs = pathRuleArgs(ctx.rules, ['Read', 'Glob', 'Grep'], ['deny']);
  const opts = { workspaceDir: rootReal, homeDir: ctx.homeDir, pathClass: pc };
  const realCtx = ctx.environment && denyArgs.length > 0 ? await realPathContext(ctx.environment, rootReal, opts, denyArgs) : undefined;
  const denyMatch = denyArgs.length > 0 ? deniedPathMatcher(denyArgs, rootReal, opts, realCtx) : undefined;
  const plainMatch = denyArgs.length > 0 ? restrictivePathMatcher(denyArgs, { cwd: rootReal, pathClass: pc, homeDir: ctx.homeDir }) : undefined;
  const denied = (p: string) => denyArgs.length > 0 && (denyMatch?.(p) === true || plainMatch?.(p) === true);
  return (rel: string, realTarget: string): boolean => {
    if (hasForbiddenSeg(rel) || hasForbiddenSeg(toPosixRel(rootReal, realTarget)) || (rel !== '' && isSensitiveFile(rel)) || isSensitiveFile(realTarget)) return true;
    if (denyArgs.length === 0) return false;
    const lex = rel === '' ? rootReal : path.join(rootReal, rel);
    if (denied(lex) || denied(realTarget)) return true;
    let pref = rootReal;
    const parts = rel.split('/').filter(Boolean);
    for (let i = 0; i < parts.length - 1; i += 1) { pref = path.join(pref, parts[i]!); if (denied(pref)) return true; }
    return false;
  };
}

export async function listPluginWorkspaceFiles(input: GuardCtx & { readonly subPath?: string; readonly glob?: string; readonly maxEntries?: number; readonly includeHidden?: boolean }) {
  const pc = input.pathClass ?? DEFAULT_PC, includeHidden = input.includeHidden === true, glob = input.glob?.trim() || undefined;
  const rootReal = await realpath(input.rootDir).catch(() => { throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Workspace root not found: ${input.rootDir}`); });
  const maxEntries = Math.min(10_000, Math.max(1, Math.trunc(input.maxEntries ?? 2000))), isBlocked = await createBlocker(input, rootReal);
  let startLex = rootReal, startReal = rootReal, subPrefix = '';
  const rawSub = input.subPath?.trim() ?? '';
  if (rawSub && rawSub !== '.') {
    if (rawSub.includes('\0') || isAbsOrDrive(rawSub)) throw new PluginWorkspaceSecurityError(`Subpath "${input.subPath}" must be a relative path`);
    const cand = path.resolve(rootReal, rawSub);
    if (!isWithinDirectory(cand, rootReal, pc)) throw new PluginWorkspaceSecurityError(`Subpath "${input.subPath}" escapes workspace`);
    const rel = toPosixRel(rootReal, cand);
    if (isBlocked(rel, cand) || !isWithinDirectory(await realpathPrefix(cand), rootReal, pc)) throw new PluginWorkspaceSecurityError(`Access to "${input.subPath}" is blocked`);
    const subReal = await realpath(cand).catch((e: unknown) => { if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Path not found: ${input.subPath}`); throw e; });
    if (!isWithinDirectory(subReal, rootReal, pc) || isBlocked(rel, subReal)) throw new PluginWorkspaceSecurityError(`Access to "${input.subPath}" is blocked`);
    if (!(await stat(subReal).catch(() => undefined))?.isDirectory()) throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Directory not found: ${input.subPath}`);
    startLex = cand; startReal = subReal; subPrefix = rel;
  }
  const files: string[] = [];
  let truncated = false;
  const walk = async (dirLex: string, dirReal: string, relPrefix: string, seen: ReadonlySet<string>): Promise<void> => {
    const entries = await readdir(dirLex, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (truncated || SKIPPED_DIRS.has(e.name.toLowerCase()) || (!includeHidden && e.name.startsWith('.'))) continue;
      const childLex = path.join(dirLex, e.name), childRel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      let isDir = e.isDirectory(), isFile = e.isFile(), eReal = path.join(dirReal, e.name);
      if (e.isSymbolicLink()) {
        const r = await realpath(childLex).catch(() => undefined), st = r && isWithinDirectory(r, rootReal, pc) ? await stat(r).catch(() => undefined) : undefined;
        if (!r || !st) continue;
        eReal = r; isDir = st.isDirectory(); isFile = st.isFile();
      }
      if (isBlocked(childRel, eReal)) continue;
      if (isDir && !seen.has(eReal)) await walk(childLex, eReal, childRel, new Set([...seen, eReal]));
      else if (isFile && (!glob || picomatch.isMatch(childRel, glob, { dot: includeHidden }) || (subPrefix && childRel.startsWith(`${subPrefix}/`) && picomatch.isMatch(childRel.slice(subPrefix.length + 1), glob, { dot: includeHidden })))) {
        if (files.length >= maxEntries) { truncated = true; return; }
        files.push(childRel);
      }
    }
  };
  await walk(startLex, startReal, subPrefix, new Set([rootReal, startReal]));
  return { files, truncated };
}

export async function readPluginWorkspaceText(input: GuardCtx & { readonly relativePath: string; readonly maxBytes?: number }) {
  const pc = input.pathClass ?? DEFAULT_PC, raw = typeof input.relativePath === 'string' ? input.relativePath.trim() : '';
  const rootReal = await realpath(input.rootDir).catch(() => { throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Workspace root not found: ${input.rootDir}`); });
  if (!raw || raw === '.') throw new Error2(ErrorCodes.VALIDATION_FAILED, 'File path must not be empty');
  if (raw.includes('\0') || isAbsOrDrive(raw)) throw new PluginWorkspaceSecurityError(`Path "${input.relativePath}" must be relative`);
  const lex = path.resolve(rootReal, raw), rel = toPosixRel(rootReal, lex), isBlocked = await createBlocker(input, rootReal);
  if (lex === rootReal || !isWithinDirectory(lex, rootReal, pc) || isBlocked(rel, lex) || !isWithinDirectory(await realpathPrefix(lex), rootReal, pc)) throw new PluginWorkspaceSecurityError(`Access to "${input.relativePath}" is blocked`);
  const lst = await lstat(lex).catch((e: unknown) => { if ((e as NodeJS.ErrnoException)?.code === 'ENOENT' || (e as NodeJS.ErrnoException)?.code === 'ENOTDIR') return undefined; throw e; });
  if (!lst) throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `File not found: ${input.relativePath}`);
  let realTarget: string;
  try { realTarget = await realpath(lex); } catch (e) {
    const dest = lst.isSymbolicLink() ? await readlink(lex).catch(() => undefined) : undefined;
    const resolved = dest ? path.resolve(path.dirname(lex), dest) : undefined;
    if (resolved && (!isWithinDirectory(resolved, rootReal, pc) || isSensitiveFile(resolved))) throw new PluginWorkspaceSecurityError(`Symbolic link "${input.relativePath}" escapes workspace`);
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `File not found: ${input.relativePath}`);
    throw e;
  }
  if (realTarget === rootReal || !isWithinDirectory(realTarget, rootReal, pc) || isBlocked(rel, realTarget)) throw new PluginWorkspaceSecurityError(`Access to "${input.relativePath}" is blocked`);
  const st = await stat(realTarget), maxBytes = Math.min(1024 * 1024, Math.max(1, Math.trunc(input.maxBytes ?? 256 * 1024)));
  if (st.isDirectory()) throw new Error2(ErrorCodes.FS_IS_DIRECTORY, `Path is a directory: ${input.relativePath}`);
  if (!st.isFile()) throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `File not found: ${input.relativePath}`);
  if (st.size > maxBytes) throw new Error2(ErrorCodes.FS_TOO_LARGE, `File "${input.relativePath}" exceeds limit`);
  const buf = await readFile(realTarget);
  if (buf.byteLength > maxBytes) throw new Error2(ErrorCodes.FS_TOO_LARGE, `File "${input.relativePath}" exceeds limit`);
  const cls = classifyTextSample(buf.subarray(0, Math.min(FS_BINARY_SAMPLE_BYTES, buf.byteLength)));
  if (cls.isBinary) throw new Error2(ErrorCodes.FS_IS_BINARY, `File "${input.relativePath}" is binary`);
  return { path: rel, content: cls.encoding !== 'utf-8' ? decodeUtfText(buf, cls.encoding) : buf.toString('utf8'), sizeBytes: buf.byteLength };
}

export async function getPluginWorkspaceGitStatus(input: GuardCtx & { readonly git: IGitService }) {
  const pc = input.pathClass ?? DEFAULT_PC, rootReal = await realpath(input.rootDir).catch(() => input.rootDir);
  const raw = await input.git.status(rootReal, { includeFileDetails: true, includePullRequest: false, includeStats: false }), isBlocked = await createBlocker(input, rootReal);
  const allow = async (p: string): Promise<boolean> => {
    const c = path.resolve(rootReal, p);
    if (!isWithinDirectory(c, rootReal, pc) || isBlocked(p, c)) return false;
    if (!(await lstat(c).catch(() => undefined))?.isSymbolicLink()) return true;
    const r = await realpath(c).catch(() => undefined);
    return Boolean(r && isWithinDirectory(r, rootReal, pc) && !isBlocked(p, r));
  };
  const entries: Array<{ readonly path: string; readonly status: string; readonly staged: boolean; readonly indexStatus?: string; readonly worktreeStatus?: string; readonly renamedFrom?: string }> = [];
  if (raw.files) for (const f of raw.files) { if (await allow(f.path)) entries.push({ path: f.path, status: raw.entries[f.path] ?? collapseFileChange(f.index_status, f.worktree_status), staged: f.index_status !== 'unchanged' && f.index_status !== 'untracked', indexStatus: f.index_status, worktreeStatus: f.worktree_status, ...(f.renamed_from ? { renamedFrom: f.renamed_from } : {}) }); }
  else for (const [p, status] of Object.entries(raw.entries)) if (await allow(p)) entries.push({ path: p, status, staged: false });
  return { cwd: rootReal, branch: raw.branch, headSha: raw.head ?? null, ahead: raw.ahead, behind: raw.behind, detached: raw.detached === true, clean: entries.length === 0, ...(raw.upstream ? { upstream: raw.upstream } : {}), entries };
}

async function withScopeGuard<T>(core: Scope, target: TargetInput, work: (ctx: GuardCtx) => Promise<T>): Promise<T> {
  const bootstrap = core.accessor.get(IBootstrapService), projects = core.accessor.get(IProjectService), allowedRoots: string[] = [];
  let wsPrimary: string | undefined, sessionCwd: string | undefined;
  if (target.workspaceId?.trim()) {
    const ws = await projects.get(target.workspaceId.trim());
    if (ws) { wsPrimary = ws.root; allowedRoots.push(ws.root, ...ws.additionalDirs); }
  } else {
    for (const p of await projects.list().catch(() => [])) { wsPrimary ??= p.root; allowedRoots.push(p.root, ...p.additionalDirs); }
    if (bootstrap.cwd) allowedRoots.push(bootstrap.cwd);
  }
  if (target.sessionId?.trim()) {
    const s = await resumeSessionById(core.accessor, target.sessionId.trim()).catch(() => undefined);
    if (s) try { const m = s.accessor.get(ISessionMetadata); await m.ready; if (m.effectiveCwd) { sessionCwd = m.effectiveCwd; allowedRoots.push(m.effectiveCwd); } } catch {}
  }
  if (allowedRoots.length === 0 && bootstrap.cwd) allowedRoots.push(bootstrap.cwd);
  const lease = core.accessor.get(IEnvironmentService).acquire({ environmentId: LOCAL_ENVIRONMENT_ID }, ['fs']);
  try {
    const pathClass = lease.environment.host?.pathClass ?? DEFAULT_PC, homeDir = lease.environment.host?.homeDir;
    const rootDir = await resolveAuthorizedPluginWorkspaceRoot({ primaryRoot: sessionCwd ?? wsPrimary ?? bootstrap.cwd, allowedRoots, ...(target.cwd !== undefined ? { requestedCwd: target.cwd } : {}), pathClass });
    const rules: PermissionRule[] = [];
    try { const mp = core.accessor.get(IManagedPolicyService); await mp.ready; rules.push(...mp.managedRules.filter((r) => r.decision === 'deny')); } catch {}
    try { const cfg = core.accessor.get(IConfigService); await cfg.ready; rules.push(...readUserPermissionRules(cfg).filter((r) => r.decision === 'deny')); } catch {}
    try {
      for (const e of (await core.accessor.get(IProjectLocalConfigService).readPermissionRules(rootDir)).rules) {
        const p = PersistedPermissionRuleSchema.safeParse(typeof e === 'object' && e !== null && !Array.isArray(e) ? { scope: 'project', ...e } : e);
        if (p.success && p.data.decision === 'deny') rules.push(p.data);
      }
    } catch {}
    return await work({ rootDir, rules, ...(homeDir !== undefined ? { homeDir } : {}), pathClass, environment: lease.environment });
  } finally { lease.dispose(); }
}

export const executePluginWorkspaceListFiles = (core: Scope, input: TargetInput & { readonly subPath?: string; readonly glob?: string; readonly maxEntries?: number; readonly includeHidden?: boolean }) =>
  withScopeGuard(core, input, (ctx) => listPluginWorkspaceFiles({ ...ctx, ...(input.subPath !== undefined ? { subPath: input.subPath } : {}), ...(input.glob !== undefined ? { glob: input.glob } : {}), ...(input.maxEntries !== undefined ? { maxEntries: input.maxEntries } : {}), ...(input.includeHidden !== undefined ? { includeHidden: input.includeHidden } : {}) }));
export const executePluginWorkspaceReadText = (core: Scope, input: TargetInput & { readonly path: string; readonly maxBytes?: number }) =>
  withScopeGuard(core, input, (ctx) => readPluginWorkspaceText({ ...ctx, relativePath: input.path, ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}) }));
export const executePluginWorkspaceGitStatus = (core: Scope, input: TargetInput) =>
  withScopeGuard(core, input, (ctx) => getPluginWorkspaceGitStatus({ ...ctx, git: core.accessor.get(IGitService) }));
