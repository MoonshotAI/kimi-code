import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { devNull, hostname } from 'node:os';

import { basename, isAbsolute, join, normalize, resolve } from 'pathe';

import { IInstantiationService } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { currentProcessLiveness, processStampAlive } from '#/_base/utils/processLiveness';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEnvironmentService } from '#/app/environment/environment';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { Error2, ErrorCodes } from '#/errors';
import { localProgram, waitForProcess, type RunResult } from '#/features/worktree/app/worktreeProcess';

import type {
  IProjectCloneService,
  ProjectCloneCheck,
  ProjectCloneCheckInput,
  ProjectCloneFailure,
  ProjectCloneRepository,
  ProjectCloneState,
  ProjectCloneTarget,
  StartProjectCloneInput,
} from './projectClone';
import {
  branchFromTree,
  classifyGitFailure,
  CloneProgress,
  isBranchName,
  lastGitError,
  parseRepoAddress,
  readRemoteRefs,
  repoKey,
  signInCommand,
  type CloneFailureReason,
  type RemoteRefs,
  type RepoAddress,
} from './repoAddress';

export const PROJECT_CLONES_DIR = 'project-clones';
/** The unfinished copy sits in `.<name>.cloning-<id>` next to the folder it becomes. */
const TEMP_INFIX = '.cloning-';
const MARKER_FILE = '.tower-clone';
const CHECK_TIMEOUT_MS = 30_000;
const CHECK_CACHE_MS = 30_000;
const ABANDON_AFTER_MS = 60_000;
const FORGET_AFTER_MS = 10 * 60_000;
const SWEEP_EVERY_MS = 10_000;
const SAFE_SSH = 'ssh -o BatchMode=yes -o ConnectTimeout=20';

export interface GitInvocation {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly onOutput?: (text: string) => void;
}

export type GitRunner = (invocation: GitInvocation) => Promise<RunResult>;

export interface ProjectClonesOptions {
  /** Where a record of each clone in progress is kept, so a crash leaves nothing behind. */
  readonly recordsDir: string;
  /** An existing folder git runs in when it has no repository folder. */
  readonly workDir: string;
  readonly runGit: GitRunner;
  readonly warn?: (message: string) => void;
  /** Accept `file://` addresses. Only tests set this; no route, setting or variable reaches it. */
  readonly allowFileProtocol?: boolean;
  readonly abandonAfterMs?: number;
  /** Check for abandoned clones this often; none when unset. */
  readonly sweepEveryMs?: number;
  readonly now?: () => number;
}

interface CloneRecord {
  readonly id: string;
  readonly temp: string;
  readonly path: string;
  readonly pid: number;
  readonly hostname: string;
  readonly startedAt: number;
  readonly liveness?: string;
}

interface Clone {
  readonly id: string;
  readonly address: RepoAddress;
  readonly repository: ProjectCloneRepository;
  readonly branch?: string;
  readonly parent: string;
  readonly temp: string;
  readonly controller: AbortController;
  readonly progress: CloneProgress;
  status: ProjectCloneState['status'];
  path: string;
  failure?: ProjectCloneFailure;
  askedAt: number;
  finishedAt?: number;
  done: Promise<void>;
}

