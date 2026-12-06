import { readFileSync } from 'node:fs';

import type { ClipboardModule } from './clipboard-native';

export type RunCommandOptions = { timeoutMs?: number; env?: NodeJS.ProcessEnv };
export type RunCommand = (
  command: string,
  args: string[],
  options?: RunCommandOptions,
) => { stdout: Buffer; ok: boolean };

/** Timer handle shape shared with `RenderTimerHandle` (`#/utils/render-clock`). */
export interface CommandTimerHandle {
  unref?(): void;
}

/** Timer seam of `runCommandAsync`; structurally satisfied by `RenderClock` and
 *  `createFakeClock()`, so a test can drive the timeout without wall-clock waits. */
export interface CommandTimers {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): CommandTimerHandle;
  clearTimeout(handle: CommandTimerHandle): void;
}

export const SYSTEM_COMMAND_TIMERS: CommandTimers = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/** The slice of a spawned child `runCommandAsync` drives, so a test can supply
 *  one without a real subprocess. */
export interface CommandChild {
  onStdoutData(listener: (chunk: Buffer) => void): void;
  onError(listener: () => void): void;
  onClose(listener: (code: number | null) => void): void;
  kill(): void;
}

export interface CommandSpawnOptions {
  readonly env?: NodeJS.ProcessEnv;
}

export type CommandSpawn = (
  command: string,
  args: string[],
  options: CommandSpawnOptions,
) => CommandChild;

export const SYSTEM_COMMAND_SPAWN: CommandSpawn = (command, args, options) => {
  let child: Bun.Subprocess<'ignore', 'pipe', 'ignore'>;
  try {
    child = Bun.spawn({
      cmd: [command, ...args],
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      windowsHide: true,
      ...(options.env === undefined ? {} : { env: options.env }),
    });
  } catch {
    return {
      onStdoutData: () => {},
      onError: (listener) => queueMicrotask(() => listener()),
      onClose: () => {},
      kill: () => {},
    };
  }
  return {
    onStdoutData: (listener) => {
      const reader = child.stdout.getReader();
      const pump = async (): Promise<void> => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          if (value !== undefined) listener(Buffer.from(value));
        }
      };
      void pump().catch(() => {});
    },
    onError: () => {},
    onClose: (listener) => {
      void child.exited.then((code) => listener(code)).catch(() => listener(null));
    },
    kill: () => {
      try {
        child.kill();
      } catch {
        // already gone
      }
    },
  };
};

export interface RunCommandAsyncOptions extends RunCommandOptions {
  readonly timers?: CommandTimers;
  readonly spawn?: CommandSpawn;
}

export type RunCommandAsync = (
  command: string,
  args: string[],
  options?: RunCommandAsyncOptions,
) => Promise<{ stdout: Buffer; ok: boolean }>;

export const SUPPORTED_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export const DEFAULT_LIST_TIMEOUT_MS = 1000;
export const DEFAULT_MAX_BUFFER_BYTES = 50 * 1024 * 1024;

export function baseMimeType(raw: string): string {
  return raw.split(';')[0]?.trim().toLowerCase() ?? raw.toLowerCase();
}

export function isSupportedImageMimeType(mime: string): boolean {
  const base = baseMimeType(mime);
  return (SUPPORTED_IMAGE_MIME_TYPES as readonly string[]).includes(base);
}

export function parseTargetList(output: Buffer): string[] {
  return output
    .toString('utf-8')
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

export function runCommand(
  command: string,
  args: string[],
  options?: RunCommandOptions,
): { stdout: Buffer; ok: boolean } {
  try {
    const result = Bun.spawnSync({
      cmd: [command, ...args],
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      timeout: options?.timeoutMs ?? DEFAULT_LIST_TIMEOUT_MS,
      maxBuffer: DEFAULT_MAX_BUFFER_BYTES,
      windowsHide: true,
      ...(options?.env === undefined ? {} : { env: options.env }),
    });
    if (result.exitCode !== 0) {
      return { ok: false, stdout: Buffer.alloc(0) };
    }
    const stdout = Buffer.from(result.stdout);
    if (stdout.length > DEFAULT_MAX_BUFFER_BYTES) {
      return { ok: false, stdout: Buffer.alloc(0) };
    }
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: Buffer.alloc(0) };
  }
}

export function runCommandAsync(
  command: string,
  args: string[],
  options?: RunCommandAsyncOptions,
): Promise<{ stdout: Buffer; ok: boolean }> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_LIST_TIMEOUT_MS;
  const timers = options?.timers ?? SYSTEM_COMMAND_TIMERS;
  const spawnChild = options?.spawn ?? SYSTEM_COMMAND_SPAWN;
  return new Promise((resolve) => {
    let child: CommandChild;
    try {
      child = spawnChild(command, args, { env: options?.env });
    } catch {
      resolve({ ok: false, stdout: Buffer.alloc(0) });
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    let timer: CommandTimerHandle | undefined;

    const claim = (): boolean => {
      if (settled) return false;
      settled = true;
      if (timer !== undefined) timers.clearTimeout(timer);
      return true;
    };

    timer = timers.setTimeout(() => {
      child.kill();
      if (claim()) resolve({ ok: false, stdout: Buffer.alloc(0) });
    }, timeoutMs);

    child.onStdoutData((chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > DEFAULT_MAX_BUFFER_BYTES) {
        child.kill();
        if (claim()) resolve({ ok: false, stdout: Buffer.alloc(0) });
        return;
      }
      chunks.push(chunk);
    });

    child.onError(() => {
      if (claim()) resolve({ ok: false, stdout: Buffer.alloc(0) });
    });

    child.onClose((code) => {
      if (code !== 0) {
        if (claim()) resolve({ ok: false, stdout: Buffer.alloc(0) });
        return;
      }
      if (claim()) resolve({ ok: true, stdout: Buffer.concat(chunks) });
    });
  });
}

export function isWaylandSession(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env['WAYLAND_DISPLAY']) || env['XDG_SESSION_TYPE'] === 'wayland';
}

export function isWSL(env: NodeJS.ProcessEnv): boolean {
  if (env['WSL_DISTRO_NAME'] !== undefined || env['WSLENV'] !== undefined) return true;
  try {
    return /microsoft|wsl/i.test(readFileSync('/proc/version', 'utf-8'));
  } catch {
    return false;
  }
}

export function isFileLikeNativeFormat(format: string): boolean {
  const f = format.toLowerCase();
  const base = baseMimeType(format);
  return (
    f.includes('file-url') ||
    f.includes('file url') ||
    f.includes('nsfilenames') ||
    f.includes('com.apple.finder') ||
    f.includes('cf_hdrop') ||
    f.includes('filename') ||
    base === 'text/uri-list' ||
    base === 'public.url'
  );
}

export function safeAvailableFormats(clip: ClipboardModule | null): string[] {
  if (clip?.availableFormats === undefined) return [];
  try {
    return clip.availableFormats();
  } catch {
    return [];
  }
}
