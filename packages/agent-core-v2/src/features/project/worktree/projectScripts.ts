import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { dirname, join } from 'pathe';

import { IEnvironmentService } from '#/app/environment/environment';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { Error2, ErrorCodes } from '#/errors';
import { localProgram } from '#/features/worktree/app/worktreeProcess';

import type {
  ApprovalsFileV1,
  ProjectScriptKind,
  ProjectScriptState,
  ProjectWorktreeRecord,
  WorktreeScriptRun,
} from '../projectWorktrees';
import { ScriptProcesses } from './scriptProcesses';
import { isMissingError } from './worktreePaths';

export const PROJECT_SCRIPT_KINDS: readonly ProjectScriptKind[] = ['setup', 'cleanup'];

const SCRIPT_TIMEOUT_MS = 10 * 60_000;
const KILL_GRACE_MS = 2_000;
const OUTPUT_TAIL_BYTES = 4_000;

export type ApprovedScript =
  | { readonly status: 'none' }
  | { readonly status: 'unapproved' }
  | { readonly status: 'approved'; readonly content: Uint8Array; readonly sha256: string };

type ChangedBy = NonNullable<ProjectScriptState['changedBy']>;

export class ProjectScripts {
  constructor(
    private readonly environments: IEnvironmentService,
    private readonly homeDir: string,
    private readonly now: () => number,
    private readonly timeoutMs = SCRIPT_TIMEOUT_MS,
  ) {}

  editablePath(projectId: string, kind: ProjectScriptKind): string {
    return join(this.homeDir, 'projects', projectId, `${kind}.sh`);
  }

  private approvalsDir(projectId: string): string {
    return join(this.homeDir, 'approvals', 'projects', projectId);
  }

  private storedPath(projectId: string, kind: ProjectScriptKind): string {
    return join(this.approvalsDir(projectId), `${kind}.sh`);
  }

  async state(
    projectId: string,
    kind: ProjectScriptKind,
    options: { readonly content?: string; readonly changedBy?: ChangedBy },
  ): Promise<ProjectScriptState> {
    const { changedBy } = options;
    const path = this.editablePath(projectId, kind);
    const [content, approvals, stored] = await Promise.all([
      options.content === undefined ? readOptional(path) : submitted(options.content),
      this.readApprovals(projectId),
      readOptional(this.storedPath(projectId, kind)),
    ]);
    const sha256 = content === undefined ? undefined : hashOf(content);
    const approval = approvals.scripts[kind];
    const intact = approval !== undefined && stored !== undefined && hashOf(stored) === approval.sha256;
    const status =
      approval === undefined
        ? isBlank(content)
          ? 'none'
          : 'needs_review'
        : intact && sha256 === approval.sha256
          ? 'approved'
          : 'needs_review';
    return {
      kind,
      content: content?.toString('utf8') ?? '',
      ...(sha256 === undefined ? {} : { sha256 }),
      ...(approval === undefined ? {} : { approvedSha256: approval.sha256, approvedAt: approval.approvedAt }),
      ...(intact ? { approvedContent: stored.toString('utf8') } : {}),
      status,
      path,
      ...(changedBy === undefined ? {} : { changedBy: { threadId: changedBy.threadId, title: changedBy.title } }),
    };
  }

  async write(projectId: string, kind: ProjectScriptKind, content: string): Promise<void> {
    const path = this.editablePath(projectId, kind);
    if (content.trim() !== '') return writeAtomic(path, content);
    await rm(path, { force: true });
    await this.withdraw(projectId, kind);
  }

  async approve(projectId: string, kind: ProjectScriptKind, sha256: string): Promise<void> {
    const content = await readOptional(this.editablePath(projectId, kind));
    if (hashOf(content ?? Buffer.alloc(0)) !== sha256) {
      throw new Error2(
        ErrorCodes.PROJECT_SCRIPT_CHANGED,
        `The ${kind} script changed after it was shown. Review it again.`,
        { details: { projectId, kind } },
      );
    }
    if (content === undefined || isBlank(content)) return this.withdraw(projectId, kind);
    await writeAtomic(this.storedPath(projectId, kind), content);
    const approvals = await this.readApprovals(projectId);
    await this.writeApprovals(projectId, {
      version: 1,
      scripts: { ...approvals.scripts, [kind]: { sha256, approvedAt: this.now() } },
    });
  }

  async approved(projectId: string, kind: ProjectScriptKind): Promise<ApprovedScript> {
    const approval = (await this.readApprovals(projectId)).scripts[kind];
    if (approval === undefined) {
      const content = await readOptional(this.editablePath(projectId, kind));
      return { status: isBlank(content) ? 'none' : 'unapproved' };
    }
    const stored = await readOptional(this.storedPath(projectId, kind));
    if (stored === undefined || hashOf(stored) !== approval.sha256) return { status: 'unapproved' };
    return { status: 'approved', content: stored, sha256: approval.sha256 };
  }

  async run(
    record: ProjectWorktreeRecord,
    kind: ProjectScriptKind,
    options: { readonly mainPath?: string; readonly reused?: boolean; readonly signal?: AbortSignal },
  ): Promise<WorktreeScriptRun | undefined> {
    const script = await this.approved(record.projectId, kind);
    if (script.status === 'none') return undefined;
    if (script.status === 'unapproved') return { status: 'skipped', at: this.now() };
    const result = await this.execute(script.content, record, options);
    if (options.signal?.aborted === true) {
      throw new Error2(ErrorCodes.WORKTREE_CANCELLED, 'Worktree operation cancelled.');
    }
    return {
      status: result.exitCode === 0 ? 'ok' : 'failed',
      scriptSha256: script.sha256,
      ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
      ...(result.outputTail === '' ? {} : { outputTail: result.outputTail }),
      at: this.now(),
    };
  }

