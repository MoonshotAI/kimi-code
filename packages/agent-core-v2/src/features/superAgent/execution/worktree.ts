import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

import type { SuperAgentWorktreeDiff } from '../engine/ports';

export const SUPERAGENT_WORKTREE_DIR = 'worktrees';
export const SUPERAGENT_WORKTREE_HOOKS_DIR = 'worktree-hooks';
export const SUPERAGENT_BRANCH_PREFIX = 'agent/';
export const SUPERAGENT_DEFAULT_SETUP_SCRIPT = '.kimi-code/worktree-setup.sh';
export const SUPERAGENT_SETUP_TIMEOUT_MS = 10 * 60 * 1_000;
export const SUPERAGENT_OUTPUT_CAPTURE_CHARS = 4_096;
const SLUG_LIMIT = 48;

export class SuperAgentWorktreeError extends Error {
  readonly code:
    | 'superagent.worktree_invalid'
    | 'superagent.worktree_failed'
    | 'superagent.worktree_timeout';
  readonly permanent: boolean;

  constructor(
    code: SuperAgentWorktreeError['code'],
    message: string,
    cause?: unknown,
    permanent = false,
  ) {
    super(message);
    this.name = 'SuperAgentWorktreeError';
    this.code = code;
    this.permanent = permanent;
    if (cause !== undefined) this.cause = cause;
  }
}

export interface SuperAgentWorktreeRequest {
  readonly repoRoot: string;
  readonly stateDir: string;
  readonly ticketId: string;
  readonly title?: string;
  readonly base?: string;
}

export interface SuperAgentWorktreeRef {
  readonly path: string;
  readonly branch: string;
  readonly created: boolean;
}

export interface SuperAgentWorktreeCommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type SuperAgentWorktreeCommandRunner = (
  args: readonly string[],
  cwd: string,
) => Promise<SuperAgentWorktreeCommandResult>;

export interface SuperAgentWorktreeSetupRequest {
  readonly repoRoot: string;
  readonly stateDir: string;
  readonly worktreePath: string;
  readonly script: string;
  readonly timeoutMs?: number;
}

export interface SuperAgentWorktreeSetupResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type SuperAgentWorktreeSetupRunner = (
  request: SuperAgentWorktreeSetupRequest,
) => Promise<SuperAgentWorktreeSetupResult>;

export interface SuperAgentWorktreeServiceOptions {
  readonly setup?: SuperAgentWorktreeSetupRunner;
  readonly setupScript?: string;
  readonly setupTimeoutMs?: number;
}

export interface SuperAgentWorktreeDiffRequest {
  readonly path: string;
}

export interface SuperAgentWorktreeCleanupRequest extends SuperAgentWorktreeRequest {
  readonly ended: boolean;
}

export type SuperAgentWorktreeCleanupReason =
  | 'not-ended'
  | 'missing'
  | 'not-linked'
  | 'dirty'
  | 'unique-commits'
  | 'removed'
  | 'failed';

export interface SuperAgentWorktreeCleanupResult {
  readonly path: string;
  readonly branch: string;
  readonly removed: boolean;
  readonly reason: SuperAgentWorktreeCleanupReason;
  readonly detail?: string;
}

export interface SuperAgentWorktreeService {
  ensure(request: SuperAgentWorktreeRequest): Promise<SuperAgentWorktreeRef>;
  cleanup(request: SuperAgentWorktreeCleanupRequest): Promise<SuperAgentWorktreeCleanupResult>;
  cleanupWorktrees(
    requests: readonly SuperAgentWorktreeCleanupRequest[],
  ): Promise<readonly SuperAgentWorktreeCleanupResult[]>;
  diff?(request: SuperAgentWorktreeDiffRequest): Promise<SuperAgentWorktreeDiff | undefined>;
}

function slugOf(raw: string, limit: number = SLUG_LIMIT): string {
  const slug = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  return slug.length <= limit ? slug : slug.slice(0, limit).replaceAll(/-+$/g, '');
}

export function worktreeSlug(raw: string, limit: number = SLUG_LIMIT): string {
  const slug = slugOf(raw, limit);
  return slug.length === 0 ? 'ticket' : slug;
}

export function worktreeBranchName(request: SuperAgentWorktreeRequest): string {
  return `${SUPERAGENT_BRANCH_PREFIX}${worktreeName(request)}`;
}

