import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { encodeWorkDirKey, toAbsoluteDir } from '#/_base/utils/workdir-slug';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEnvironmentService } from '#/app/environment/environment';
import { ILogService } from '#/_base/log/log';
import { locateCheckout } from '#/app/git/workTree';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionPresence } from '#/app/sessionPresence/sessionPresence';
import { SessionPresenceService } from '#/app/sessionPresence/sessionPresenceService';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { IWorktreeService } from '#/features/worktree/app/worktree';
import { WorktreeService } from '#/features/worktree/app/worktreeService';
import type { Environment } from '#/environment/environment';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';

const isWindows = process.platform === 'win32';
const PROBE_BUDGET_MS = 300_000;
const ROUND_SCALE = Number(process.env['WT_PROBE_SCALE'] ?? '1');
const PHASES: readonly { readonly name: string; readonly burners: number; readonly rounds: number }[] = [
  { name: 'idle', burners: 0, rounds: Math.ceil(120 * ROUND_SCALE) },
  { name: 'busy', burners: availableParallelism(), rounds: Math.ceil(160 * ROUND_SCALE) },
  { name: 'overloaded', burners: availableParallelism() * 3, rounds: Math.ceil(160 * ROUND_SCALE) },
];

interface AdminEntry {
  readonly id: string;
  readonly files: readonly string[];
  readonly locked?: string;
  readonly gitdir?: string;
}

interface Snapshot {
  readonly at: number;
  readonly admin: readonly AdminEntry[];
  readonly worktreeDir: boolean;
  readonly dotGit: boolean;
}

interface Kill {
  readonly signal: string;
  readonly snapshot: Snapshot;
}

interface GitCall {
  readonly args: string;
  readonly startedAt: number;
  exitedAt?: number;
  exitCode?: number;
  readonly kills: Kill[];
}

