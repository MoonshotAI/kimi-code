import { execFile } from 'node:child_process';
import { mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';

import { resolveProgramPath } from '#/environment/programPath';
import { Error2, ErrorCodes } from '#/errors';

import { validateGitRefInput } from './source';
import {
  assertNoEscapingSymlinks,
  normalizePluginSubpath,
  resolveContainedPluginSubdir,
} from './subpath';
import type { PluginGitMetadata, PluginGithubRef } from './types';

export interface GitSourceInput {
  readonly kind: 'git';
  readonly repoUrl: string;
  readonly ref?: string;
  readonly subpath?: string;
  readonly treeSegments?: readonly string[];
  readonly github?: { readonly owner: string; readonly repo: string };
}

export interface GitCheckoutResult {
  readonly pluginRoot: string;
  readonly metadata: PluginGitMetadata;
}

export interface RemoteGitRefs {
  readonly branches: ReadonlyMap<string, string>;
  readonly tags: ReadonlyMap<string, string>;
}

const FULL_SHA_RE = /^[0-9a-f]{40}$/i;
const SHORT_OR_FULL_SHA_RE = /^[0-9a-f]{7,40}$/i;
const SSH_SAFE_HOST_RE = /^([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])$/;
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007F]/;
const LS_REMOTE_TIMEOUT_MS = 60_000;
const GIT_FETCH_TIMEOUT_MS = 120_000;

const HTTPS_AUTH_OR_SSO_FAILURE_PATTERNS: readonly RegExp[] = [
  /could not read (?:Username|Password)/i,
  /terminal prompts disabled/i,
  /cannot prompt because/i,
  /interactivity has been disabled/i,
  /authentication failed/i,
  /HTTP Basic:\s*Access denied/i,
  /\baccess denied\b/i,
  /returned error:\s*(?:301|302|303|307|308|401|403)\b/i,
  /\bHTTP\s+(?:301|302|303|307|308|401|403)\b/i,
  /unable to update url base from redirection/i,
  /redirect(?:ing|ed)?\s+to\b/i,
  /maximum\s*\(\d+\)\s*redirects\s+followed/i,
  /not valid:.*is this a git repository\?/i,
];

export function buildNonInteractiveGitEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    SSH_ASKPASS_REQUIRE: 'never',
  };
  if (env['GIT_SSH_COMMAND'] === undefined && env['GIT_SSH'] === undefined) {
    env['GIT_SSH_COMMAND'] = 'ssh -o BatchMode=yes';
  }
  return env;
}

export function deriveSshFallbackRepoUrl(repoUrl: string): string | undefined {
  const trimmed = repoUrl.trim();
  if (!trimmed.startsWith('https://')) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    return undefined;
  }

  const hostname = parsed.hostname;
  if (hostname.length === 0 || hostname.startsWith('-') || !SSH_SAFE_HOST_RE.test(hostname)) {
    return undefined;
  }

  const rawSegments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  if (rawSegments.length === 0) return undefined;

  const cleanSegments: string[] = [];
  for (const rawSegment of rawSegments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return undefined;
    }
    if (
      decoded.length === 0 ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.startsWith('-') ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      CONTROL_OR_SPACE_RE.test(decoded)
    ) {
      return undefined;
    }
    cleanSegments.push(decoded);
  }

  const joinedPath = cleanSegments.join('/');
  if (joinedPath === '.git') return undefined;
  const repoPath = joinedPath.endsWith('.git') ? joinedPath : `${joinedPath}.git`;
  return `git@${hostname}:${repoPath}`;
}

export function isHttpsGitFallbackEligibleError(error: unknown): boolean {
  const text = extractGitErrorText(error);
  if (text.length === 0) return false;
  return HTTPS_AUTH_OR_SSO_FAILURE_PATTERNS.some((pattern) => pattern.test(text));
}

function extractGitErrorText(error: unknown): string {
  if (error instanceof Error2) {
    const stderr =
      typeof error.details === 'object' &&
      error.details !== null &&
      'stderr' in error.details &&
      typeof (error.details as { stderr?: unknown }).stderr === 'string'
        ? (error.details as { stderr: string }).stderr
        : '';
    return stderr.length > 0 ? `${error.message}\n${stderr}` : error.message;
  }
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : '';
}