export function worktreeName(request: SuperAgentWorktreeRequest): string {
  const ticket = worktreeSlug(request.ticketId);
  const title = request.title === undefined ? '' : slugOf(request.title);
  return title.length === 0 || title === ticket ? ticket : `${title}-${ticket}`;
}

export function worktreePathOf(request: SuperAgentWorktreeRequest): string {
  const root = resolve(request.stateDir, SUPERAGENT_WORKTREE_DIR);
  const path = resolve(root, worktreeName(request));
  if (path !== root && !path.startsWith(`${root}${sep}`)) {
    throw new SuperAgentWorktreeError(
      'superagent.worktree_invalid',
      `the worktree path ${path} escapes ${root}`,
    );
  }
  return path;
}

function assertRequest(request: SuperAgentWorktreeRequest): void {
  if (request.repoRoot.trim().length === 0) {
    throw new SuperAgentWorktreeError(
      'superagent.worktree_invalid',
      'a worktree needs a non-empty repository root',
    );
  }
  if (request.stateDir.trim().length === 0) {
    throw new SuperAgentWorktreeError(
      'superagent.worktree_invalid',
      'a worktree needs a non-empty state directory',
    );
  }
  if (request.ticketId.trim().length === 0) {
    throw new SuperAgentWorktreeError(
      'superagent.worktree_invalid',
      'a worktree needs a non-empty ticket id',
    );
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile();
  } catch {
    return false;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function git(
  run: SuperAgentWorktreeCommandRunner,
  args: readonly string[],
  cwd: string,
): Promise<SuperAgentWorktreeCommandResult> {
  try {
    return await run(['-C', cwd, ...args], cwd);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SuperAgentWorktreeError(
      'superagent.worktree_failed',
      `git ${args.join(' ')} could not run in ${cwd}: ${detail}`,
      error,
    );
  }
}

function failureOf(
  step: string,
  result: SuperAgentWorktreeCommandResult,
  cwd: string,
): SuperAgentWorktreeError {
  const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${String(result.code)}`;
  return new SuperAgentWorktreeError(
    'superagent.worktree_failed',
    `git ${step} failed in ${cwd}: ${detail}`,
  );
}

async function branchExists(
  run: SuperAgentWorktreeCommandRunner,
  repoRoot: string,
  branch: string,
): Promise<boolean> {
  const result = await git(
    run,
    ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
    repoRoot,
  );
  return result.code === 0;
}

async function registered(
  run: SuperAgentWorktreeCommandRunner,
  repoRoot: string,
  path: string,
): Promise<boolean> {
  const result = await git(run, ['worktree', 'list', '--porcelain'], repoRoot);
  if (result.code !== 0) throw failureOf('worktree list', result, repoRoot);
  const target = resolve(path);
  return result.stdout
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => resolve(line.slice('worktree '.length).trim()))
    .includes(target);
}

function addWorktree(
  run: SuperAgentWorktreeCommandRunner,
  repoRoot: string,
  path: string,
  branch: string,
  create: boolean,
  base: string,
): Promise<SuperAgentWorktreeCommandResult> {
  const args = create
    ? ['worktree', 'add', '-b', branch, path, base]
    : ['worktree', 'add', path, branch];
  return git(run, args, repoRoot);
}

export class GitWorktreeService implements SuperAgentWorktreeService {
  private readonly run: SuperAgentWorktreeCommandRunner;
  private readonly setup: SuperAgentWorktreeSetupRunner;
  private readonly setupScript: string;
  private readonly setupExplicit: boolean;
  private readonly setupTimeoutMs: number;

  constructor(
    run: SuperAgentWorktreeCommandRunner = defaultWorktreeRunner,
    options: SuperAgentWorktreeServiceOptions = {},
  ) {
    this.run = run;
    this.setup = options.setup ?? defaultWorktreeSetupRunner;
    this.setupScript = options.setupScript ?? SUPERAGENT_DEFAULT_SETUP_SCRIPT;
    this.setupExplicit = options.setup !== undefined || options.setupScript !== undefined;
    this.setupTimeoutMs =
      options.setupTimeoutMs !== undefined && options.setupTimeoutMs > 0
        ? options.setupTimeoutMs
        : SUPERAGENT_SETUP_TIMEOUT_MS;
  }

  async ensure(request: SuperAgentWorktreeRequest): Promise<SuperAgentWorktreeRef> {
    assertRequest(request);
    const path = worktreePathOf(request);
    const branch = worktreeBranchName(request);
    if (await isFile(join(path, '.git'))) return { path, branch, created: false };
    if (await isDirectory(join(path, '.git'))) {
      throw new SuperAgentWorktreeError(
        'superagent.worktree_failed',
        `${path} is a checkout, not a linked worktree`,
      );
    }
    await mkdir(resolve(request.stateDir, SUPERAGENT_WORKTREE_DIR), { recursive: true });
    if (await registered(this.run, request.repoRoot, path)) {
      return { path, branch, created: false };
    }
    const create = !(await branchExists(this.run, request.repoRoot, branch));
    const base = request.base ?? 'HEAD';
    let result = await addWorktree(this.run, request.repoRoot, path, branch, create, base);
    if (result.code !== 0) {
      await git(this.run, ['worktree', 'prune'], request.repoRoot);
      result = await addWorktree(this.run, request.repoRoot, path, branch, create, base);
    }
    if (result.code !== 0) throw failureOf('worktree add', result, request.repoRoot);
    await this.runSetup(request, path);
    return { path, branch, created: true };
  }

  private async runSetup(request: SuperAgentWorktreeRequest, path: string): Promise<void> {
    const script = isAbsoluteScript(this.setupScript)
      ? this.setupScript
      : join(request.repoRoot, this.setupScript);
    if (!this.setupExplicit && !(await isFile(script))) return;
    const result = await this.setup({
      repoRoot: request.repoRoot,
      stateDir: request.stateDir,
      worktreePath: path,
      script,
      timeoutMs: this.setupTimeoutMs,
    });
    if (result.code === 0) return;
    const detail =
      result.stderr.trim() || result.stdout.trim() || `exit code ${String(result.code)}`;
    throw new SuperAgentWorktreeError(
      'superagent.worktree_failed',
      `the worktree setup script ${script} failed in ${path}: ${detail}`,
    );
  }

  async diff(request: SuperAgentWorktreeDiffRequest): Promise<SuperAgentWorktreeDiff | undefined> {
    if (!(await isDirectory(request.path))) return undefined;
    const numstat = await git(this.run, ['diff', '--numstat', 'HEAD'], request.path);
    if (numstat.code !== 0) return undefined;
    const status = await git(this.run, ['status', '--porcelain'], request.path);
    const stat = await git(this.run, ['diff', '--stat', 'HEAD'], request.path);
    let files = 0;
    let insertions = 0;
    let deletions = 0;
    for (const line of numstat.stdout.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      const [added, removed] = trimmed.split('\t');
      files += 1;
      const addedCount = Number.parseInt(added ?? '', 10);
      const removedCount = Number.parseInt(removed ?? '', 10);
      if (Number.isSafeInteger(addedCount)) insertions += addedCount;
      if (Number.isSafeInteger(removedCount)) deletions += removedCount;
    }
    let untracked = 0;
    if (status.code === 0) {
      for (const line of status.stdout.split('\n')) {
        if (line.startsWith('??')) untracked += 1;
      }
    }
    return {
      files,
      insertions,
      deletions,
      untracked,
      summary: stat.code === 0 ? stat.stdout.trim() : '',
    };
  }

  async cleanup(
    request: SuperAgentWorktreeCleanupRequest,
  ): Promise<SuperAgentWorktreeCleanupResult> {
    assertRequest(request);
    const path = worktreePathOf(request);
    const branch = worktreeBranchName(request);
    const skipped = (
      reason: Exclude<SuperAgentWorktreeCleanupReason, 'removed'>,
      detail?: string,
    ): SuperAgentWorktreeCleanupResult => ({
      path,
      branch,
      removed: false,
      reason,
      ...(detail === undefined ? {} : { detail }),
    });
    if (!request.ended) return skipped('not-ended');
    if (await isDirectory(join(path, '.git'))) return skipped('not-linked');
    if (!(await isFile(join(path, '.git')))) return skipped('missing');
    const status = await git(this.run, ['status', '--porcelain'], path);
    if (status.code !== 0) return skipped('failed', failureOf('status', status, path).message);
    if (status.stdout.trim().length > 0) return skipped('dirty');
    const base = request.base ?? 'HEAD';
    const unique = await git(
      this.run,
      ['rev-list', '--count', `${base}..refs/heads/${branch}`],
      request.repoRoot,
    );
    if (unique.code !== 0) {
      return skipped('failed', failureOf('rev-list', unique, request.repoRoot).message);
    }
    const count = Number(unique.stdout.trim());
    if (!Number.isSafeInteger(count) || count > 0) {
      return skipped('unique-commits', `${branch} has commits beyond ${base}`);
    }
    const removed = await git(this.run, ['worktree', 'remove', path], request.repoRoot);
    if (removed.code !== 0) {
      return skipped('failed', failureOf('worktree remove', removed, request.repoRoot).message);
    }
    return { path, branch, removed: true, reason: 'removed' };
  }

  async cleanupWorktrees(
    requests: readonly SuperAgentWorktreeCleanupRequest[],
  ): Promise<readonly SuperAgentWorktreeCleanupResult[]> {
    const results: SuperAgentWorktreeCleanupResult[] = [];
    for (const request of requests) results.push(await this.cleanup(request));
    return results;
  }
}

function appendCapped(sink: { text: string }, chunk: string): void {
  if (sink.text.length >= SUPERAGENT_OUTPUT_CAPTURE_CHARS) return;
  sink.text += chunk;
  if (sink.text.length > SUPERAGENT_OUTPUT_CAPTURE_CHARS) {
    sink.text = sink.text.slice(0, SUPERAGENT_OUTPUT_CAPTURE_CHARS);
  }
}

export const defaultWorktreeRunner: SuperAgentWorktreeCommandRunner = (args, cwd) =>
  new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('git', [...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdout = { text: '' };
    const stderr = { text: '' };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      appendCapped(stdout, chunk);
    });
    child.stderr.on('data', (chunk: string) => {
      appendCapped(stderr, chunk);
    });
    child.once('error', rejectPromise);
    child.once('close', (code) => {
      resolvePromise({ code: code ?? 1, stdout: stdout.text, stderr: stderr.text });
    });
  });

function isAbsoluteScript(script: string): boolean {
  return resolve(script) === script || /^[A-Za-z]:[\\/]/.test(script) || script.startsWith('\\\\');
}

export function worktreeSetupEnv(
  request: SuperAgentWorktreeSetupRequest,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (typeof value === 'string') env[key] = value;
  }
  const parsed = Number.parseInt(env['GIT_CONFIG_COUNT'] ?? '0', 10);
  const index = Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  env[`GIT_CONFIG_KEY_${String(index)}`] = 'core.hooksPath';
  env[`GIT_CONFIG_VALUE_${String(index)}`] = join(
    resolve(request.stateDir),
    SUPERAGENT_WORKTREE_HOOKS_DIR,
    basename(request.worktreePath),
  );
  env['GIT_CONFIG_COUNT'] = String(index + 1);
  env['KIMI_CODE_WORKTREE_SOURCE_DIR'] = request.repoRoot;
  env['KIMI_CODE_WORKTREE_DIR'] = request.worktreePath;
  return env;
}

function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL');
      return;
    } catch {
      child.kill('SIGKILL');
      return;
    }
  }
  child.kill('SIGKILL');
}

export function spawnWorktreeSetup(
  shell: string,
  request: SuperAgentWorktreeSetupRequest,
  env: Record<string, string>,
): Promise<SuperAgentWorktreeSetupResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(shell, [request.script], {
      cwd: request.worktreePath,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    const stdout = { text: '' };
    const stderr = { text: '' };
    const timeoutMs =
      request.timeoutMs !== undefined && request.timeoutMs > 0
        ? request.timeoutMs
        : SUPERAGENT_SETUP_TIMEOUT_MS;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      appendCapped(stdout, chunk);
    });
    child.stderr.on('data', (chunk: string) => {
      appendCapped(stderr, chunk);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectPromise(
          new SuperAgentWorktreeError(
            'superagent.worktree_timeout',
            `the worktree setup script ${request.script} exceeded ${String(timeoutMs)} ms in ${request.worktreePath} and was killed`,
            undefined,
            true,
          ),
        );
        return;
      }
      resolvePromise({ code: code ?? 1, stdout: stdout.text, stderr: stderr.text });
    });
  });
}

export const defaultWorktreeSetupRunner: SuperAgentWorktreeSetupRunner = async (request) => {
  const env = worktreeSetupEnv(request);
  try {
    return await spawnWorktreeSetup('bash', request, env);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return spawnWorktreeSetup('sh', request, env);
};

export function createWorktreeService(
  run: SuperAgentWorktreeCommandRunner = defaultWorktreeRunner,
  options: SuperAgentWorktreeServiceOptions = {},
): SuperAgentWorktreeService {
  return new GitWorktreeService(run, options);
}
