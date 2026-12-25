import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { cp, link, mkdir, mkdtemp, open, readdir, realpath, rename, rm, stat, symlink, utimes } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { execFileText, locateWindowsGitBash, ProbeShellNotFoundError, standardWindowsGitRoots, windowsGitExecutablesOnPath } from '@moonshot-ai/agent-core-v2/_base/execEnv/environmentProbe';
import type { WindowsBashRuntimeEnv } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostServices';
import type { EngineHostInfo, EngineLog } from './host';

interface WindowsBashRuntimeOptions {
  readonly platform?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runtimeRoot?: string;
  readonly fileExists?: (path: string) => boolean;
  readonly checkSystemBash?: typeof checkSystemBash;
}

const requiredFiles = [
  'usr\\bin\\bash.exe',
  'usr\\bin\\sh.exe',
  'usr\\bin\\cygpath.exe',
  'usr\\bin\\msys-2.0.dll',
];

function normalizedPath(path: string): string {
  return win32.normalize(path).replace(/[\\/]+$/, '').toLowerCase();
}

function bundledRoot(host: EngineHostInfo, options: WindowsBashRuntimeOptions = {}): string {
  return options.runtimeRoot ?? (host.packaged
    ? win32.join(host.resourcesPath, 'windows-bash')
    : win32.join(host.appPath, 'resources-stage', 'windows-bash'));
}

function runtimeCache(host: EngineHostInfo): string {
  return win32.join(host.userDataPath, 'windows-bash');
}

async function canonicalPath(path: string): Promise<string> {
  return normalizedPath(await realpath(path).catch(() => path));
}

async function sameDirectory(left: string, right: string): Promise<boolean> {
  if (normalizedPath(left) === normalizedPath(right)) return true;
  const [canonicalLeft, canonicalRight] = await Promise.all([canonicalPath(left), canonicalPath(right)]);
  return canonicalLeft === canonicalRight;
}

async function bundledShellName(host: EngineHostInfo, shellPath: string, options?: WindowsBashRuntimeOptions): Promise<string | undefined> {
  const shell = await canonicalPath(shellPath);
  const root = shell.replace(/\\(?:usr\\)?bin\\(?:bash|sh)\.exe$/, '');
  if (root === shell) return undefined;
  if (root === await canonicalPath(bundledRoot(host, options))) return win32.basename(shell);
  const cache = await canonicalPath(runtimeCache(host));
  return /^[a-f0-9]{64}$/.test(win32.relative(cache, root)) ? win32.basename(shell) : undefined;
}

export async function logWindowsBashSelection(host: EngineHostInfo, log: EngineLog, shellPath: string): Promise<void> {
  const override = process.env['KIMI_SHELL_PATH']?.trim();
  const bundled = (await bundledShellName(host, shellPath)) !== undefined;
  const usedOverride = override && (normalizedPath(shellPath) === normalizedPath(override) || (bundled && await bundledShellName(host, override)));
  const source = usedOverride ? 'override' : bundled ? 'fallback' : 'system';
  log.info(`[kimi-desktop] Windows Bash selected bundled=${bundled} source=${source} path="${shellPath}"`);
}

function checkRuntime(root: string, fileExists: (path: string) => boolean): void {
  for (const relative of requiredFiles) {
    if (!fileExists(win32.join(root, relative))) {
      throw new Error(`Windows Bash runtime is incomplete at ${root}: missing ${relative}`);
    }
  }
}

async function checkSystemBash(shell: string, env: NodeJS.ProcessEnv, temp: string): Promise<boolean> {
  const probe = [
    'set -e -o pipefail',
    'find . -maxdepth 0 -print >/dev/null',
    'printf "ok\\nok\\n" | sort -u | sed -n "1p" | awk \'{print}\' | grep -qx ok',
    'mktemp --version >/dev/null',
    'cygpath -aw -C UTF8 /tmp',
  ].join('\n');
  try {
    const { stdout } = await promisify(execFile)(shell, ['--noprofile', '--norc', '-c', probe], {
      env: { ...env, BASH_ENV: '/dev/null' }, windowsHide: true, timeout: 4_000, maxBuffer: 64 * 1024,
    });
    return await sameDirectory(stdout.trim(), temp);
  } catch {
    return false;
  }
}