interface Round {
  readonly phase: string;
  readonly round: number;
  readonly errorCode: string;
  readonly firstOutputAt?: number;
  readonly addOutput: string;
  readonly calls: readonly GitCall[];
  readonly after: Snapshot;
  readonly registered: readonly string[];
  readonly manual?: { readonly remove: string; readonly prune: string; readonly registeredAfterPrune: readonly string[] };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gitOutcome(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return `exit=${String(result.status)} ${`${result.stdout}${result.stderr}`.trim()}`;
}

function registeredPaths(repo: string): string[] {
  return git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

function readIfPresent(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined;
}

function snapshotOf(repo: string, worktreePath: () => string | undefined, startedAt: number): Snapshot {
  const adminRoot = join(repo, '.git', 'worktrees');
  const admin = existsSync(adminRoot)
    ? readdirSync(adminRoot).map((id) => {
        const dir = join(adminRoot, id);
        const locked = readIfPresent(join(dir, 'locked'));
        const gitdir = readIfPresent(join(dir, 'gitdir'));
        return {
          id,
          files: readdirSync(dir).toSorted(),
          ...(locked === undefined ? {} : { locked }),
          ...(gitdir === undefined ? {} : { gitdir }),
        };
      })
    : [];
  const path = worktreePath();
  return {
    at: Date.now() - startedAt,
    admin,
    worktreeDir: path !== undefined && existsSync(path),
    dotGit: path !== undefined && existsSync(join(path, '.git')),
  };
}

function recordingProcesses(calls: GitCall[], snapshot: () => Snapshot, startedAt: number): IHostProcessService {
  const inner = new HostProcessService();
  return {
    _serviceBrand: undefined,
    spawn: async (command, args = [], options) => {
      const proc = await inner.spawn(command, args, options);
      const call: GitCall = { args: args.join(' '), startedAt: Date.now() - startedAt, kills: [] };
      calls.push(call);
      proc.wait().then(
        (code) => {
          call.exitedAt = Date.now() - startedAt;
          call.exitCode = code;
        },
        () => {},
      );
      return new Proxy(proc, {
        get(target, key) {
          if (key === 'kill') {
            return async (signal?: NodeJS.Signals) => {
              call.kills.push({ signal: signal ?? 'SIGTERM', snapshot: snapshot() });
              await target.kill(signal);
            };
          }
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      }) satisfies IHostProcess;
    },
  };
}

function serviceFor(home: string, processes: IHostProcessService): { service: IWorktreeService; dispose: () => void } {
  const disposables = new DisposableStore();
  const environment = { process: processes } as unknown as Environment;
  const lease = { environment, track: <T>(resource: T): T => resource, dispose: () => {} };
  const hostFs = new HostFileSystem();
  const ix = createServices(disposables, {
    additionalServices: (reg) => {
      reg.defineInstance(IHostFileSystem, hostFs);
      reg.defineInstance(ITelemetryService, noopTelemetryService);
      reg.definePartialInstance(IProjectService, {
        peekImplicit: async (dir: string) => {
          const abs = toAbsoluteDir(dir);
          const located = abs === undefined ? undefined : await locateCheckout(hostFs, abs);
          const projectRoot = located?.kind === 'grouped' ? located.canonicalMainDir : dir;
          return { id: encodeWorkDirKey(projectRoot), root: projectRoot };
        },
      });
      reg.definePartialInstance(IEnvironmentService, {
        _serviceBrand: undefined,
        ready: Promise.resolve(),
        inspect: () => environment,
        acquire: () => lease,
        acquireWhenReady: async () => lease,
      });
      reg.definePartialInstance(IBootstrapService, { homeDir: home, scope: () => 'sessions' });
      reg.definePartialInstance(ISessionIndex, { listRecent: async () => ({ items: [] }) });
      reg.definePartialInstance(ILogService, { warn: () => {} });
      reg.define(ISessionPresence, SessionPresenceService);
      reg.define(IWorktreeService, WorktreeService);
    },
  });
  return { service: ix.get(IWorktreeService), dispose: () => disposables.dispose() };
}

async function cancelOnce(base: string, phase: string, round: number): Promise<Round> {
  const root = mkdtempSync(join(base, 'round-'));
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  git(repo, 'add', '--', 'README.md');
  git(repo, 'commit', '-q', '-m', 'add README.md');
  const hook = join(repo, '.git', 'hooks', 'post-checkout');
  writeFileSync(hook, '#!/bin/sh\nsleep 30\n');
  chmodSync(hook, 0o755);

  const startedAt = Date.now();
  let plannedPath: string | undefined;
  let firstOutputAt: number | undefined;
  let addOutput = '';
  const snapshot = (): Snapshot => snapshotOf(repo, () => plannedPath, startedAt);
  const calls: GitCall[] = [];
  const { service, dispose } = serviceFor(join(root, 'home'), recordingProcesses(calls, snapshot, startedAt));
  const controller = new AbortController();
  const outcome: unknown = await service
    .create(
      { cwd: repo, name: 'cancelled', branch: 'cancelled-branch' },
      {
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === 'planned') plannedPath = event.path;
          if (event.type !== 'output') return;
          addOutput += event.text;
          if (firstOutputAt === undefined) {
            firstOutputAt = Date.now() - startedAt;
            controller.abort();
          }
        },
      },
    )
    .then(
      () => 'created',
      (error: unknown) => error,
    );
  const after = snapshot();
  const registered = registeredPaths(repo);
  const leftoverPath = registered.length > 1 ? registered[1] : undefined;
  const manual =
    leftoverPath === undefined
      ? undefined
      : {
          remove: gitOutcome(repo, 'worktree', 'remove', '--force', '--force', leftoverPath),
          prune: gitOutcome(repo, 'worktree', 'prune', '-v'),
          registeredAfterPrune: registeredPaths(repo),
        };
  dispose();
  rmSync(root, { recursive: true, force: true });
  const errorCode =
    typeof outcome === 'object' && outcome !== null && 'code' in outcome ? String(outcome.code) : String(outcome);
  return {
    phase,
    round,
    errorCode,
    ...(firstOutputAt === undefined ? {} : { firstOutputAt }),
    addOutput,
    calls,
    after,
    registered,
    ...(manual === undefined ? {} : { manual }),
  };
}

function startBurners(count: number): ChildProcess[] {
  return Array.from({ length: count }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
}

describe('worktree cancel probe', () => {
  it.skipIf(isWindows)(
    'cancels a running git worktree add many times and reports any registration left behind',
    async () => {
      const base = mkdtempSync(join(tmpdir(), 'worktree-cancel-probe-'));
      const deadline = Date.now() + PROBE_BUDGET_MS;
      const rounds: Round[] = [];
      try {
        for (const phase of PHASES) {
          const burners = startBurners(phase.burners);
          try {
            for (let round = 0; round < phase.rounds && Date.now() < deadline; round++) {
              rounds.push(await cancelOnce(base, phase.name, round));
            }
          } finally {
            for (const burner of burners) burner.kill('SIGKILL');
          }
        }
      } finally {
        rmSync(base, { recursive: true, force: true });
      }

      const leftovers = rounds.filter((round) => round.registered.length > 1);
      const summary = PHASES.map((phase) => {
        const ran = rounds.filter((round) => round.phase === phase.name);
        const killed = ran.filter((round) => round.calls.some((call) => call.kills.some((kill) => kill.signal === 'SIGKILL')));
        const codes = [...new Set(ran.map((round) => round.errorCode))].join(',');
        return `${phase.name}: rounds=${ran.length} leftovers=${ran.filter((round) => round.registered.length > 1).length} sigkill=${killed.length} errors=${codes}`;
      });
      process.stderr.write(`WT-PROBE git=${git(process.cwd(), '--version')} cpus=${availableParallelism()}\n`);
      for (const line of summary) process.stderr.write(`WT-PROBE ${line}\n`);
      for (const round of leftovers) process.stderr.write(`WT-PROBE-LEFTOVER ${JSON.stringify(round)}\n`);
      for (const round of rounds.slice(0, 3)) process.stderr.write(`WT-PROBE-SAMPLE ${JSON.stringify(round)}\n`);

      expect({ summary, leftovers: leftovers.slice(0, 2) }).toEqual({ summary, leftovers: [] });
    },
    PROBE_BUDGET_MS + 60_000,
  );
});