/** Clones into a hidden sibling folder, then renames it into place, so a half copy never has the real name. */
export class ProjectClones {
  private readonly clones = new Map<string, Clone>();
  private readonly looks = new Map<string, { readonly at: number; readonly refs: RemoteRefs }>();
  private readonly timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(private readonly options: ProjectClonesOptions) {
    if (options.sweepEveryMs !== undefined) {
      this.timer = setInterval(() => {
        this.sweep();
      }, options.sweepEveryMs);
      this.timer.unref?.();
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private parse(text: string): RepoAddress | undefined {
    return parseRepoAddress(text, { allowFile: this.options.allowFileProtocol === true });
  }

  async check(input: ProjectCloneCheckInput): Promise<ProjectCloneCheck> {
    const address = this.parse(input.address);
    if (address === undefined) return { status: 'invalid', branches: [] };
    const repository = repositoryOf(address);
    const [look, place] = await Promise.all([this.lookUp(address), this.place(address, input)]);
    if ('failure' in look) return { status: 'failed', repository, branches: [], failure: look.failure, ...place };
    const { refs } = look;
    const named = address.branch === undefined ? undefined : branchFromTree(address.branch, refs.branches);
    const branch = named ?? refs.defaultBranch ?? refs.branches[0];
    return {
      status: 'found',
      repository,
      branches: refs.branches,
      ...(refs.defaultBranch === undefined ? {} : { defaultBranch: refs.defaultBranch }),
      ...(branch === undefined ? {} : { branch }),
      ...place,
    };
  }

  private async lookUp(
    address: RepoAddress,
  ): Promise<{ readonly refs: RemoteRefs } | { readonly failure: ProjectCloneFailure }> {
    const cached = this.looks.get(address.url);
    if (cached !== undefined && this.now() - cached.at < CHECK_CACHE_MS) return { refs: cached.refs };
    const result = await this.git(['ls-remote', '--symref', '--', address.url, 'HEAD', 'refs/heads/*'], {
      cwd: this.options.workDir,
      timeoutMs: CHECK_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) return { failure: failureOf(address, result) };
    const refs = readRemoteRefs(result.stdout);
    this.looks.set(address.url, { at: this.now(), refs });
    return { refs };
  }

  private async place(
    address: RepoAddress,
    input: ProjectCloneCheckInput,
  ): Promise<{ target?: ProjectCloneTarget; existingFolder?: string }> {
    const key = repoKey(address);
    const parent = input.parent === undefined ? undefined : normalize(input.parent);
    let target: ProjectCloneTarget | undefined;
    let existingFolder: string | undefined;
    if (parent !== undefined && isAbsolute(parent) && (await isDirectory(parent))) {
      const base = join(parent, address.name);
      if (await this.holds(base, key)) existingFolder = base;
      const name = await this.freeName(parent, address.name);
      target = { parent, name, path: join(parent, name), renamed: name !== address.name };
    }
    if (existingFolder === undefined) {
      for (const folder of (input.knownFolders ?? []).slice(0, 200)) {
        if (isAbsolute(folder) && (await this.holds(normalize(folder), key))) {
          existingFolder = normalize(folder);
          break;
        }
      }
    }
    return { ...(target === undefined ? {} : { target }), ...(existingFolder === undefined ? {} : { existingFolder }) };
  }

  /** Whether `folder` is a clone of the repository `key` names, read from its git config. */
  private async holds(folder: string, key: string): Promise<boolean> {
    const urls = await remoteUrls(folder);
    return urls.some((url) => {
      const address = this.parse(url);
      return address !== undefined && repoKey(address) === key;
    });
  }

  private async freeName(parent: string, name: string): Promise<string> {
    const planned = new Set([...this.clones.values()].filter((clone) => clone.status === 'cloning').map((clone) => clone.path));
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${name}-${n}`;
      const path = join(parent, candidate);
      if (!planned.has(path) && !(await isTaken(path))) return candidate;
    }
  }

  async start(input: StartProjectCloneInput): Promise<ProjectCloneState> {
    if (this.closed) throw new Error2(ErrorCodes.REQUEST_INVALID, 'The app is closing.');
    const address = this.parse(input.address);
    if (address === undefined) throw new Error2(ErrorCodes.REQUEST_INVALID, "This isn't the address of a repository.");
    if (input.branch !== undefined && !isBranchName(input.branch)) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'This is not a branch name.');
    }
    const parent = normalize(input.parent);
    if (!isAbsolute(parent) || !(await isDirectory(parent))) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, "The folder to save in doesn't exist.");
    }
    const id = randomUUID();
    const temp = join(parent, `.${address.name}${TEMP_INFIX}${id.slice(0, 8)}`);
    const name = await this.freeName(parent, address.name);
    const clone: Clone = {
      id,
      address,
      repository: repositoryOf(address),
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      parent,
      temp,
      controller: new AbortController(),
      progress: new CloneProgress(),
      status: 'cloning',
      path: join(parent, name),
      askedAt: this.now(),
      done: Promise.resolve(),
    };
    const liveness = currentProcessLiveness();
    await this.writeRecord({
      id,
      temp,
      path: clone.path,
      pid: process.pid,
      hostname: hostname(),
      startedAt: Math.round(performance.timeOrigin),
      ...(liveness === undefined ? {} : { liveness }),
    });
    try {
      await mkdir(temp);
      await writeFile(join(temp, MARKER_FILE), id);
    } catch (error) {
      await rm(temp, { recursive: true, force: true }).catch(() => {});
      await this.dropRecord(id);
      throw error;
    }
    this.clones.set(id, clone);
    clone.done = this.run(clone);
    return stateOf(clone);
  }

  private async run(clone: Clone): Promise<void> {
    const inside = join(clone.temp, clone.address.name);
    const args = [
      'clone',
      '--progress',
      ...(clone.branch === undefined ? [] : [`--branch=${clone.branch}`]),
      '--',
      clone.address.url,
      inside,
    ];
    try {
      const result = await this.git(args, {
        cwd: clone.parent,
        signal: clone.controller.signal,
        onOutput: (text) => {
          clone.progress.push(text);
        },
      });
      if (clone.controller.signal.aborted) clone.status = 'cancelled';
      else if (result.exitCode !== 0) this.fail(clone, failureOf(clone.address, result, clone.branch));
      else {
        clone.path = await moveIntoPlace(inside, clone.parent, clone.address.name, clone.path);
        clone.status = 'done';
      }
    } catch (error) {
      if (clone.controller.signal.aborted) clone.status = 'cancelled';
      else this.fail(clone, { reason: 'failed', message: messageOf(error) });
    } finally {
      clone.finishedAt = this.now();
      await rm(clone.temp, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) => {
        this.options.warn?.(`could not remove the unfinished clone ${clone.temp}: ${messageOf(error)}`);
      });
      await this.dropRecord(clone.id);
    }
  }

  private fail(clone: Clone, failure: ProjectCloneFailure): void {
    clone.status = 'failed';
    clone.failure = failure;
    this.options.warn?.(`cloning ${clone.address.shown} failed (${failure.reason}): ${failure.message}`);
  }

  get(cloneId: string): ProjectCloneState {
    const clone = this.require(cloneId);
    clone.askedAt = this.now();
    return stateOf(clone);
  }

  /** The clone's state once it has finished, its copy is in place or removed, and its record is gone. */
  async settled(cloneId: string): Promise<ProjectCloneState> {
    const clone = this.require(cloneId);
    await clone.done;
    return stateOf(clone);
  }

  async cancel(cloneId: string): Promise<ProjectCloneState> {
    const clone = this.require(cloneId);
    if (clone.status === 'cloning') clone.controller.abort();
    await clone.done;
    return stateOf(clone);
  }

  /** Cancels clones nobody asked about for a minute, as when a window crashed, and forgets old ones. */
  sweep(): void {
    const now = this.now();
    for (const clone of this.clones.values()) {
      if (clone.status === 'cloning' && now - clone.askedAt > (this.options.abandonAfterMs ?? ABANDON_AFTER_MS)) {
        clone.controller.abort();
      } else if (clone.finishedAt !== undefined && now - clone.finishedAt > FORGET_AFTER_MS) {
        this.clones.delete(clone.id);
      }
    }
  }

  /** Removes what clones of an app that stopped in the middle left behind, when it is certainly theirs. */
  async recover(): Promise<void> {
    let files: string[];
    try {
      files = await readdir(this.options.recordsDir);
    } catch {
      return;
    }
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const record = await readRecord(join(this.options.recordsDir, file));
      if (record === undefined || this.clones.has(record.id) || processStampAlive(record)) continue;
      if (await isOurTemp(record)) {
        await rm(record.temp, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) => {
          this.options.warn?.(`could not remove a clone left unfinished at ${record.temp}: ${messageOf(error)}`);
        });
      } else if (await isTaken(record.temp)) {
        this.options.warn?.(`left ${record.temp} in place: it is not certainly an unfinished clone`);
      }
      await rm(join(this.options.recordsDir, file), { force: true }).catch(() => {});
    }
  }

  /** Stops every clone. Their copies are removed now as far as possible; the records cover the rest. */
  dispose(): void {
    this.closed = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    for (const clone of this.clones.values()) {
      if (clone.status !== 'cloning') continue;
      clone.controller.abort();
      try {
        rmSync(clone.temp, { recursive: true, force: true });
      } catch {}
    }
  }

  private require(cloneId: string): Clone {
    const clone = this.clones.get(cloneId);
    if (clone === undefined) throw new Error2(ErrorCodes.REQUEST_INVALID, `Clone "${cloneId}" is not known.`);
    return clone;
  }

  private async writeRecord(record: CloneRecord): Promise<void> {
    await mkdir(this.options.recordsDir, { recursive: true });
    await writeFile(join(this.options.recordsDir, `${record.id}.json`), `${JSON.stringify(record)}\n`);
  }

  private async dropRecord(id: string): Promise<void> {
    await rm(join(this.options.recordsDir, `${id}.json`), { force: true }).catch(() => {});
  }

  private async git(
    args: readonly string[],
    options: Pick<GitInvocation, 'cwd' | 'signal' | 'timeoutMs' | 'onOutput'>,
  ): Promise<RunResult> {
    const env = await this.gitEnv();
    return this.options.runGit({
      args: ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`, ...args],
      env,
      ...options,
    });
  }