async function rootForTemp(host: EngineHostInfo, root: string, temp: string): Promise<string> {
  const manifest = await stat(win32.join(root, 'source-manifest.json'), { bigint: true });
  const key = createHash('sha256').update(JSON.stringify([
    root, temp, host.version, String(manifest.ino), String(manifest.ctimeNs),
  ])).digest('hex');
  const cache = runtimeCache(host);
  const destination = win32.join(cache, key);
  if (existsSync(destination)) {
    const now = new Date();
    await utimes(destination, now, now).catch(() => {});
    return destination;
  }
  await mkdir(cache, { recursive: true });
  const staging = await mkdtemp(win32.join(cache, '.prepare-'));
  try {
    const sharedDirectories = new Set([win32.join(root, 'usr', 'share'), win32.join(root, 'usr', 'lib')]);
    await cp(root, staging, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      filter: async (from, to) => {
        if (!sharedDirectories.has(from)) return true;
        try {
          await symlink(from, to, 'junction');
        } catch {
          return true;
        }
        return false;
      },
    });
    try {
      await rename(staging, destination);
    } catch (error) {
      if (!existsSync(destination)) throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return destination;
}

let cacheCleanup: Promise<void> | undefined;

export function pruneUnusedWindowsBashRuntimes(host: EngineHostInfo, shellPath: string): Promise<void> {
  if (!host.packaged || !host.singleInstance) return Promise.resolve();
  return cacheCleanup ??= canonicalPath(shellPath).then(shell => pruneRuntimeCache(host, shell));
}

async function pruneRuntimeCache(host: EngineHostInfo, shell: string): Promise<void> {
  const cache = runtimeCache(host);
  const guard = win32.join(cache, '.prune-msys.dll');
  await rm(guard, { force: true }).catch(() => {});
  const oldest = Date.now() - 7 * 24 * 60 * 60 * 1_000;
  for (const entry of await readdir(cache, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !/^(?:\.retired-)?[a-f0-9]{64}$/.test(entry.name)) continue;
    const dir = win32.join(cache, entry.name);
    if (shell.startsWith((await canonicalPath(dir)) + '\\')) continue;
    try {
      if (entry.name.startsWith('.retired-')) {
        await rm(dir, { recursive: true, force: true });
        continue;
      }
      if ((await stat(dir)).mtimeMs > oldest || !existsSync(win32.join(dir, 'source-manifest.json'))) continue;
      const retired = win32.join(cache, '.retired-' + entry.name);
      await link(win32.join(dir, 'usr', 'bin', 'msys-2.0.dll'), guard);
      try {
        const dll = await open(guard, 'r+');
        try {
          await rename(dir, retired);
        } finally {
          await dll.close();
        }
      } finally {
        await rm(guard);
      }
      await rm(retired, { recursive: true, force: true });
    } catch { continue; }
  }
}

export async function resolveWindowsBashEnv(host: EngineHostInfo, options: WindowsBashRuntimeOptions = {}): Promise<WindowsBashRuntimeEnv | undefined> {
  if ((options.platform ?? process.platform) !== 'win32') return undefined;
  const env = options.env ?? process.env;
  const shellKey = Object.keys(env).find((name) => name.toUpperCase() === 'KIMI_SHELL_PATH');
  const override = shellKey && env[shellKey]?.trim();
  const shellName = override ? await bundledShellName(host, override, options) : undefined;
  const fileExists = options.fileExists ?? existsSync;
  if (!shellName && override && fileExists(override)) return { KIMI_SHELL_PATH: override };
  const pathKey = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const standardTemp = win32.join(userInfo().homedir, 'AppData', 'Local', 'Temp');
  const temp = win32.resolve(env['TMP'] || env['TEMP'] || env['USERPROFILE'] || env['SystemRoot'] || standardTemp);
  const redirected = !await sameDirectory(temp, win32.resolve(standardTemp));
  if (!shellName && !redirected) {
    try {
      const shellPath = await locateWindowsGitBash({
        env: { ...env, PATH: env[pathKey] },
        isFile: async path => fileExists(path),
        execFileText,
      }, shell => (options.checkSystemBash ?? checkSystemBash)(shell, env, temp));
      return { KIMI_SHELL_PATH: shellPath };
    } catch (error) {
      if (!(error instanceof ProbeShellNotFoundError)) throw error;
    }
  }
  const root = bundledRoot(host, options);
  checkRuntime(root, fileExists);
  const runtimeRoot = redirected ? await rootForTemp(host, root, temp) : root;
  if (runtimeRoot !== root) checkRuntime(runtimeRoot, fileExists);
  const binDir = win32.join(runtimeRoot, 'usr', 'bin');
  const entries = env[pathKey]?.split(';').filter(Boolean) ?? [];
  if (!windowsGitExecutablesOnPath(env[pathKey]).some(fileExists)) {
    const gitCmd = standardWindowsGitRoots(env).map(dir => win32.join(dir, 'cmd'))
      .find(dir => fileExists(win32.join(dir, 'git.exe')));
    if (gitCmd) entries.push(gitCmd);
  }
  const normalizedBin = normalizedPath(binDir);
  const bundled = (entry: string) => normalizedPath(entry) === normalizedBin;
  const runtime = {
    KIMI_SHELL_PATH: win32.join(binDir, shellName ?? 'bash.exe'),
    [pathKey]: [entries.find(bundled) ?? binDir, ...entries.filter(entry => !bundled(entry))].join(';'),
  };
  const home = env['HOMEDRIVE'] && env['HOMEPATH']
    ? win32.join(env['HOMEDRIVE'], env['HOMEPATH'])
    : env['USERPROFILE'];
  if (!env['HOME'] && home) runtime['HOME'] = home;
  return runtime;
}