async function runLsRemoteWithSshFallback(
  repoUrl: string,
  buildArgs: (targetRepoUrl: string) => readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<{ readonly stdout: string; readonly effectiveRepoUrl: string }> {
  assertSafeRepoUrl(repoUrl);
  try {
    const stdout = await runGit(buildArgs(repoUrl), {
      timeoutMs: LS_REMOTE_TIMEOUT_MS,
      env,
    });
    return { stdout, effectiveRepoUrl: repoUrl };
  } catch (httpsError) {
    const sshRepoUrl = deriveSshFallbackRepoUrl(repoUrl);
    if (sshRepoUrl === undefined || !isHttpsGitFallbackEligibleError(httpsError)) {
      throw httpsError;
    }
    try {
      const stdout = await runGit(buildArgs(sshRepoUrl), {
        timeoutMs: LS_REMOTE_TIMEOUT_MS,
        env,
      });
      return { stdout, effectiveRepoUrl: sshRepoUrl };
    } catch (sshError) {
      const httpsMessage = httpsError instanceof Error ? httpsError.message : String(httpsError);
      const sshMessage = sshError instanceof Error ? sshError.message : String(sshError);
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `${httpsMessage} (SSH fallback to ${sshRepoUrl} also failed: ${sshMessage})`,
        {
          cause: httpsError,
          details: { repoUrl, sshRepoUrl },
        },
      );
    }
  }
}

async function listRemoteGitRefsWithTransport(
  repoUrl: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ readonly refs: RemoteGitRefs; readonly effectiveRepoUrl: string }> {
  const { stdout, effectiveRepoUrl } = await runLsRemoteWithSshFallback(
    repoUrl,
    (targetUrl) => ['ls-remote', '--heads', '--tags', '--', targetUrl],
    env,
  );
  return {
    refs: parseLsRemoteHeadsAndTags(stdout),
    effectiveRepoUrl,
  };
}

export async function listRemoteGitRefs(
  repoUrl: string,
  env?: NodeJS.ProcessEnv,
): Promise<RemoteGitRefs> {
  const { refs } = await listRemoteGitRefsWithTransport(repoUrl, env);
  return refs;
}

export function parseLsRemoteHeadsAndTags(output: string): RemoteGitRefs {
  const branches = new Map<string, string>();
  const tags = new Map<string, string>();
  const peeledTags = new Set<string>();

  for (const { sha, refName } of parseLsRemoteShaRows(output)) {
    if (refName.startsWith('refs/heads/')) {
      const branch = refName.slice('refs/heads/'.length);
      if (branch.length > 0) branches.set(branch, sha);
      continue;
    }
    if (refName.startsWith('refs/tags/')) {
      const tagRaw = refName.slice('refs/tags/'.length);
      if (tagRaw.endsWith('^{}')) {
        const tag = tagRaw.slice(0, -3);
        if (tag.length > 0) {
          tags.set(tag, sha);
          peeledTags.add(tag);
        }
      } else if (tagRaw.length > 0 && !peeledTags.has(tagRaw)) {
        tags.set(tagRaw, sha);
      }
    }
  }

  return { branches, tags };
}

function parseLsRemoteShaRows(
  output: string,
): ReadonlyArray<{ readonly sha: string; readonly refName: string }> {
  const rows: Array<{ readonly sha: string; readonly refName: string }> = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('ref: ')) continue;
    const tabIndex = line.indexOf('\t');
    if (tabIndex === -1) continue;
    const sha = line.slice(0, tabIndex).trim().toLowerCase();
    const refName = line.slice(tabIndex + 1).trim();
    if (!FULL_SHA_RE.test(sha)) continue;
    rows.push({ sha, refName });
  }
  return rows;
}

