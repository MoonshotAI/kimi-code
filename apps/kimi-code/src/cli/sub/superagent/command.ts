import { setTimeout as sleep } from 'node:timers/promises';

import { t } from '#/i18n';
import { getDataDir } from '#/utils/paths';

import { pidAlive } from '../web/ensure-daemon';
import { signalPid } from '../web/legacy-kill';
import { tryResolveServerToken } from '../web/shared';
import {
  SUPERAGENT_UNAVAILABLE,
  SuperAgentApiError,
  createSuperAgentApi,
  listSuperAgentServers,
  probeSuperAgentServer,
  reachableOrigin,
  resolveSuperAgentToken,
  type SuperAgentApi,
  type SuperAgentServer,
  type SuperAgentStatus,
} from './client';
import {
  SUPERAGENT_ENV,
  createDaemonRuntime,
  waitForSuperAgent,
  type DaemonRecord,
  type DaemonRuntime,
} from './daemon';

const LOG_TAIL_LINES = 20;
const SETUP_WAITING_EXIT = 3;

export function applySuperAgentServerEnv(env: NodeJS.ProcessEnv): void {
  env[SUPERAGENT_ENV] = '1';
}

export interface SuperAgentCommandDeps {
  readonly homeDir: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdout: Pick<NodeJS.WriteStream, 'write'>;
  readonly stderr: Pick<NodeJS.WriteStream, 'write'>;
  readonly listServers: (homeDir: string) => Promise<readonly SuperAgentServer[]>;
  readonly resolveToken: (homeDir: string) => string;
  readonly tryResolveToken: (homeDir: string) => string | undefined;
  readonly connect: (origin: string, token: string) => SuperAgentApi;
  readonly startForeground: (port: number) => Promise<void>;
  readonly daemon: DaemonRuntime;
  readonly sleep: (ms: number) => Promise<void>;
  readonly pidAlive: (pid: number) => boolean;
  readonly signalPid: (pid: number, signal: NodeJS.Signals) => boolean;
  readonly pollIntervalMs: number;
  readonly startTimeoutMs: number;
  readonly stopTimeoutMs: number;
}

export interface StartOptions {
  readonly daemon: boolean;
  readonly port: number;
}

export interface StopOptions {
  readonly server: boolean;
}

export interface LogsOptions {
  readonly lines: number;
}

export function defaultSuperAgentDeps(): SuperAgentCommandDeps {
  const homeDir = getDataDir();
  return {
    homeDir,
    cwd: process.cwd(),
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    listServers: listSuperAgentServers,
    resolveToken: resolveSuperAgentToken,
    tryResolveToken: tryResolveServerToken,
    connect: createSuperAgentApi,
    startForeground: async (port) => {
      applySuperAgentServerEnv(process.env);
      const { handleWebCommand } = await import('../web/run');
      await handleWebCommand({ port: String(port), open: false, headless: true });
    },
    daemon: createDaemonRuntime(homeDir),
    sleep: (ms) => sleep(ms),
    pidAlive,
    signalPid,
    pollIntervalMs: 200,
    startTimeoutMs: 45_000,
    stopTimeoutMs: 10_000,
  };
}

export async function handleStart(
  options: StartOptions,
  deps: SuperAgentCommandDeps,
): Promise<number> {
  const { server: live } = await liveSuperAgentServer(deps);
  if (live !== undefined) return reportLiveServer(live, deps);

  if (!options.daemon) {
    deps.stdout.write(`${t('tui.superagent.startTitle')}\n`);
    await deps.startForeground(options.port);
    return 0;
  }

  const release = await deps.daemon.lock();
  try {
    const { server: raced } = await liveSuperAgentServer(deps);
    if (raced !== undefined) return await reportLiveServer(raced, deps);
    return await startDaemon(options.port, deps);
  } finally {
    await release();
  }
}

export async function handleStatus(deps: SuperAgentCommandDeps): Promise<number> {
  const { server: live, candidates } = await liveSuperAgentServer(deps);
  if (live === undefined) {
    deps.stderr.write(`${candidates === 0 ? t('tui.superagent.noServer') : t('tui.superagent.noSuperAgentHost')}\n`);
    return 1;
  }
  try {
    const token = deps.resolveToken(deps.homeDir);
    const status = await deps.connect(live.origin, token).status();
    deps.stdout.write(`${formatStatus(live.origin, live.pid, status)}\n`);
    return status.setup.ready ? 0 : SETUP_WAITING_EXIT;
  } catch (error) {
    deps.stderr.write(`${formatError(error)}\n`);
    return 1;
  }
}

