import { execFile } from 'node:child_process';
import { mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';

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
const LS_REMOTE_TIMEOUT_MS = 60_000;
const GIT_FETCH_TIMEOUT_MS = 120_000;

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

export async function listRemoteGitRefs(
  repoUrl: string,
  env?: NodeJS.ProcessEnv,
): Promise<RemoteGitRefs> {
  assertSafeRepoUrl(repoUrl);
  const stdout = await runGit(['ls-remote', '--heads', '--tags', '--', repoUrl], {
    timeoutMs: LS_REMOTE_TIMEOUT_MS,
    env,
  });
  return parseLsRemoteHeadsAndTags(stdout);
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

export async function resolveRemoteGitDefaultHead(
  repoUrl: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ readonly ref: PluginGithubRef; readonly sha: string }> {
  assertSafeRepoUrl(repoUrl);
  const stdout = await runGit(['ls-remote', '--symref', '--', repoUrl, 'HEAD'], {
    timeoutMs: LS_REMOTE_TIMEOUT_MS,
    env,
  });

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
  };
}

export async function resolveRemoteGitBranchSha(
  repoUrl: string,
  branch: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  assertSafeRepoUrl(repoUrl);
  const args =
    branch === 'HEAD'
      ? ['ls-remote', '--', repoUrl, 'HEAD']
      : ['ls-remote', '--heads', '--', repoUrl, `refs/heads/${validateGitRefInput(branch)}`];
  const stdout = await runGit(args, {
    timeoutMs: LS_REMOTE_TIMEOUT_MS,
    env,
  });

  const expectedRef = branch === 'HEAD' ? 'HEAD' : `refs/heads/${branch}`;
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
  await runGit(['remote', 'add', 'origin', '--', input.repoUrl], { cwd: workTreeDir, env });

  if (resolvedTarget.subpath !== undefined) {
    await runGit(['sparse-checkout', 'init', '--cone'], { cwd: workTreeDir, env });
    await runGit(['sparse-checkout', 'set', '--', resolvedTarget.subpath], {
      cwd: workTreeDir,
      env,
    });
  }

  await fetchAndCheckoutTarget(workTreeDir, resolvedTarget.ref, env);

  const installedSha = (
    await runGit(['rev-parse', 'HEAD'], { cwd: workTreeDir, env })
  )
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
      repoUrl: input.repoUrl,
      ref: resolvedTarget.ref,
      ...(resolvedTarget.subpath !== undefined ? { subpath: resolvedTarget.subpath } : {}),
      installedSha,
    },
  };
}

async function resolveGitTarget(
  input: GitSourceInput,
  env?: NodeJS.ProcessEnv,
): Promise<{ readonly ref: PluginGithubRef; readonly subpath?: string }> {
  if (input.treeSegments !== undefined) {
    const remoteRefs = await listRemoteGitRefs(input.repoUrl, env);
    return disambiguateGitTreeSegments(remoteRefs, input.treeSegments, input.repoUrl);
  }

  const subpath =
    input.subpath === undefined ? undefined : normalizePluginSubpath(input.subpath);

  if (input.ref !== undefined) {
    const validatedRef = validateGitRefInput(input.ref);
    const remoteRefs = await listRemoteGitRefs(input.repoUrl, env);
    if (remoteRefs.branches.has(validatedRef)) {
      return { ref: { kind: 'branch', value: validatedRef }, subpath };
    }
    if (remoteRefs.tags.has(validatedRef)) {
      return { ref: { kind: 'tag', value: validatedRef }, subpath };
    }
    if (SHORT_OR_FULL_SHA_RE.test(validatedRef)) {
      return { ref: { kind: 'sha', value: validatedRef.toLowerCase() }, subpath };
    }
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Git ref "${validatedRef}" was not found in ${input.repoUrl}`,
      { details: { repoUrl: input.repoUrl, ref: validatedRef } },
    );
  }

  const head = await resolveRemoteGitDefaultHead(input.repoUrl, env);
  return { ref: head.ref, subpath };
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

  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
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