export function disambiguateGitTreeSegments(
  remoteRefs: RemoteGitRefs,
  treeSegments: readonly string[],
  repoUrl: string,
): { readonly ref: PluginGithubRef; readonly subpath?: string } {
  for (let length = treeSegments.length; length >= 1; length -= 1) {
    const candidateRef = treeSegments.slice(0, length).join('/');
    if (remoteRefs.branches.has(candidateRef)) {
      const rest = treeSegments.slice(length);
      return {
        ref: { kind: 'branch', value: candidateRef },
        ...(rest.length > 0 ? { subpath: normalizePluginSubpath(rest.join('/')) } : {}),
      };
    }
    if (remoteRefs.tags.has(candidateRef)) {
      const rest = treeSegments.slice(length);
      return {
        ref: { kind: 'tag', value: candidateRef },
        ...(rest.length > 0 ? { subpath: normalizePluginSubpath(rest.join('/')) } : {}),
      };
    }
  }

  const first = treeSegments[0];
  if (first !== undefined && SHORT_OR_FULL_SHA_RE.test(first)) {
    const rest = treeSegments.slice(1);
    return {
      ref: { kind: 'sha', value: first.toLowerCase() },
      ...(rest.length > 0 ? { subpath: normalizePluginSubpath(rest.join('/')) } : {}),
    };
  }

  throw new Error2(
    ErrorCodes.PLUGIN_LOAD_FAILED,
    `Could not resolve Git ref from "${treeSegments.join('/')}" in ${repoUrl}`,
    { details: { repoUrl, path: treeSegments.join('/') } },
  );
}

async function resolveRemoteGitDefaultHeadWithTransport(
  repoUrl: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ readonly ref: PluginGithubRef; readonly sha: string; readonly effectiveRepoUrl: string }> {
  const { stdout, effectiveRepoUrl } = await runLsRemoteWithSshFallback(
    repoUrl,
    (targetUrl) => ['ls-remote', '--symref', '--', targetUrl, 'HEAD'],
    env,
  );

  let defaultBranch: string | undefined;
  let headSha: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (line.startsWith('ref: ')) {
      const tabIndex = line.indexOf('\t');
      const target = (tabIndex === -1 ? line.slice(5) : line.slice(5, tabIndex)).trim();
      const suffix = tabIndex === -1 ? '' : line.slice(tabIndex + 1).trim();
      if (suffix === 'HEAD' && target.startsWith('refs/heads/')) {
        const branch = target.slice('refs/heads/'.length);
        if (branch.length > 0) defaultBranch = branch;
      }
      continue;
    }
    const tabIndex = line.indexOf('\t');
    if (tabIndex === -1) continue;
    const sha = line.slice(0, tabIndex).trim().toLowerCase();
    const refName = line.slice(tabIndex + 1).trim();
    if (refName === 'HEAD' && FULL_SHA_RE.test(sha)) {
      headSha = sha;
    }
  }

  if (headSha === undefined) {
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Could not resolve default HEAD commit from Git repository ${repoUrl}`,
      { details: { repoUrl } },
    );
  }

  return {
    ref: { kind: 'branch', value: defaultBranch ?? 'HEAD' },
    sha: headSha,
    effectiveRepoUrl,
  };
}

export async function resolveRemoteGitDefaultHead(
  repoUrl: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ readonly ref: PluginGithubRef; readonly sha: string }> {
  const { ref, sha } = await resolveRemoteGitDefaultHeadWithTransport(repoUrl, env);
  return { ref, sha };
}

export async function resolveRemoteGitBranchSha(
  repoUrl: string,
  branch: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const validatedBranch = branch === 'HEAD' ? 'HEAD' : validateGitRefInput(branch);
  const { stdout } = await runLsRemoteWithSshFallback(
    repoUrl,
    (targetUrl) =>
      validatedBranch === 'HEAD'
        ? ['ls-remote', '--', targetUrl, 'HEAD']
        : ['ls-remote', '--heads', '--', targetUrl, `refs/heads/${validatedBranch}`],
    env,
  );

  const expectedRef = validatedBranch === 'HEAD' ? 'HEAD' : `refs/heads/${validatedBranch}`;
  const match = parseLsRemoteShaRows(stdout).find((row) => row.refName === expectedRef);
  if (match !== undefined) {
    return match.sha;
  }

  throw new Error2(
    ErrorCodes.PLUGIN_LOAD_FAILED,
    `Could not resolve branch "${branch}" in Git repository ${repoUrl}`,
    { details: { repoUrl, branch } },
  );
}

export async function checkoutGitSource(
  input: GitSourceInput,
  workTreeDir: string,
  env?: NodeJS.ProcessEnv,
): Promise<GitCheckoutResult> {
  assertSafeRepoUrl(input.repoUrl);
  const resolvedTarget = await resolveGitTarget(input, env);

  await mkdir(workTreeDir, { recursive: true });
  await runGit(['init', '-q'], { cwd: workTreeDir, env });
  await runGit(['remote', 'add', 'origin', '--', resolvedTarget.effectiveRepoUrl], {
    cwd: workTreeDir,
    env,
  });

  if (resolvedTarget.subpath !== undefined) {
    await runGit(['sparse-checkout', 'init', '--cone'], { cwd: workTreeDir, env });
    await runGit(['sparse-checkout', 'set', '--', resolvedTarget.subpath], {
      cwd: workTreeDir,
      env,
    });
  }

  await fetchAndCheckoutTarget(workTreeDir, resolvedTarget.ref, env);

  const installedSha = (await runGit(['rev-parse', 'HEAD'], { cwd: workTreeDir, env }))
    .trim()
    .toLowerCase();

  if (!FULL_SHA_RE.test(installedSha)) {
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Failed to resolve checked-out commit SHA for ${input.repoUrl}`,
      { details: { repoUrl: input.repoUrl } },
    );
  }

  let pluginRoot: string;
  if (resolvedTarget.subpath !== undefined) {
    pluginRoot = await resolveContainedPluginSubdir(workTreeDir, resolvedTarget.subpath);
  } else {
    await assertNoEscapingSymlinks(workTreeDir, workTreeDir);
    await rm(path.join(workTreeDir, '.git'), { recursive: true, force: true });
    pluginRoot = await realpath(workTreeDir);
  }

  return {
    pluginRoot,
    metadata: {
      repoUrl: resolvedTarget.effectiveRepoUrl,
      ref: resolvedTarget.ref,
      ...(resolvedTarget.subpath !== undefined ? { subpath: resolvedTarget.subpath } : {}),
      installedSha,
    },
  };
}

