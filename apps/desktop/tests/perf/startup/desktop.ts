import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { until } from '@moonshot-ai/testkit/fixtures';

export interface Profile {
  readonly home: string;
  readonly userData: string;
  readonly projects: string;
}

export interface DesktopRun {
  readonly startedAt: number;
  log(): string;
  stop(): Promise<void>;
}

export type StartupSteps = Readonly<Record<string, number>>;

const STARTUP_LINE = /^(\S+) .*\[startup\] ([a-z-]+) at=\+(\d+)ms(?: painted=(\d+))?/;
const NOT_FOR_USERS = {
  CI: undefined,
  GITHUB_ACTIONS: undefined,
  ELECTRON_RUN_AS_NODE: undefined,
  KIMI_CODE_WATCH: undefined,
  KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined,
  KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: undefined,
  KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: undefined,
};
const USABLE_TIMEOUT_MS = 60_000;
const QUIT_MS = 20_000;
const ABNORMAL_EXIT = 'ended abnormally';
const KEEP_RENDERING_ARGS = [
  '--disable-features=CalculateNativeWinOcclusion',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

interface Target {
  readonly bundle?: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export function profileAt(root: string): Profile {
  return { home: join(root, 'kimi-code-home'), userData: join(root, 'user-data'), projects: join(root, 'projects') };
}

export function leakedEnvironment(profile: Profile): string[] {
  const { main } = profileProcessIds(profile);
  if (main === undefined) throw new Error('The desktop app is not running');
  const command = execFileSync('/bin/ps', ['eww', '-p', String(main), '-o', 'command='], { encoding: 'utf8' });
  if (!command.includes(`KIMI_CODE_HOME=${profile.home}`)) throw new Error('The desktop app environment is not readable');
  return Object.keys(NOT_FOR_USERS).filter((name) => command.includes(` ${name}=`));
}

export function unindexedChanges(profile: Profile): number {
  const marks = join(profile.home, 'sessions', '.index-dirty');
  return existsSync(marks) ? readdirSync(marks).length : 0;
}

function quitRequest(profile: Profile): string {
  return join(profile.userData, 'perf-quit');
}

function resolveTarget(app: string): Target {
  const target = resolve(app);
  if (!existsSync(target)) throw new Error(`Desktop app not found: ${target}`);
  if (statSync(target).isFile()) return { command: target, args: [], env: {} };
  if (target.endsWith('.app')) {
    const binaries = join(target, 'Contents', 'MacOS');
    const [name] = readdirSync(binaries);
    if (name === undefined) throw new Error(`No executable in ${binaries}`);
    return { bundle: target, command: join(binaries, name), args: [], env: {} };
  }
  const electron = createRequire(join(target, 'package.json'))('electron') as string;
  const bundle = resolve(electron, '../../..');
  return {
    ...(bundle.endsWith('.app') ? { bundle } : {}),
    command: electron,
    args: [target],
    env: { KIMI_DESKTOP_E2E: '1' },
  };
}

function profileProcessIds(profile: Profile): { main?: number; all: number[] } {
  const lines = execFileSync('/bin/ps', ['-axwwo', 'pid=,command='], { encoding: 'utf8' }).split('\n');
  const owned = lines.filter((line) =>
    (line.includes(profile.userData) || line.includes(profile.home)) && !line.includes('/usr/bin/open'));
  const pidOf = (line: string): number => Number(line.trim().split(/\s+/, 1)[0]);
  const main = owned.find((line) => line.includes(`--user-data-dir=${profile.userData}`) && !line.includes('--type='));
  return { ...(main === undefined ? {} : { main: pidOf(main) }), all: owned.map(pidOf) };
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalIfRunning(pid: number, name: NodeJS.Signals): void {
  if (isRunning(pid)) process.kill(pid, name);
}

function mainProcessId(profile: Profile, spawned: number | undefined): number | undefined {
  return process.platform === 'win32' ? spawned : profileProcessIds(profile).main;
}

async function stopDesktop(profile: Profile, spawned: number | undefined): Promise<void> {
  const main = mainProcessId(profile, spawned);
  if (main === undefined || !isRunning(main)) throw new Error('The desktop app exited before the harness asked it to quit');
  writeFileSync(quitRequest(profile), '');
  try {
    await until('the desktop app to quit by itself', () => !isRunning(main), { timeoutMs: QUIT_MS, intervalMs: 50 });
  } finally {
    rmSync(quitRequest(profile), { force: true });
    if (process.platform === 'win32') {
      if (isRunning(main)) spawnSync('taskkill', ['/PID', String(main), '/T', '/F'], { stdio: 'ignore' });
    } else {
      for (const pid of profileProcessIds(profile).all) signalIfRunning(pid, 'SIGKILL');
    }
  }
}

export function launchDesktop(
  app: string,
  profile: Profile,
  env: Readonly<Record<string, string>> = {},
  extraArgs: readonly string[] = [],
): DesktopRun {
  const target = resolveTarget(app);
  const log = join(profile.home, 'logs', 'kimi-code-desktop.log');
  const offset = existsSync(log) ? statSync(log).size : 0;
  const appEnv = { ...target.env, KIMI_CODE_HOME: profile.home, KIMI_DISABLE_TELEMETRY: '1', KIMI_PERF_QUIT_FILE: quitRequest(profile), ...env };
  const childEnv = { ...process.env, ...NOT_FOR_USERS, ...appEnv };
  const args = [...target.args, `--user-data-dir=${profile.userData}`, ...extraArgs];
  let pid: number | undefined;
  const startedAt = Date.now();
  if (process.platform === 'darwin' && target.bundle !== undefined) {
    const envArgs = Object.entries(appEnv).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
    spawn('/usr/bin/open', ['-n', '-a', target.bundle, ...envArgs, '--args', ...args], { env: childEnv, stdio: 'ignore' });
  } else {
    ({ pid } = spawn(target.command, [...args, ...KEEP_RENDERING_ARGS], {
      env: childEnv,
      stdio: 'ignore',
    }));
  }
  return {
    startedAt,
    log: () => (existsSync(log) ? readFileSync(log).subarray(offset).toString('utf8') : ''),
    stop: () => stopDesktop(profile, pid),
  };
}

export function startupSteps(log: string, startedAt: number): StartupSteps {
  const steps: Record<string, number> = {};
  for (const line of log.split('\n')) {
    const match = STARTUP_LINE.exec(line);
    if (match === null) continue;
    const at = Date.parse(match[1]!);
    if (Number.isNaN(at)) continue;
    steps['process-start'] ??= at - Number(match[3]) - startedAt;
    steps[match[2]!] ??= (match[4] === undefined ? at : Number(match[4])) - startedAt;
  }
  return steps;
}

export interface LaunchOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly args?: readonly string[];
  readonly lingerMs?: number;
  readonly onVisible?: () => void;
}

export interface MeasuredLaunch {
  readonly startedAt: number;
  readonly steps: StartupSteps;
  readonly log: string;
}

export async function recordLaunch(app: string, profile: Profile, options: LaunchOptions = {}): Promise<MeasuredLaunch> {
  const run = launchDesktop(app, profile, options.env, options.args);
  try {
    const steps = await until(
      'session-visible and ui-usable in the startup log (needs a build that logs them, an unlocked screen and a display that is on)',
      () => {
        const seen = startupSteps(run.log(), run.startedAt);
        return seen['ui-usable'] === undefined || seen['session-visible'] === undefined ? undefined : seen;
      },
      { timeoutMs: USABLE_TIMEOUT_MS, intervalMs: 25 },
    );
    options.onVisible?.();
    if (options.lingerMs !== undefined) await sleep(options.lingerMs);
    const log = run.log();
    if (log.includes(ABNORMAL_EXIT)) throw new Error('The launch before this one did not exit cleanly, so this sample is not a normal start');
    return { startedAt: run.startedAt, steps, log };
  } finally {
    await run.stop();
  }
}

export async function measureLaunch(app: string, profile: Profile, env: Readonly<Record<string, string>> = {}): Promise<StartupSteps> {
  return (await recordLaunch(app, profile, { env })).steps;
}
