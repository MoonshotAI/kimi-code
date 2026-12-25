import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

import { TIMEOUTS, until } from '@moonshot-ai/testkit/fixtures';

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

const STARTUP_LINE = /^(\S+) .*\[startup\] ([a-z-]+) at=\+(\d+)ms/;
const USABLE_TIMEOUT_MS = 60_000;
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

async function stopDesktop(profile: Profile): Promise<void> {
  const { main } = profileProcessIds(profile);
  if (main !== undefined) {
    signalIfRunning(main, 'SIGTERM');
    try {
      await until('the desktop app to exit', () => !isRunning(main), { timeoutMs: TIMEOUTS.wait, intervalMs: 50 });
    } catch {
      signalIfRunning(main, 'SIGKILL');
    }
  }
  for (const pid of profileProcessIds(profile).all) signalIfRunning(pid, 'SIGKILL');
}

export function launchDesktop(app: string, profile: Profile, env: Readonly<Record<string, string>> = {}): DesktopRun {
  const target = resolveTarget(app);
  const log = join(profile.home, 'logs', 'kimi-code-desktop.log');
  const offset = existsSync(log) ? statSync(log).size : 0;
  const appEnv = { ...target.env, KIMI_CODE_HOME: profile.home, KIMI_DISABLE_TELEMETRY: '1', ...env };
  const args = [...target.args, `--user-data-dir=${profile.userData}`];
  const startedAt = Date.now();
  if (process.platform === 'darwin' && target.bundle !== undefined) {
    const envArgs = Object.entries(appEnv).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
    spawn('/usr/bin/open', ['-n', '-a', target.bundle, ...envArgs, '--args', ...args], { stdio: 'ignore' });
  } else {
    spawn(target.command, [...args, ...KEEP_RENDERING_ARGS], {
      env: { ...process.env, ...appEnv, ELECTRON_RUN_AS_NODE: undefined },
      stdio: 'ignore',
    });
  }
  return {
    startedAt,
    log: () => (existsSync(log) ? readFileSync(log).subarray(offset).toString('utf8') : ''),
    stop: () => stopDesktop(profile),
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
    steps[match[2]!] ??= at - startedAt;
  }
  return steps;
}

export async function measureLaunch(app: string, profile: Profile, env: Readonly<Record<string, string>> = {}): Promise<StartupSteps> {
  const run = launchDesktop(app, profile, env);
  try {
    return await until(
      'ui-usable in the startup log (needs a build that logs it, an unlocked screen and a display that is on)',
      () => {
        const steps = startupSteps(run.log(), run.startedAt);
        return steps['ui-usable'] === undefined ? undefined : steps;
      },
      { timeoutMs: USABLE_TIMEOUT_MS, intervalMs: 25 },
    );
  } finally {
    await run.stop();
  }
}