async function resolveGitTarget(
  input: GitSourceInput,
  env?: NodeJS.ProcessEnv,
): Promise<{
  readonly ref: PluginGithubRef;
  readonly subpath?: string;
  readonly effectiveRepoUrl: string;
}> {
  if (input.treeSegments !== undefined) {
    const { refs, effectiveRepoUrl } = await listRemoteGitRefsWithTransport(input.repoUrl, env);
    const disambiguated = disambiguateGitTreeSegments(refs, input.treeSegments, input.repoUrl);
    return { ...disambiguated, effectiveRepoUrl };
  }

  const subpath =
    input.subpath === undefined ? undefined : normalizePluginSubpath(input.subpath);

  if (input.ref !== undefined) {
    const validatedRef = validateGitRefInput(input.ref);
    const { refs, effectiveRepoUrl } = await listRemoteGitRefsWithTransport(input.repoUrl, env);
    if (refs.branches.has(validatedRef)) {
      return { ref: { kind: 'branch', value: validatedRef }, subpath, effectiveRepoUrl };
    }
    if (refs.tags.has(validatedRef)) {
      return { ref: { kind: 'tag', value: validatedRef }, subpath, effectiveRepoUrl };
    }
    if (SHORT_OR_FULL_SHA_RE.test(validatedRef)) {
      return { ref: { kind: 'sha', value: validatedRef.toLowerCase() }, subpath, effectiveRepoUrl };
    }
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Git ref "${validatedRef}" was not found in ${input.repoUrl}`,
      { details: { repoUrl: input.repoUrl, ref: validatedRef } },
    );
  }

  const head = await resolveRemoteGitDefaultHeadWithTransport(input.repoUrl, env);
  return { ref: head.ref, subpath, effectiveRepoUrl: head.effectiveRepoUrl };
}

async function fetchAndCheckoutTarget(
  workTreeDir: string,
  ref: PluginGithubRef,
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  if (ref.kind === 'branch') {
    const spec = ref.value === 'HEAD' ? 'HEAD' : `refs/heads/${ref.value}`;
    await runGit(
      ['fetch', '-q', '--depth', '1', '--no-tags', '--no-recurse-submodules', 'origin', spec],
      { cwd: workTreeDir, timeoutMs: GIT_FETCH_TIMEOUT_MS, env },
    );
    await runGit(['checkout', '-q', '--detach', 'FETCH_HEAD'], { cwd: workTreeDir, env });
    return;
  }

  if (ref.kind === 'tag') {
    await runGit(
      [
        'fetch',
        '-q',
        '--depth',
        '1',
        '--no-tags',
        '--no-recurse-submodules',
        'origin',
        `refs/tags/${ref.value}`,
      ],
      { cwd: workTreeDir, timeoutMs: GIT_FETCH_TIMEOUT_MS, env },
    );
    await runGit(['checkout', '-q', '--detach', 'FETCH_HEAD'], { cwd: workTreeDir, env });
    return;
  }

  if (FULL_SHA_RE.test(ref.value)) {
    try {
      await runGit(
        ['fetch', '-q', '--depth', '1', '--no-tags', '--no-recurse-submodules', 'origin', ref.value],
        { cwd: workTreeDir, timeoutMs: GIT_FETCH_TIMEOUT_MS, env },
      );
      await runGit(['checkout', '-q', '--detach', 'FETCH_HEAD'], { cwd: workTreeDir, env });
      return;
    } catch {
      await runGit(['fetch', '-q', '--no-tags', '--no-recurse-submodules', 'origin'], {
        cwd: workTreeDir,
        timeoutMs: GIT_FETCH_TIMEOUT_MS,
        env,
      });
      await runGit(['checkout', '-q', '--detach', ref.value], { cwd: workTreeDir, env });
      return;
    }
  }

  await runGit(['fetch', '-q', '--no-tags', '--no-recurse-submodules', 'origin'], {
    cwd: workTreeDir,
    timeoutMs: GIT_FETCH_TIMEOUT_MS,
    env,
  });
  await runGit(['checkout', '-q', '--detach', ref.value], { cwd: workTreeDir, env });
}

function assertSafeRepoUrl(repoUrl: string): void {
  const trimmed = repoUrl.trim();
  if (trimmed.length === 0 || trimmed.startsWith('-')) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid Git repository URL "${repoUrl}"`,
      { details: { repoUrl } },
    );
  }
}