  /** No password prompts anywhere, only the allowed transports, and messages in English for reading. */
  private async gitEnv(): Promise<Record<string, string>> {
    const env: Record<string, string> = {
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      SSH_ASKPASS_REQUIRE: 'never',
      GCM_INTERACTIVE: 'never',
      LC_ALL: 'C',
      GIT_ALLOW_PROTOCOL: this.options.allowFileProtocol === true ? 'https:http:ssh:git:file' : 'https:http:ssh:git',
    };
    if (!(await this.userHasSshCommand())) env['GIT_SSH_COMMAND'] = SAFE_SSH;
    return env;
  }

  private async userHasSshCommand(): Promise<boolean> {
    if ((process.env['GIT_SSH_COMMAND'] ?? '') !== '' || (process.env['GIT_SSH'] ?? '') !== '') return true;
    const result = await this.options.runGit({
      args: ['config', '--get', 'core.sshCommand'],
      cwd: this.options.workDir,
      env: { LC_ALL: 'C' },
      timeoutMs: 5_000,
    });
    return result.exitCode === 0 && result.stdout.trim() !== '';
  }
}

export class ProjectCloneService extends Disposable implements IProjectCloneService {
  declare readonly _serviceBrand: undefined;

  private readonly clones: ProjectClones;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IInstantiationService instantiation: IInstantiationService,
    @ILogService log: ILogService,
  ) {
    super();
    const environments = (): IEnvironmentService =>
      instantiation.invokeFunction((accessor) => accessor.get(IEnvironmentService));
    this.clones = new ProjectClones({
      recordsDir: join(bootstrap.homeDir, PROJECT_CLONES_DIR),
      workDir: bootstrap.homeDir,
      runGit: (invocation) => environmentGitRunner(environments())(invocation),
      warn: (message) => {
        log.warn(message);
      },
      sweepEveryMs: SWEEP_EVERY_MS,
    });
    void this.clones.recover().catch((error: unknown) => {
      log.warn(`could not look for unfinished clones: ${messageOf(error)}`);
    });
  }

  check(input: ProjectCloneCheckInput): Promise<ProjectCloneCheck> {
    return this.clones.check(input);
  }

  start(input: StartProjectCloneInput): Promise<ProjectCloneState> {
    return this.clones.start(input);
  }

  get(cloneId: string): ProjectCloneState {
    return this.clones.get(cloneId);
  }

  cancel(cloneId: string): Promise<ProjectCloneState> {
    return this.clones.cancel(cloneId);
  }

  override dispose(): void {
    this.clones.dispose();
    super.dispose();
  }
}