export async function handleStop(
  options: StopOptions,
  deps: SuperAgentCommandDeps,
): Promise<number> {
  const { server: live, candidates } = await liveSuperAgentServer(deps);
  if (live === undefined) {
    deps.stderr.write(`${candidates === 0 ? t('tui.superagent.noServer') : t('tui.superagent.noSuperAgentHost')}\n`);
    return 1;
  }

  let api: SuperAgentApi;
  try {
    api = deps.connect(live.origin, deps.resolveToken(deps.homeDir));
    await api.pause();
  } catch (error) {
    deps.stderr.write(`${formatError(error)}\n`);
    return 1;
  }
  deps.stdout.write(`${t('tui.superagent.paused')}\n`);
  if (!options.server) return 0;
  return stopDetachedServer(live, api, deps);
}

export async function handleLogs(
  options: LogsOptions,
  deps: SuperAgentCommandDeps,
): Promise<number> {
  const text = await deps.daemon.tailLog(options.lines);
  if (text === undefined) {
    deps.stderr.write(`${t('cli.superagent.logsMissing', { path: deps.daemon.logPath })}\n`);
    return 1;
  }
  if (text.length > 0) {
    deps.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  }
  return 0;
}

async function liveSuperAgentServer(
  deps: SuperAgentCommandDeps,
): Promise<{ readonly server: SuperAgentServer | undefined; readonly candidates: number }> {
  const servers = await deps.listServers(deps.homeDir);
  if (servers.length === 0) return { server: undefined, candidates: 0 };
  const token = deps.tryResolveToken(deps.homeDir);
  if (token === undefined) return { server: servers.at(-1), candidates: servers.length };
  for (let index = servers.length - 1; index >= 0; index -= 1) {
    const server = servers[index];
    if (server === undefined) continue;
    if (await probeSuperAgentServer(server, token)) {
      return { server, candidates: servers.length };
    }
  }
  return { server: undefined, candidates: servers.length };
}

async function reportLiveServer(
  server: SuperAgentServer,
  deps: SuperAgentCommandDeps,
): Promise<number> {
  deps.stdout.write(`${t('tui.superagent.alreadyRunning', { origin: server.origin })}\n`);
  try {
    const token = deps.resolveToken(deps.homeDir);
    const status = await deps.connect(server.origin, token).status();
    deps.stdout.write(`${formatStatus(server.origin, server.pid, status)}\n`);
    return status.setup.ready ? 0 : SETUP_WAITING_EXIT;
  } catch (error) {
    deps.stderr.write(`${formatError(error)}\n`);
    return 1;
  }
}

async function startDaemon(port: number, deps: SuperAgentCommandDeps): Promise<number> {
  const pid = deps.daemon.spawn(port, deps.cwd, deps.env);
  const logPath = deps.daemon.logPath;
  if (pid === undefined) {
    deps.stderr.write(`${t('cli.ensureDaemon.spawnFailed', { path: logPath })}\n`);
    return 1;
  }

  const requestedOrigin = reachableOrigin('127.0.0.1', port);
  if (requestedOrigin === undefined) {
    deps.stderr.write('superagent_origin_rejected\n');
    return 1;
  }
  await deps.daemon.writeRecord({ pid, origin: requestedOrigin, startedAt: Date.now() });
  deps.stdout.write(`${t('cli.superagent.waiting', { origin: requestedOrigin })}\n`);

  try {
    const started = await waitForSuperAgent({
      homeDir: deps.homeDir,
      pid,
      logPath,
      timeoutMs: deps.startTimeoutMs,
      intervalMs: deps.pollIntervalMs,
      listServers: deps.listServers,
      resolveToken: deps.tryResolveToken,
      connect: deps.connect,
      sleep: deps.sleep,
    });
    await deps.daemon.writeRecord({ pid, origin: started.origin, startedAt: Date.now() });
    deps.stdout.write(`${t('cli.superagent.daemonStarted', { pid, origin: started.origin })}\n`);
    deps.stdout.write(`${t('cli.superagent.daemonLog', { path: logPath })}\n`);
    deps.stdout.write(`${formatStatus(started.origin, pid, started.status)}\n`);
    return started.status.setup.ready ? 0 : SETUP_WAITING_EXIT;
  } catch (error) {
    deps.stderr.write(`${formatError(error)}\n`);
    const tail = await deps.daemon.tailLog(LOG_TAIL_LINES);
    if (tail !== undefined && tail.length > 0) {
      deps.stderr.write(`${t('cli.superagent.daemonLogTail', { count: LOG_TAIL_LINES })}\n`);
      deps.stderr.write(tail.endsWith('\n') ? tail : `${tail}\n`);
    }
    return 1;
  }
}