interface RunGitOptions {
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
}

function runGit(args: readonly string[], options: RunGitOptions = {}): Promise<string> {
  const env = buildNonInteractiveGitEnv(options.env);
  const timeout = options.timeoutMs ?? LS_REMOTE_TIMEOUT_MS;

  let gitBin: string;
  try {
    gitBin = resolveProgramPath('git', { cwd: options.cwd, pathEnv: env['PATH'] });
  } catch (error) {
    return Promise.reject(
      new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        'Git executable was not found in PATH; install git to fetch Git-hosted plugins',
        { cause: error },
      ),
    );
  }

  return new Promise<string>((resolve, reject) => {
    execFile(
      gitBin,
      ['-c', 'advice.detachedHead=false', ...args],
      {
        cwd: options.cwd,
        env,
        timeout,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        const errCode = (error as NodeJS.ErrnoException).code;
        if (errCode === 'ENOENT') {
          reject(
            new Error2(
              ErrorCodes.PLUGIN_LOAD_FAILED,
              'Git executable was not found in PATH; install git to fetch Git-hosted plugins',
              { cause: error },
            ),
          );
          return;
        }
        const detail = stderr.trim() || error.message;
        reject(
          new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Git command failed (git ${args[0] ?? ''}): ${detail}`,
            { cause: error, details: { command: args[0] ?? '', stderr: detail } },
          ),
        );
      },
    );
  });
}