/** Runs git with an argument array, never through a shell, in the local environment. */
export function environmentGitRunner(environments: IEnvironmentService): GitRunner {
  return async ({ args, cwd, env, signal, timeoutMs, onOutput }) => {
    const program = localProgram('git', cwd);
    if (program === undefined) return { exitCode: -1, stdout: '', stderr: 'git was not found on PATH.' };
    await environments.ready;
    const lease = environments.acquire({ environmentId: LOCAL_ENVIRONMENT_ID }, ['process']);
    try {
      const proc = await lease.environment
        .process!.spawn(program, [...args], { cwd, env })
        .catch((error: unknown) => messageOf(error));
      if (typeof proc === 'string') return { exitCode: -1, stdout: '', stderr: proc };
      try {
        return await waitForProcess(proc, {
          cwd,
          ...(signal === undefined ? {} : { signal }),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          ...(onOutput === undefined ? {} : { onOutput }),
        });
      } finally {
        void proc.dispose();
      }
    } finally {
      lease.dispose();
    }
  };
}

function repositoryOf(address: RepoAddress): ProjectCloneRepository {
  return {
    address: address.shown,
    host: address.host,
    path: address.path,
    name: address.name,
    ssh: address.transport === 'ssh',
  };
}

function stateOf(clone: Clone): ProjectCloneState {
  const progress = clone.progress.current;
  return {
    id: clone.id,
    status: clone.status,
    phase: clone.status === 'done' ? 'writing' : progress.phase,
    percent: clone.status === 'done' ? 100 : progress.percent,
    ...(progress.receivedBytes === undefined ? {} : { receivedBytes: progress.receivedBytes }),
    path: clone.path,
    repository: clone.repository,
    ...(clone.branch === undefined ? {} : { branch: clone.branch }),
    ...(clone.failure === undefined ? {} : { failure: clone.failure }),
  };
}