async function stopDetachedServer(
  live: SuperAgentServer,
  api: SuperAgentApi,
  deps: SuperAgentCommandDeps,
): Promise<number> {
  const record: DaemonRecord | undefined = await deps.daemon.readRecord();
  if (record === undefined || record.pid !== live.pid || !deps.pidAlive(record.pid)) {
    deps.stdout.write(`${t('cli.superagent.serverNotManaged')}\n`);
    return 0;
  }

  await api.shutdown().catch(() => {});
  if (!(await waitForExit(record.pid, deps))) {
    deps.signalPid(record.pid, 'SIGTERM');
  }
  if (await waitForExit(record.pid, deps)) {
    await deps.daemon.clearRecord();
    deps.stdout.write(`${t('cli.superagent.serverStopped', { pid: record.pid })}\n`);
    return 0;
  }
  deps.stderr.write(`${t('cli.superagent.serverStopTimeout', { pid: record.pid })}\n`);
  return 1;
}

async function waitForExit(pid: number, deps: SuperAgentCommandDeps): Promise<boolean> {
  const deadline = Date.now() + deps.stopTimeoutMs;
  for (;;) {
    if (!deps.pidAlive(pid)) return true;
    if (Date.now() >= deadline) return !deps.pidAlive(pid);
    await deps.sleep(deps.pollIntervalMs);
  }
}

function formatStatus(origin: string, pid: number, status: SuperAgentStatus): string {
  const state = status.paused ? t('tui.superagent.statePaused') : t('tui.superagent.stateRunning');
  const health = status.health.ok
    ? t('tui.superagent.panel.healthOk')
    : t('tui.superagent.panel.healthErrors', { count: status.health.errors });
  const lines = [
    t('tui.superagent.statusTitle'),
    t('cli.superagent.statusEndpoint', { origin, pid }),
    t('tui.superagent.statusWorkspace', { workspace: status.workspace_id }),
    status.started
      ? t('cli.superagent.statusRuntimeStarted')
      : t('cli.superagent.statusRuntimeStopped'),
    t('tui.superagent.statusState', { state }),
    t('tui.superagent.statusAcceptMode', { mode: status.accept_mode }),
    t('cli.superagent.statusCounts', {
      open: status.tickets.open,
      idle: status.tickets.idle,
      working: status.tickets.working,
      review: status.tickets.review,
      attention: status.tickets.attention,
      ended: status.tickets.ended,
    }),
    t('cli.superagent.statusPolicy', {
      version: status.policy_version,
      evaluations: status.evaluations,
      effects: status.effects,
      sources: status.sources,
    }),
    t('tui.superagent.statusHealth', { health }),
    t('cli.superagent.statusUpdated', {
      seq: status.last_event_seq,
      time: new Date(status.updated_at).toISOString(),
    }),
  ];
  if (status.last_error !== undefined) {
    lines.push(t('cli.superagent.statusLastError', { error: status.last_error }));
  }
  if (!status.setup.ready) {
    lines.push(
      t('cli.superagent.statusSetupWaiting', { count: String(status.setup.problems.length) }),
    );
    for (const problem of status.setup.problems) {
      lines.push(
        t('cli.superagent.statusSetupProblem', {
          code: problem.code,
          detail: problem.detail,
          setting: problem.setting,
        }),
      );
    }
  }
  return lines.join('\n');
}

function formatError(error: unknown): string {
  if (error instanceof SuperAgentApiError) {
    const line = t('tui.superagent.apiError', {
      code: error.code,
      message: error.message,
    });
    return error.code === SUPERAGENT_UNAVAILABLE
      ? `${line}\n${t('tui.superagent.startHint')}`
      : line;
  }
  return error instanceof Error ? error.message : String(error);
}
