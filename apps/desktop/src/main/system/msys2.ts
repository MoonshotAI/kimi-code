import { app } from 'electron';
import { spawn } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Msys2InstallResult, Msys2Status } from '../../shared/msys2';

export const MSYS2_BASH_CANDIDATES = ['C:\\msys64\\usr\\bin\\bash.exe'];
export const MSYS2_PROMPT_MARKER = 'msys2-prompted';

export interface Msys2Deps {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly markerPath: string;
  readonly isFile: (path: string) => Promise<boolean>;
  readonly writeMarker: () => Promise<void>;
  readonly run: (command: string, args: readonly string[]) => Promise<number | null>;
}

function run(command: string, args: readonly string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {
      resolve(null);
    });
    child.on('close', (code) => {
      resolve(code);
    });
  });
}

export function createMsys2Deps(): Msys2Deps {
  const markerPath = join(app.getPath('userData'), MSYS2_PROMPT_MARKER);
  return {
    platform: process.platform,
    env: process.env,
    markerPath,
    isFile: async (path) => {
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    writeMarker: async () => {
      await mkdir(dirname(markerPath), { recursive: true });
      await writeFile(markerPath, new Date().toISOString(), 'utf8');
    },
    run,
  };
}

export async function detectMsys2Bash(deps: Msys2Deps): Promise<string | undefined> {
  const override = deps.env['KIMI_SHELL_PATH']?.trim();
  if (override !== undefined && override.length > 0 && /msys64/i.test(override)) {
    if (await deps.isFile(override)) return override;
  }
  for (const candidate of MSYS2_BASH_CANDIDATES) {
    if (await deps.isFile(candidate)) return candidate;
  }
  return undefined;
}

export async function getMsys2Status(deps: Msys2Deps): Promise<Msys2Status> {
  if (deps.platform !== 'win32') {
    return { shouldPrompt: false, installed: false };
  }
  if ((deps.env['KIMI_SHELL_PATH'] ?? '').trim().length > 0) {
    return { shouldPrompt: false, installed: false };
  }
  if (await deps.isFile(deps.markerPath)) {
    return { shouldPrompt: false, installed: false };
  }
  const bashPath = await detectMsys2Bash(deps);
  if (bashPath !== undefined) {
    return { shouldPrompt: false, installed: true, bashPath };
  }
  return { shouldPrompt: true, installed: false };
}

export async function installMsys2(deps: Msys2Deps): Promise<Msys2InstallResult> {
  const exitCode = await deps.run('winget', [
    'install',
    'MSYS2.MSYS2',
    '--accept-package-agreements',
    '--accept-source-agreements',
    '--disable-interactivity',
  ]);
  if (exitCode === null) return { ok: false, error: 'winget-not-found' };
  if (exitCode !== 0) return { ok: false, error: 'winget-failed' };
  for (const candidate of MSYS2_BASH_CANDIDATES) {
    if (await deps.isFile(candidate)) return { ok: true, bashPath: candidate };
  }
  return { ok: false, error: 'bash-not-found' };
}

export async function setUserShellPath(deps: Msys2Deps, bashPath: string): Promise<boolean> {
  return (await deps.run('setx', ['KIMI_SHELL_PATH', bashPath])) === 0;
}

export async function skipMsys2Prompt(deps: Msys2Deps): Promise<void> {
  await deps.writeMarker();
}
