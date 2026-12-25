import { existsSync } from 'node:fs';
import { devNull } from 'node:os';

import { isAbsolute, resolve } from 'pathe';

import { IEnvironmentService } from '#/app/environment/environment';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { Error2, ErrorCodes } from '#/errors';
import { localProgram, waitForProcess, type RunResult } from '#/features/worktree/app/worktreeProcess';

const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const SAFE_CONFIG = ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false'];
const NO_HOOKS = ['-c', `core.hooksPath=${devNull}`];

export interface GitRunOptions {
  readonly stdin?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export class ProjectGit {
  private readonly commonDirs = new Map<string, string>();

  constructor(
    private readonly environments: IEnvironmentService,
    private readonly globalArgs: readonly string[] = [...SAFE_CONFIG, ...NO_HOOKS],
  ) {}

  withHooks(): ProjectGit {
    return new ProjectGit(this.environments, SAFE_CONFIG);
  }

  with(...args: readonly string[]): ProjectGit {
    return new ProjectGit(this.environments, [...this.globalArgs, ...args]);
  }

  async commonDir(repoRoot: string): Promise<string> {
    const known = this.commonDirs.get(repoRoot);
    if (known !== undefined && existsSync(known)) return known;
    const found = (await this.read(['rev-parse', '--git-common-dir'], repoRoot)).trim();
    const absolute = isAbsolute(found) ? found : resolve(repoRoot, found);
    this.commonDirs.set(repoRoot, absolute);
    return absolute;
  }

  available(cwd: string): boolean {
    return localProgram('git', cwd) !== undefined;
  }

  run(args: readonly string[], cwd: string, options: GitRunOptions = {}): Promise<RunResult> {
    const program = localProgram('git', cwd);
    if (program === undefined) {
      throw new Error2(ErrorCodes.WORKTREE_GIT_FAILED, 'git was not found on PATH.', { details: { stderr: '' } });
    }
    return this.spawn(program, [...this.globalArgs, ...args], cwd, options);
  }

  async read(args: readonly string[], cwd: string, options: GitRunOptions = {}): Promise<string> {
    const result = await this.run(args, cwd, options);
    if (result.exitCode !== 0) throw gitError(args, result);
    return result.stdout;
  }

  async line(args: readonly string[], cwd: string): Promise<string | undefined> {
    const result = await this.run(args, cwd);
    if (result.exitCode === 0) return result.stdout.trim() === '' ? undefined : result.stdout.trim();
    if (result.exitCode === 1 || result.exitCode === 128) return undefined;
    throw gitError(args, result);
  }

  async commitOf(rev: string, cwd: string): Promise<string | undefined> {
    if (rev === '' || rev.startsWith('-')) return undefined;
    const args = ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`];
    const result = await this.run(args, cwd);
    if (result.exitCode === 0) return result.stdout.trim();
    if (result.exitCode === 1) return undefined;
    throw gitError(args, result);
  }

  branchCommit(branch: string, cwd: string): Promise<string | undefined> {
    return this.commitOf(`refs/heads/${branch}`, cwd);
  }

  async spawn(
    program: string,
    args: readonly string[],
    cwd: string,
    options: GitRunOptions & { readonly env?: Record<string, string> } = {},
  ): Promise<RunResult> {
    await this.environments.ready;
    const lease = this.environments.acquire({ environmentId: LOCAL_ENVIRONMENT_ID }, ['process']);
    try {
      const proc = await lease.environment
        .process!.spawn(program, args, { cwd, ...(options.env === undefined ? {} : { env: options.env }) })
        .catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
      if (typeof proc === 'string') return { exitCode: -1, stdout: '', stderr: proc };
      try {
        return await waitForProcess(proc, {
          cwd,
          stdin: options.stdin,
          signal: options.signal,
          timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        });
      } finally {
        void proc.dispose();
      }
    } finally {
      lease.dispose();
    }
  }
}

export function gitError(args: readonly string[], result: RunResult): Error2 {
  const stderr = result.stderr.trim();
  return new Error2(
    ErrorCodes.WORKTREE_GIT_FAILED,
    `git ${args.find((arg) => !arg.startsWith('-')) ?? ''} failed${stderr === '' ? '.' : `: ${stderr}`}`,
    { details: { stderr: result.stderr, exitCode: result.exitCode } },
  );
}