function failureOf(address: RepoAddress, result: RunResult, branch?: string): ProjectCloneFailure {
  if (/git was not found/.test(result.stderr)) {
    return { reason: 'git_missing', message: "Git isn't installed on this computer." };
  }
  const reason: CloneFailureReason = /timed out after/.test(result.stderr) ? 'offline' : classifyGitFailure(result.stderr);
  const host = address.host;
  switch (reason) {
    case 'access': {
      const command = signInCommand(address);
      return {
        reason,
        message: `Git can't open this repository. If it's private, sign in to ${host} once in a terminal. If not, check the address.`,
        ...(command === undefined ? {} : { command }),
      };
    }
    case 'offline':
      return { reason, message: `Can't reach ${host}. Check the network connection.` };
    case 'connection_lost':
      return { reason, message: `The connection to ${host} was lost.` };
    case 'disk_full':
      return { reason, message: "There isn't enough disk space for this repository." };
    case 'branch_missing':
      return { reason, message: `The branch ${branch ?? ''} isn't in this repository.` };
    case 'git_missing':
    case 'failed': {
      const detail = lastGitError(result.stderr);
      return { reason: 'failed', message: `Git couldn't clone this repository${detail === '' ? '.' : `: ${detail}`}` };
    }
  }
}

/** Moves the finished copy to `parent/<free name>`, claiming the name first so nothing is overwritten. */
async function moveIntoPlace(from: string, parent: string, name: string, planned: string): Promise<string> {
  const candidates = [planned];
  for (let n = 2; n < 1000; n++) candidates.push(join(parent, `${name}-${n}`));
  for (const path of new Set(candidates)) {
    try {
      await mkdir(path);
    } catch (error) {
      if (codeOf(error) === 'EEXIST') continue;
      throw error;
    }
    try {
      await rename(from, path);
    } catch (error) {
      if (process.platform !== 'win32') {
        await rmdir(path).catch(() => {});
        throw error;
      }
      await rmdir(path);
      await rename(from, path);
    }
    return path;
  }
  throw new Error2(ErrorCodes.REQUEST_INVALID, `No free folder name for ${name} in ${parent}.`);
}

async function remoteUrls(folder: string): Promise<string[]> {
  let gitDir = join(folder, '.git');
  const info = await stat(gitDir).catch(() => undefined);
  if (info === undefined) return [];
  if (info.isFile()) {
    const link = /^gitdir:\s*(.+)$/m.exec(await readFile(gitDir, 'utf8').catch(() => ''));
    if (link === null) return [];
    gitDir = resolve(folder, link[1]!.trim());
    const common = await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => undefined);
    if (common !== undefined) gitDir = resolve(gitDir, common.trim());
  }
  const config = await readFile(join(gitDir, 'config'), 'utf8').catch(() => '');
  return [...config.matchAll(/^\s*url\s*=\s*(.+?)\s*$/gm)].map((match) => match[1]!.replace(/^"(.*)"$/, '$1'));
}

async function readRecord(file: string): Promise<CloneRecord | undefined> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8')) as Partial<CloneRecord>;
    if (
      typeof value.id !== 'string' ||
      typeof value.temp !== 'string' ||
      typeof value.path !== 'string' ||
      typeof value.pid !== 'number' ||
      typeof value.startedAt !== 'number'
    ) {
      return undefined;
    }
    return value as CloneRecord;
  } catch {
    return undefined;
  }
}

/** The folder has the name this feature gives and holds the marker with the record's id. */
async function isOurTemp(record: CloneRecord): Promise<boolean> {
  const name = basename(record.temp);
  if (!name.startsWith('.') || !name.endsWith(`${TEMP_INFIX}${record.id.slice(0, 8)}`) || !isAbsolute(record.temp)) {
    return false;
  }
  const marker = await readFile(join(record.temp, MARKER_FILE), 'utf8').catch(() => undefined);
  return marker === record.id;
}

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isDirectory() === true;
}

async function isTaken(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return codeOf(error) !== 'ENOENT';
  }
}

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