  private async execute(
    content: Uint8Array,
    record: ProjectWorktreeRecord,
    options: { readonly mainPath?: string; readonly reused?: boolean; readonly signal?: AbortSignal },
  ): Promise<{ readonly exitCode?: number; readonly outputTail: string }> {
    const bash = localProgram('bash', record.path);
    if (bash === undefined) return { outputTail: 'bash was not found on PATH.' };
    const logDir = await mkdtemp(join(tmpdir(), 'kimi-script-'));
    const outputFile = join(logDir, 'output.log');
    const script = join(logDir, 'script.sh');
    await writeFile(script, content, { mode: 0o500 });
    const marker = `KIMI_SCRIPT_RUN=${randomUUID()}`;
    await this.environments.ready;
    const lease = this.environments.acquire({ environmentId: LOCAL_ENVIRONMENT_ID }, ['process']);
    try {
      const proc = await lease.environment.process!.spawn(bash, [script], {
        cwd: record.path,
        outputFile,
        env: {
          KIMI_SCRIPT_RUN: marker.slice(marker.indexOf('=') + 1),
          KIMI_PROJECT_ID: record.projectId,
          KIMI_WORKTREE_PATH: record.path,
          KIMI_MAIN_PATH: options.mainPath ?? '',
          KIMI_WORKTREE_BRANCH: record.branch ?? '',
          KIMI_WORKTREE_REUSED: options.reused === true ? '1' : '',
        },
      });
      const started = new ScriptProcesses(lease.environment.process!, proc.pid, marker);
      const watching = started.watch();
      try {
        proc.stdin.on('error', () => {});
        proc.stdin.end();
        const exit = proc.wait().catch(() => -1);
        const ended = await settledWithin(exit, this.timeoutMs, options.signal);
        if (!ended) {
          await proc.kill('SIGTERM').catch(() => {});
          if (!(await settledWithin(exit, KILL_GRACE_MS))) await proc.kill('SIGKILL').catch(() => {});
        }
        const exitCode = await exit;
        if (proc.signalLeftovers?.('SIGTERM') === true && !(await noneLeft(proc.signalLeftovers.bind(proc)))) {
          proc.signalLeftovers('SIGKILL');
        }
        await started.stopRest();
        const outputTail = await tailOf(outputFile);
        if (ended) return { exitCode, outputTail };
        return { outputTail: `${outputTail}\nStopped after ${Math.round(this.timeoutMs / 1000)} seconds.`.trim() };
      } finally {
        watching.dispose();
        void proc.dispose();
      }
    } catch (error) {
      return { outputTail: error instanceof Error ? error.message : String(error) };
    } finally {
      lease.dispose();
      await rm(logDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async withdraw(projectId: string, kind: ProjectScriptKind): Promise<void> {
    const { [kind]: removed, ...others } = (await this.readApprovals(projectId)).scripts;
    if (removed !== undefined) await this.writeApprovals(projectId, { version: 1, scripts: others });
    await rm(this.storedPath(projectId, kind), { force: true });
  }

  private async readApprovals(projectId: string): Promise<ApprovalsFileV1> {
    const content = await readOptional(join(this.approvalsDir(projectId), 'approvals.json'));
    const none: ApprovalsFileV1 = { version: 1, scripts: {} };
    if (content === undefined) return none;
    try {
      const parsed = JSON.parse(content.toString('utf8')) as Partial<ApprovalsFileV1> | null;
      return { version: 1, scripts: parsed?.scripts ?? {} };
    } catch {
      return none;
    }
  }

  private writeApprovals(projectId: string, approvals: ApprovalsFileV1): Promise<void> {
    return writeAtomic(
      join(this.approvalsDir(projectId), 'approvals.json'),
      `${JSON.stringify(approvals, null, 2)}\n`,
    );
  }
}

function hashOf(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function isBlank(content: Buffer | undefined): boolean {
  return content === undefined || content.toString('utf8').trim() === '';
}

function submitted(content: string): Buffer | undefined {
  return content.trim() === '' ? undefined : Buffer.from(content, 'utf8');
}

async function readOptional(path: string): Promise<Buffer | undefined> {
  return readFile(path).catch((error: unknown) => {
    if (isMissingError(error)) return undefined;
    throw error;
  });
}

async function writeAtomic(path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const staged = join(dirname(path), `.tmp-${randomUUID()}`);
  await writeFile(staged, content);
  await rename(staged, path);
}

async function tailOf(path: string): Promise<string> {
  const { size } = await stat(path);
  const start = Math.max(0, size - OUTPUT_TAIL_BYTES);
  const handle = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - start), 0, size - start, start);
    return buffer.subarray(0, bytesRead).toString('utf8').trim();
  } finally {
    await handle.close();
  }
}

async function noneLeft(signal: (signal: 0) => boolean): Promise<boolean> {
  const deadline = Date.now() + KILL_GRACE_MS;
  while (Date.now() < deadline) {
    if (!signal(0)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !signal(0);
}

async function settledWithin(work: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const interrupted = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    onAbort = () => resolve(false);
    if (signal?.aborted === true) onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work.then(() => true as const), interrupted]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort);
  }
}
