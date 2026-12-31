import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, constants, createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { EnsureDaemonError } from './shared';

const IPC_KEY_BYTES = 32;
const DAEMON_CMD_ENV = 'KIMI_CODE_WINDOWS_DAEMON_CMD';

const WINDOWS_DAEMON_LAUNCH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$command = [Environment]::GetEnvironmentVariable('${DAEMON_CMD_ENV}')`,
  "if (-not $command) { throw 'Missing daemon command line' }",
  '$environment = [Environment]::GetEnvironmentVariables()',
  "$environment.Remove('SSH_AUTH_SOCK')",
  `$environment.Remove('${DAEMON_CMD_ENV}')`,
  '$entries = [string[]] @($environment.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })',
  '$startup = New-CimInstance -CimClass (Get-CimClass -ClassName Win32_ProcessStartup) -Property @{CreateFlags=16778240; ShowWindow=0; EnvironmentVariables=$entries} -ClientOnly',
  '$result = Invoke-CimMethod -ClassName Win32_Process -Name Create -Arguments @{CommandLine=$command; CurrentDirectory=[Environment]::CurrentDirectory; ProcessStartupInformation=$startup}',
  'if ($result.ReturnValue -ne 0) { throw "kimi server failed to start with CIM error $($result.ReturnValue)" }',
].join('; ');

function daemonLogPath(dataDir: string): string {
  const serverDir = join(dataDir, 'server');
  mkdirSync(serverDir, { recursive: true });
  return join(serverDir, 'ensure-daemon.log');
}

export function openWindowsDaemonLog(dataDir: string): WriteStream | undefined {
  try {
    const stream = createWriteStream(daemonLogPath(dataDir), { mode: 0o600 });
    stream.on('error', () => {});
    return stream;
  } catch {
    return undefined;
  }
}

export function logWindowsDaemonError(dataDir: string, line: string): void {
  try {
    appendFileSync(daemonLogPath(dataDir), line, { mode: 0o600 });
  } catch {}
}

export function closeDaemonLog(stream: WriteStream | undefined): Promise<void> {
  if (!stream || stream.destroyed || stream.closed) return Promise.resolve();
  return new Promise((resolve) => stream.end(() => resolve()));
}

async function readValidKey(keyPath: string): Promise<Buffer | undefined> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const keyStat = await lstat(keyPath).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (keyStat === undefined) return undefined;
    if (keyStat.isSymbolicLink() || !keyStat.isFile()) {
      throw new EnsureDaemonError('ipc_auth_failed', `Invalid Windows IPC key file: ${keyPath}`);
    }
    try {
      const key = await readFile(keyPath);
      if (key.length !== IPC_KEY_BYTES) {
        throw new EnsureDaemonError('ipc_auth_failed', `Invalid Windows IPC key length in ${keyPath}`);
      }
      return key;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code === 'EBUSY' || code === 'EPERM') && attempt < 4) {
        await sleep(20);
        continue;
      }
      throw error;
    }
  }
  return undefined;
}

const LINK_FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EINVAL', 'EISDIR']);

export async function loadWindowsIpcKey(homeDir: string): Promise<Buffer> {
  const serverDir = join(homeDir, 'server');
  await mkdir(serverDir, { recursive: true, mode: 0o700 });
  const dirInfo = await lstat(serverDir);
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    throw new EnsureDaemonError('ipc_auth_failed', `Invalid Windows IPC key directory: ${serverDir}`);
  }

  const keyPath = join(serverDir, 'ipc.key');
  const existing = await readValidKey(keyPath);
  if (existing !== undefined) return existing;

  const tempKeyPath = join(serverDir, `ipc.key.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(tempKeyPath, randomBytes(IPC_KEY_BYTES), { flag: 'wx', mode: 0o600 });
    await link(tempKeyPath, keyPath).catch(async (error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'EEXIST') return;
      if (!LINK_FALLBACK_CODES.has(code)) throw error;
      await copyFile(tempKeyPath, keyPath, constants.COPYFILE_EXCL).catch((copyErr: unknown) => {
        if ((copyErr as NodeJS.ErrnoException).code !== 'EEXIST') throw copyErr;
      });
    });
  } finally {
    await rm(tempKeyPath, { force: true });
  }
  const loaded = await readValidKey(keyPath);
  if (loaded === undefined) throw new Error(`Unable to load Windows IPC key from ${keyPath}`);
  return loaded;
}

export function quoteWindowsArg(value: string): string {
  if (value.length > 0 && !/[\s"]/.test(value)) return value;
  let quoted = '"';
  let backslashes = 0;
  for (const ch of value) {
    if (ch === '\\') {
      backslashes += 1;
    } else if (ch === '"') {
      quoted += `${'\\'.repeat(backslashes * 2 + 1)}"`;
      backslashes = 0;
    } else {
      quoted += `${'\\'.repeat(backslashes)}${ch}`;
      backslashes = 0;
    }
  }
  quoted += `${'\\'.repeat(backslashes * 2)}"`;
  return quoted;
}

export function windowsCommandLine(argv: readonly string[]): string {
  return argv.map(quoteWindowsArg).join(' ');
}

function spawnViaCim(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  const root = env['SystemRoot'] ?? env['windir'] ?? 'C:\\Windows';
  const ps = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    execFile(
      ps,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_DAEMON_LAUNCH_SCRIPT],
      {
        timeout: 10_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
        env: { ...env, [DAEMON_CMD_ENV]: windowsCommandLine(argv) },
      },
      (error, _stdout, stderr) => {
        if (error !== null) {
          reject(new Error(stderr.trim() || error.code?.toString() || 'PowerShell failed'));
          return;
        }
        resolve();
      },
    );
  });
}

function spawnDetachedFallback(argv: readonly string[], env: NodeJS.ProcessEnv): void {
  const cleanEnv = { ...env };
  delete cleanEnv['SSH_AUTH_SOCK'];
  const child = spawn(argv[0]!, argv.slice(1), {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: cleanEnv,
  });
  child.on('error', () => {});
  child.unref();
  if (child.pid === undefined) {
    throw new Error('spawn failed to create process');
  }
}

export async function spawnWindowsDaemon(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  try {
    await spawnViaCim(argv, env);
  } catch (cimError) {
    try {
      spawnDetachedFallback(argv, env);
    } catch {
      throw cimError;
    }
  }
}
