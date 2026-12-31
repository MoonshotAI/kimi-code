import {
  appendFile,
  type FileHandle,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { basename, dirname, join, resolve } from 'pathe';
import { open as openZip } from 'yauzl';

import { Disposable, DisposableStore, type IDisposable } from '#/_base/di/lifecycle';
import {
  createServices,
  type ServiceRegistration,
  type TestInstantiationService,
} from '#/_base/di/test';
import { LifecycleScope } from '#/app/scopes';
import { type IAgentScopeHandle, type ISessionScopeHandle } from '#/_base/di/scope';
import type { ServiceIdentifier, ServicesAccessor } from '#/_base/di/instantiation';
import { ILogService, type ILogService as LogService } from '#/_base/log/log';
import { IWireService } from '#/wire/wire';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { openZipSource, type ZipSource } from '#/features/sessionExport/file-source';
import {
  type ExportSessionManifest,
  ISessionExportService,
} from '#/features/sessionExport/sessionExport';
import {
  exportSessionDirectory,
  SessionExportService,
} from '#/features/sessionExport/sessionExportService';
import { writeExportZip } from '#/features/sessionExport/zip';
import { ISessionIndex, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager, type UnguardedSessionLifecycle } from '#/app/sessionManager/sessionManager';
import { ISessionLifecycleService } from '#/project/sessionLifecycle/sessionLifecycle';
import { Error2 } from '#/errors';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import { ISessionMetadata, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';

import { stubBootstrap } from '../../app/bootstrap/stubs';
import { stubLog } from '../../_base/log/stubs';
import { stubAgentWire } from '../../wire/stubs';
import { stubAgentContext } from '../../agent/agentContext/stubs';

const fsOpenHook = vi.hoisted(() => ({
  afterOpen: undefined as ((path: string, handle: FileHandle) => Promise<void>) | undefined,
}));

const timerHook = vi.hoisted(() => ({
  onSchedule: undefined as ((ms: number) => void) | undefined,
}));

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:timers/promises')>()),
  setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal }) =>
    new Promise((resolvePromise, reject) => {
      const signal = options?.signal;
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      const abort = () => {
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolvePromise(value);
      }, ms);
      signal?.addEventListener('abort', abort, { once: true });
      timerHook.onSchedule?.(ms);
    }),
}));

async function runWithFakeRetryTimers<T>(fn: () => Promise<T>): Promise<T> {
  let wakeScheduled: (() => void) | undefined;
  let pendingSchedules = 0;
  timerHook.onSchedule = () => {
    pendingSchedules += 1;
    wakeScheduled?.();
    wakeScheduled = undefined;
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let settled = false;
  const task = fn().finally(() => {
    settled = true;
    wakeScheduled?.();
    wakeScheduled = undefined;
  });
  const outcome = task.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  try {
    while (!settled) {
      if (pendingSchedules > 0) {
        pendingSchedules = 0;
        await vi.runAllTimersAsync();
      } else {
        await new Promise<void>((resolveWait) => {
          wakeScheduled = resolveWait;
        });
      }
    }
    const final = await outcome;
    if (!final.ok) throw final.error;
    return final.value;
  } finally {
    timerHook.onSchedule = undefined;
    vi.useRealTimers();
  }
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      await fsOpenHook.afterOpen?.(String(args[0]), handle);
      return handle;
    },
  };
});

const noopDisposable: IDisposable = { dispose: () => {} };
const noopEvent = () => noopDisposable;

describe('sessionExport', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;

  beforeEach(() => {
    disposables = new DisposableStore();
  });

  afterEach(() => {
    disposables.dispose();
  });

  it('exports a v2 session directory with per-agent wire activity and optional global log', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_demo');
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await mkdir(join(sessionDir, 'logs'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');
    await writeFile(join(sessionDir, 'logs', 'kimi-code.log'), '{"msg":"session"}\n', 'utf-8');
    await writeFile(
      join(sessionDir, 'agents', 'main', 'wire.jsonl'),
      [
        JSON.stringify({ type: 'metadata', time: 1_700_000_000_000 }),
        JSON.stringify({ type: 'turn_begin', time: 1_700_000_005_000, userInput: 'hello' }),
      ].join('\n'),
      'utf-8',
    );
    const globalLogPath = join(tmp, 'logs', 'kimi-code.log');
    await mkdir(join(tmp, 'logs'), { recursive: true });
    await writeFile(globalLogPath, '{"msg":"global"}\n', 'utf-8');

    const outputPath = join(tmp, 'export.zip');
    const result = await exportSessionDirectory({
      request: {
        sessionId: 'ses_demo',
        outputPath,
        includeGlobalLog: true,
        version: '1.0.0-test',
      },
      summary: {
        id: 'ses_demo',
        title: 'Demo',
        workspaceDir: '/workspace/demo',
        sessionDir,
      },
      globalLogPath,
    });

    await expect(stat(outputPath)).resolves.toMatchObject({ size: expect.any(Number) });
    expect(result.entries).toEqual([
      'manifest.json',
      'agents/main/wire.jsonl',
      'logs/kimi-code.log',
      'state.json',
      'logs/global/kimi-code.log',
    ]);
    expect(result.manifest).toMatchObject({
      sessionId: 'ses_demo',
      kimiCodeVersion: '1.0.0-test',
      title: 'Demo',
      workspaceDir: '/workspace/demo',
      sessionFirstActivity: '2023-11-14T22:13:20.000Z',
      sessionLastActivity: '2023-11-14T22:13:25.000Z',
      sessionLogPath: 'logs/kimi-code.log',
      globalLogPath: 'logs/global/kimi-code.log',
    });
  });

  it('uses a timestamped default output path when outputPath is omitted', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_default_output');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');

    const result = await exportSessionDirectory({
      request: { sessionId: 'ses_default_output', version: '1.0.0-test' },
      summary: { id: 'ses_default_output', sessionDir },
    });

    try {
      expect(dirname(result.zipPath)).toBe(resolve('.'));
      expect(basename(result.zipPath)).toMatch(/^kimi-debug-ses_defa-\d{8}-\d{6}\.zip$/);
      await expect(stat(result.zipPath)).resolves.toMatchObject({ size: expect.any(Number) });
    } finally {
      await rm(result.zipPath, { force: true });
    }
  });

  it('does not overwrite a previous default-path export when run again', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_repeated_export');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');
    const summary = { id: 'ses_repeated_export', sessionDir };

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'));
    let first: Awaited<ReturnType<typeof exportSessionDirectory>> | undefined;
    let second: Awaited<ReturnType<typeof exportSessionDirectory>> | undefined;
    try {
      first = await exportSessionDirectory({
        request: { sessionId: 'ses_repeated_export', version: '1.0.0-test' },
        summary,
      });
      vi.setSystemTime(new Date('2026-01-02T03:04:06.000Z'));
      second = await exportSessionDirectory({
        request: { sessionId: 'ses_repeated_export', version: '1.0.0-test' },
        summary,
      });

      expect(second.zipPath).not.toBe(first.zipPath);
      await expect(stat(first.zipPath)).resolves.toMatchObject({ size: expect.any(Number) });
      await expect(stat(second.zipPath)).resolves.toMatchObject({ size: expect.any(Number) });
    } finally {
      vi.useRealTimers();
      if (first) await rm(first.zipPath, { force: true });
      if (second) await rm(second.zipPath, { force: true });
    }
  });

  it('keeps the session log bound when it rotates as wire scanning starts', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_rotating_log');
    const logPath = join(sessionDir, 'logs', 'kimi-code.log');
    const rotatedPath = `${logPath}.1`;
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const outputPath = join(tmp, 'rotating-log.zip');
    const log = Buffer.from('session log before rotation\n', 'utf8');
    await mkdir(join(sessionDir, 'logs'), { recursive: true });
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(logPath, log);
    await writeFile(wirePath, `${JSON.stringify({ type: 'metadata', time: 1_700_000_000 })}\n`);
    let rotated = false;
    fsOpenHook.afterOpen = async (path) => {
      if (!rotated && path === wirePath) {
        await rename(logPath, rotatedPath);
        rotated = true;
      }
    };

    try {
      const result = await exportSessionDirectory({
        request: {
          sessionId: 'ses_rotating_log',
          outputPath,
          version: '1.0.0-test',
        },
        summary: {
          id: 'ses_rotating_log',
          sessionDir,
        },
      });

      expect(rotated).toBe(true);
      expect(result.manifest.sessionLogPath).toBe('logs/kimi-code.log');
      expect(result.entries).toContain('logs/kimi-code.log');
      await expect(readZipEntry(outputPath, 'logs/kimi-code.log')).resolves.toEqual(log);
    } finally {
      fsOpenHook.afterOpen = undefined;
    }
  });

  it('keeps the global log bound when it rotates as wire scanning starts', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_rotating_global');
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const globalLogPath = join(tmp, 'logs', 'kimi-code.log');
    const rotatedPath = `${globalLogPath}.1`;
    const outputPath = join(tmp, 'rotating-global.zip');
    const log = Buffer.from('global log before rotation\n', 'utf8');
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await mkdir(join(tmp, 'logs'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(wirePath, `${JSON.stringify({ type: 'metadata', time: 1_700_000_000 })}\n`);
    await writeFile(globalLogPath, log);
    let rotated = false;
    fsOpenHook.afterOpen = async (path) => {
      if (!rotated && path === wirePath) {
        await rename(globalLogPath, rotatedPath);
        rotated = true;
      }
    };

    try {
      const result = await exportSessionDirectory({
        request: {
          sessionId: 'ses_rotating_global',
          outputPath,
          includeGlobalLog: true,
          version: '1.0.0-test',
        },
        summary: {
          id: 'ses_rotating_global',
          sessionDir,
        },
        globalLogPath,
      });

      expect(rotated).toBe(true);
      expect(result.manifest.globalLogPath).toBe('logs/global/kimi-code.log');
      expect(result.entries).toContain('logs/global/kimi-code.log');
      await expect(readZipEntry(outputPath, 'logs/global/kimi-code.log')).resolves.toEqual(log);
    } finally {
      fsOpenHook.afterOpen = undefined;
    }
  });

  it('closes pre-opened logs when manifest creation fails before writer ownership', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_invalid_manifest');
    const sessionLogPath = join(sessionDir, 'logs', 'kimi-code.log');
    const globalLogPath = join(tmp, 'logs', 'kimi-code.log');
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const outputPath = join(tmp, 'invalid-manifest.zip');
    await mkdir(join(sessionDir, 'logs'), { recursive: true });
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await mkdir(join(tmp, 'logs'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(sessionLogPath, 'session log\n', 'utf8');
    await writeFile(globalLogPath, 'global log\n', 'utf8');
    await writeFile(
      wirePath,
      `${JSON.stringify({ type: 'metadata', time: 9_000_000_000_000_001 })}\n`,
    );
    const logHandles: FileHandle[] = [];
    fsOpenHook.afterOpen = async (path, handle) => {
      if (path === sessionLogPath || path === globalLogPath) logHandles.push(handle);
    };

    try {
      await expect(
        exportSessionDirectory({
          request: {
            sessionId: 'ses_invalid_manifest',
            outputPath,
            includeGlobalLog: true,
            version: '1.0.0-test',
          },
          summary: {
            id: 'ses_invalid_manifest',
            sessionDir,
          },
          globalLogPath,
        }),
      ).rejects.toBeInstanceOf(RangeError);
    } finally {
      fsOpenHook.afterOpen = undefined;
    }

    expect(logHandles).toHaveLength(2);
    for (const handle of logHandles) {
      await expect(handle.stat()).rejects.toMatchObject({ code: 'EBADF' });
    }
    await expect(stat(outputPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(tmp)).filter((entry) => entry.startsWith('.kimi-session-export-'))).toEqual(
      [],
    );
  });

  it('omits the optional global log when the configured file is missing', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_unreadable_global');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');
    const globalLogPath = join(tmp, 'logs', 'kimi-code.log');

    const outputPath = join(tmp, 'unreadable-global.zip');
    const result = await exportSessionDirectory({
      request: {
        sessionId: 'ses_unreadable_global',
        outputPath,
        includeGlobalLog: true,
        version: '1.0.0-test',
      },
      summary: {
        id: 'ses_unreadable_global',
        workspaceDir: '/workspace/demo',
        sessionDir,
      },
      globalLogPath,
    });

    await expect(stat(outputPath)).resolves.toMatchObject({ size: expect.any(Number) });
    expect(result.manifest.globalLogPath).toBeUndefined();
    expect(result.entries).not.toContain('logs/global/kimi-code.log');
  });

  it('archives more than 300 session files without exhausting file handles', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionFiles: string[] = [];
    for (let index = 0; index < 320; index += 1) {
      const path = join(tmp, `entry-${index.toString().padStart(3, '0')}.txt`);
      await writeFile(path, `${index}\n`, 'utf8');
      sessionFiles.push(path);
    }

    const entries = await writeExportZip({
      outputPath: join(tmp, 'many-files.zip'),
      manifest: testManifest('ses_many_files'),
      sessionDir: tmp,
      sessionFiles,
    });

    expect(entries).toHaveLength(321);
    await expect(readZipEntry(join(tmp, 'many-files.zip'), 'entry-319.txt')).resolves.toEqual(
      Buffer.from('319\n', 'utf8'),
    );
  });

  it('rejects an output path that is also a selected session file without modifying it', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const outputPath = join(tmp, 'state.json');
    const original = Buffer.from('{"state":"preserved"}\n', 'utf8');
    await writeFile(outputPath, original);

    await expect(
      exportSessionDirectory({
        request: {
          sessionId: 'ses_output_conflict',
          outputPath,
          version: '1.0.0-test',
        },
        summary: {
          id: 'ses_output_conflict',
          sessionDir: tmp,
        },
      }),
    ).rejects.toMatchObject({
      name: 'Error2',
      code: 'session.export_output_conflict',
      details: { outputPath, source: outputPath },
    });
    await expect(readFile(outputPath)).resolves.toEqual(original);
  });

  it('rejects a hard-linked output path without modifying the selected session file', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sourcePath = join(tmp, 'state.json');
    const outputPath = join(tmp, 'export.zip');
    const original = Buffer.from('{"state":"preserved"}\n', 'utf8');
    await writeFile(sourcePath, original);
    await link(sourcePath, outputPath);

    await expect(
      writeExportZip({
        outputPath,
        manifest: testManifest('ses_hard_link_conflict'),
        sessionDir: tmp,
        sessionFiles: [sourcePath],
      }),
    ).rejects.toMatchObject({ code: 'session.export_output_conflict' });
    await expect(readFile(sourcePath)).resolves.toEqual(original);
  });

  it('closes a pre-opened source when it conflicts with the output path', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const outputPath = join(tmp, 'global.log');
    const original = Buffer.from('global log\n', 'utf8');
    await writeFile(outputPath, original);
    const opened = await openZipSource(outputPath);
    let closeCalls = 0;
    const source: ZipSource = {
      ...opened,
      close: async () => {
        closeCalls += 1;
        await opened.close();
      },
    };

    await expect(
      writeExportZip({
        outputPath,
        manifest: testManifest('ses_extra_conflict'),
        sessionDir: tmp,
        sessionFiles: [],
        extraEntries: [{ source, target: 'logs/global/kimi-code.log' }],
      }),
    ).rejects.toMatchObject({ code: 'session.export_output_conflict' });
    expect(closeCalls).toBe(1);
    await expect(readFile(outputPath)).resolves.toEqual(original);
  });

  it('archives a bound session log after its path is rotated', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const logPath = join(tmp, 'logs', 'kimi-code.log');
    const rotatedPath = `${logPath}.1`;
    const outputPath = join(tmp, 'rotated-log.zip');
    const original = Buffer.from('before rotation\n', 'utf8');
    await mkdir(join(tmp, 'logs'), { recursive: true });
    await writeFile(logPath, original);
    const opened = await openZipSource(logPath);
    let closeCalls = 0;
    const source: ZipSource = {
      ...opened,
      close: async () => {
        closeCalls += 1;
        await opened.close();
      },
    };
    await rename(logPath, rotatedPath);

    await expect(
      writeExportZip({
        outputPath,
        manifest: testManifest('ses_rotated_log'),
        sessionDir: tmp,
        sessionFiles: [{ path: logPath, source }],
      }),
    ).resolves.toContain('logs/kimi-code.log');
    await expect(readZipEntry(outputPath, 'logs/kimi-code.log')).resolves.toEqual(original);
    expect(closeCalls).toBe(1);
  });

  it('includes a bounded Web log in the exported archive', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_web_log');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');
    const webLog = [
      JSON.stringify({ event: 'websocket.connected', time: 1 }),
      JSON.stringify({ event: 'prompt.submitted', time: 2 }),
    ].join('\n');
    const outputPath = join(tmp, 'web-log.zip');

    const result = await exportSessionDirectory({
      request: {
        sessionId: 'ses_web_log',
        outputPath,
        version: '1.0.0-test',
      },
      summary: {
        id: 'ses_web_log',
        sessionDir,
      },
      webLog,
    });

    expect(result.entries).toContain('logs/kimi-web.jsonl');
    expect(result.manifest.webLogPath).toBe('logs/kimi-web.jsonl');
    await expect(readZipEntry(outputPath, 'logs/kimi-web.jsonl')).resolves.toEqual(
      Buffer.from(webLog, 'utf8'),
    );
  });

  it('includes the desktop app log when given', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_desktop_log');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');
    const desktopLogPath = join(tmp, 'logs', 'kimi-code-desktop.log');
    await mkdir(join(tmp, 'logs'), { recursive: true });
    const desktopLog = '2026-07-27T00:00:00.000Z INFO  [renderer] hello\n';
    await writeFile(desktopLogPath, desktopLog, 'utf-8');
    const outputPath = join(tmp, 'desktop-log.zip');

    const result = await exportSessionDirectory({
      request: {
        sessionId: 'ses_desktop_log',
        outputPath,
        version: '1.0.0-test',
      },
      summary: {
        id: 'ses_desktop_log',
        sessionDir,
      },
      desktopLogPath,
    });

    expect(result.entries).toContain('logs/kimi-desktop.log');
    expect(result.manifest.desktopLogPath).toBe('logs/kimi-desktop.log');
    await expect(readZipEntry(outputPath, 'logs/kimi-desktop.log')).resolves.toEqual(
      Buffer.from(desktopLog, 'utf8'),
    );
  });

  it('skips a missing desktop app log silently', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_desktop_log_missing');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');

    const result = await exportSessionDirectory({
      request: {
        sessionId: 'ses_desktop_log_missing',
        outputPath: join(tmp, 'desktop-log-missing.zip'),
        version: '1.0.0-test',
      },
      summary: {
        id: 'ses_desktop_log_missing',
        sessionDir,
      },
      desktopLogPath: join(tmp, 'logs', 'does-not-exist.log'),
    });

    expect(result.entries).not.toContain('logs/kimi-desktop.log');
    expect(result.manifest.desktopLogPath).toBeUndefined();
  });

  it('rejects when a collected file disappears before it can be archived', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const removedPath = join(tmp, 'removed-state.json');
    await writeFile(removedPath, 'remove me\n', 'utf8');
    await unlink(removedPath);

    await expect(
      writeExportZip({
        outputPath: join(tmp, 'missing-file.zip'),
        manifest: testManifest('ses_missing_file'),
        sessionDir: tmp,
        sessionFiles: [removedPath],
      }),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readdir(tmp)).resolves.toEqual([]);
  });

  it('retries transient file locks during wire scan and session packaging', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_transient_lock');
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const mediaPath = join(sessionDir, 'media', 'image.png');
    const outputPath = join(tmp, 'transient-lock.zip');
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await mkdir(join(sessionDir, 'media'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(wirePath, `${JSON.stringify({ type: 'metadata', time: 1_700_000_000_000 })}\n`, 'utf8');
    await writeFile(mediaPath, 'png-bytes', 'utf8');

    const failed = new Set<string>();
    fsOpenHook.afterOpen = async (path, handle) => {
      const code = path === wirePath ? 'EBUSY' : path === mediaPath ? 'EPERM' : undefined;
      if (code === undefined || failed.has(path)) return;
      failed.add(path);
      await handle.close();
      throw Object.assign(new Error('transient lock'), { code, path });
    };

    try {
      const result = await runWithFakeRetryTimers(() =>
        exportSessionDirectory({
          request: { sessionId: 'ses_transient_lock', outputPath, version: '1.0.0-test' },
          summary: { id: 'ses_transient_lock', sessionDir },
        }),
      );

      expect(result.entries).toEqual(['manifest.json', 'agents/main/wire.jsonl', 'media/image.png', 'state.json']);
      expect(result.lockRetries).toBe(2);
      expect(result.skippedFiles).toBeUndefined();
      await expect(readZipEntry(outputPath, 'media/image.png')).resolves.toEqual(Buffer.from('png-bytes'));
    } finally {
      fsOpenHook.afterOpen = undefined;
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('skips persistently locked non-critical files and optional logs after bounded retries', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_locked_extras');
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const lockedPaths = new Set([
      join(sessionDir, 'logs', 'kimi-code.log'),
      join(sessionDir, 'media', 'locked.png'),
      join(sessionDir, 'state.json.tmp-1'),
    ]);
    const outputPath = join(tmp, 'locked-extras.zip');
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await mkdir(join(sessionDir, 'logs'), { recursive: true });
    await mkdir(join(sessionDir, 'media'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(wirePath, `${JSON.stringify({ type: 'turn_begin', time: 1_700_000_000_000, userInput: 'hello' })}\n`, 'utf8');
    for (const locked of lockedPaths) await writeFile(locked, 'locked\n', 'utf8');

    fsOpenHook.afterOpen = async (path, handle) => {
      if (!lockedPaths.has(path)) return;
      await handle.close();
      throw Object.assign(new Error('persistently locked'), { code: 'EACCES', path });
    };

    try {
      const result = await runWithFakeRetryTimers(() =>
        exportSessionDirectory({
          request: { sessionId: 'ses_locked_extras', outputPath, version: '1.0.0-test' },
          summary: { id: 'ses_locked_extras', sessionDir },
        }),
      );

      expect(result.entries).toEqual(['manifest.json', 'agents/main/wire.jsonl', 'state.json']);
      expect(result.skippedFiles).toBe(3);
      expect(result.lockRetries).toBe(9);
      expect(result.manifest.skippedFiles).toBe(3);
      expect(result.manifest.sessionLogPath).toBeUndefined();
      expect(result.manifest.sessionFirstActivity).toBe('2023-11-14T22:13:20.000Z');
      const archivedManifest = JSON.parse((await readZipEntry(outputPath, 'manifest.json')).toString('utf8')) as Record<string, unknown>;
      expect(archivedManifest['skippedFiles']).toBe(3);
      await expect(readZipEntry(outputPath, 'agents/main/wire.jsonl')).resolves.toEqual(
        Buffer.from(`${JSON.stringify({ type: 'turn_begin', time: 1_700_000_000_000, userInput: 'hello' })}\n`),
      );
    } finally {
      fsOpenHook.afterOpen = undefined;
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('reopens pre-opened optional logs after a locked non-core file forces a retry', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_locked_media_with_logs');
    const sessionLogPath = join(sessionDir, 'logs', 'kimi-code.log');
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const lockedMediaPath = join(sessionDir, 'media', 'locked.png');
    const globalLogPath = join(tmp, 'logs', 'global.log');
    const desktopLogPath = join(tmp, 'logs', 'desktop.log');
    const outputPath = join(tmp, 'locked-media-with-logs.zip');
    await mkdir(dirname(sessionLogPath), { recursive: true });
    await mkdir(dirname(wirePath), { recursive: true });
    await mkdir(dirname(lockedMediaPath), { recursive: true });
    await mkdir(dirname(globalLogPath), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(sessionLogPath, 'session log\n', 'utf8');
    await writeFile(wirePath, `${JSON.stringify({ type: 'metadata', time: 1_700_000_000_000 })}\n`, 'utf8');
    await writeFile(lockedMediaPath, 'locked media\n', 'utf8');
    await writeFile(globalLogPath, 'global log\n', 'utf8');
    await writeFile(desktopLogPath, 'desktop log\n', 'utf8');

    const openedLogHandles: FileHandle[] = [];
    fsOpenHook.afterOpen = async (path, handle) => {
      if (path === sessionLogPath || path === globalLogPath || path === desktopLogPath) {
        openedLogHandles.push(handle);
        return;
      }
      if (path !== lockedMediaPath) return;
      await handle.close();
      throw Object.assign(new Error('media locked'), { code: 'EBUSY', path });
    };

    try {
      const result = await runWithFakeRetryTimers(() =>
        exportSessionDirectory({
          request: { sessionId: 'ses_locked_media_with_logs', outputPath, includeGlobalLog: true, version: '1.0.0-test' },
          summary: { id: 'ses_locked_media_with_logs', sessionDir },
          globalLogPath,
          desktopLogPath,
        }),
      );

      expect(result.entries).toEqual([
        'manifest.json',
        'agents/main/wire.jsonl',
        'logs/kimi-code.log',
        'state.json',
        'logs/global/kimi-code.log',
        'logs/kimi-desktop.log',
      ]);
      expect(result.skippedFiles).toBe(1);
      expect(result.lockRetries).toBe(3);
      expect(result.manifest).toMatchObject({
        sessionLogPath: 'logs/kimi-code.log',
        globalLogPath: 'logs/global/kimi-code.log',
        desktopLogPath: 'logs/kimi-desktop.log',
        skippedFiles: 1,
      });
      await expect(readZipEntry(outputPath, 'logs/kimi-code.log')).resolves.toEqual(Buffer.from('session log\n'));
      await expect(readZipEntry(outputPath, 'logs/global/kimi-code.log')).resolves.toEqual(Buffer.from('global log\n'));
      await expect(readZipEntry(outputPath, 'logs/kimi-desktop.log')).resolves.toEqual(Buffer.from('desktop log\n'));
      expect(openedLogHandles.length).toBeGreaterThanOrEqual(6);
      for (const handle of openedLogHandles) {
        await expect(handle.stat()).rejects.toMatchObject({ code: 'EBADF' });
      }
    } finally {
      fsOpenHook.afterOpen = undefined;
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('omits an optional log that becomes locked while reopening for a retry pass', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_retry_locked_global');
    const sessionLogPath = join(sessionDir, 'logs', 'kimi-code.log');
    const scratchPath = join(sessionDir, 'scratch.tmp');
    const globalLogPath = join(tmp, 'logs', 'global.log');
    const outputPath = join(tmp, 'retry-locked-global.zip');
    await mkdir(dirname(sessionLogPath), { recursive: true });
    await mkdir(dirname(globalLogPath), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(sessionLogPath, 'session log\n', 'utf8');
    await writeFile(scratchPath, 'scratch\n', 'utf8');
    await writeFile(globalLogPath, 'global log\n', 'utf8');

    let globalLockFailures = 0;
    let scratchLockFailures = 0;
    fsOpenHook.afterOpen = async (path, handle) => {
      if (path === scratchPath) {
        scratchLockFailures += 1;
        await handle.close();
        throw Object.assign(new Error('scratch vanished'), { code: 'ENOENT', path });
      }
      if (path === globalLogPath && scratchLockFailures > 0) {
        globalLockFailures += 1;
        await handle.close();
        throw Object.assign(new Error('global locked on retry'), { code: 'EPERM', path });
      }
    };

    try {
      const result = await runWithFakeRetryTimers(() =>
        exportSessionDirectory({
          request: { sessionId: 'ses_retry_locked_global', outputPath, includeGlobalLog: true, version: '1.0.0-test' },
          summary: { id: 'ses_retry_locked_global', sessionDir },
          globalLogPath,
        }),
      );

      expect(scratchLockFailures).toBe(1);
      expect(globalLockFailures).toBe(4);
      expect(result.entries).toEqual(['manifest.json', 'logs/kimi-code.log', 'state.json']);
      expect(result.skippedFiles).toBe(2);
      expect(result.manifest.sessionLogPath).toBe('logs/kimi-code.log');
      expect(result.manifest.globalLogPath).toBeUndefined();
      expect(result.manifest.skippedFiles).toBe(2);
      const archivedManifest = JSON.parse((await readZipEntry(outputPath, 'manifest.json')).toString('utf8')) as Record<string, unknown>;
      expect(archivedManifest['sessionLogPath']).toBe('logs/kimi-code.log');
      expect(archivedManifest['globalLogPath']).toBeUndefined();
      expect(archivedManifest['skippedFiles']).toBe(2);
      await expect(readZipEntry(outputPath, 'logs/kimi-code.log')).resolves.toEqual(Buffer.from('session log\n'));
    } finally {
      fsOpenHook.afterOpen = undefined;
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it.each([
    { rel: 'agents/main/wire.jsonl', code: 'EPERM' },
    { rel: 'state.json', code: 'EBUSY' },
  ])('still fails when core file $rel remains locked with $code after retries', async ({ rel, code }) => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_locked_core');
    const outputPath = join(tmp, 'locked-core.zip');
    const corePath = join(sessionDir, rel);
    await mkdir(dirname(corePath), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await writeFile(join(sessionDir, 'agents', 'main', 'wire.jsonl'), '{}\n', 'utf8');

    fsOpenHook.afterOpen = async (path, handle) => {
      if (path !== corePath) return;
      await handle.close();
      throw Object.assign(new Error('core locked'), { code, path });
    };

    try {
      await expect(
        runWithFakeRetryTimers(() =>
          exportSessionDirectory({
            request: { sessionId: 'ses_locked_core', outputPath, version: '1.0.0-test' },
            summary: { id: 'ses_locked_core', sessionDir },
          }),
        ),
      ).rejects.toMatchObject({ code });
      await expect(stat(outputPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      fsOpenHook.afterOpen = undefined;
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('reports accumulated lock retries and skipped files via onStats when export rejects', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_failed_stats');
    const statePath = join(sessionDir, 'state.json');
    const lockedMediaPath = join(sessionDir, 'media', 'locked.png');
    const outputPath = join(tmp, 'failed-stats.zip');
    await mkdir(dirname(lockedMediaPath), { recursive: true });
    await writeFile(statePath, '{}\n', 'utf8');
    await writeFile(lockedMediaPath, 'locked\n', 'utf8');
    ix = createTestServices(tmp, {
      summary: {
        id: 'ses_failed_stats',
        projectId: 'ws_demo',
        title: 'Locked session',
        createdAt: 1,
        updatedAt: 1,
        archived: false,
      },
      lifecycleHandle: undefined,
    });

    let mediaLockFailures = 0;
    fsOpenHook.afterOpen = async (path, handle) => {
      if (path === lockedMediaPath) {
        mediaLockFailures += 1;
      } else if (path !== statePath || mediaLockFailures === 0) {
        return;
      }
      await handle.close();
      throw Object.assign(new Error('locked'), { code: 'EBUSY', path });
    };

    const stats: Array<{ skippedFiles?: number; lockRetries?: number }> = [];
    try {
      await expect(
        runWithFakeRetryTimers(() =>
          ix.get(ISessionExportService).export(
            { sessionId: 'ses_failed_stats', outputPath, version: '1.0.0-test' },
            { onStats: (next) => { stats.push(next); } },
          ),
        ),
      ).rejects.toMatchObject({ code: 'EBUSY' });
      expect(stats.at(-1)).toEqual({ skippedFiles: 1, lockRetries: 6 });
    } finally {
      fsOpenHook.afterOpen = undefined;
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('skips a non-critical collected file that vanishes before lazy packaging', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_demo', 'ses_vanished_tmp');
    const wirePath = join(sessionDir, 'agents', 'main', 'wire.jsonl');
    const scratchPath = join(sessionDir, 'scratch.tmp');
    const outputPath = join(tmp, 'vanished-tmp.zip');
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(wirePath, '{}\n', 'utf8');
    await writeFile(scratchPath, 'temporary\n', 'utf8');

    let removed = false;
    fsOpenHook.afterOpen = async (path) => {
      if (removed || path !== wirePath) return;
      removed = true;
      await unlink(scratchPath);
    };

    try {
      const result = await exportSessionDirectory({
        request: { sessionId: 'ses_vanished_tmp', outputPath, version: '1.0.0-test' },
        summary: { id: 'ses_vanished_tmp', sessionDir },
      });
      expect(removed).toBe(true);
      expect(result.entries).toEqual(['manifest.json', 'agents/main/wire.jsonl', 'state.json']);
      expect(result.skippedFiles).toBe(1);
    } finally {
      fsOpenHook.afterOpen = undefined;
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('archives the opened file size when the source is appended during compression', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const livePath = join(tmp, 'live.log');
    const outputPath = join(tmp, 'append.zip');
    const initialContent = Buffer.from('before\n', 'utf8');
    await writeFile(livePath, initialContent);
    const source = await openZipSource(livePath);
    await appendFile(livePath, 'after\n', 'utf8');

    await expect(
      writeExportZip({
        outputPath,
        manifest: testManifest('ses_append'),
        sessionDir: tmp,
        sessionFiles: [],
        extraEntries: [{ source, target: 'live.log' }],
      }),
    ).resolves.toContain('live.log');

    await expect(readZipEntry(outputPath, 'live.log')).resolves.toEqual(initialContent);
  });

  it('destroys and closes the active source when compression is aborted', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const outputPath = join(tmp, 'aborted.zip');
    const abort = new AbortController();
    const readStarted = deferred();
    const allowRead = deferred();
    let reading = false;
    const stream = new Readable({
      read() {
        if (reading) return;
        reading = true;
        readStarted.resolve();
        void allowRead.promise.then(() => {
          if (this.destroyed) return;
          this.push(Buffer.from('payload', 'utf8'));
          this.push(null);
        });
      },
    });
    let closeCalls = 0;
    let closed = false;
    const source: ZipSource = {
      stream,
      size: 7,
      mtime: new Date(0),
      mode: 0o600,
      identity: { device: -1n, inode: -1n },
      close: async () => {
        if (closed) return;
        closed = true;
        closeCalls += 1;
        stream.destroy();
      },
    };

    const writing = writeExportZip({
      outputPath,
      manifest: testManifest('ses_abort'),
      sessionDir: tmp,
      sessionFiles: [],
      extraEntries: [{ source, target: 'controlled.bin' }],
      signal: abort.signal,
    });
    await readStarted.promise;
    abort.abort(new DOMException('test abort', 'AbortError'));

    await expect(writing).rejects.toMatchObject({ name: 'AbortError' });
    expect(stream.destroyed).toBe(true);
    expect(closeCalls).toBe(1);
    allowRead.resolve();
    await expect(readdir(tmp)).resolves.toEqual([]);
  });

  it('does not follow an output symlink swapped during compression', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const statePath = join(tmp, 'state.json');
    const safeTarget = join(tmp, 'safe-output');
    const outputPath = join(tmp, 'export.zip');
    const state = Buffer.from('{"state":"preserved"}\n', 'utf8');
    await writeFile(statePath, state);
    await writeFile(safeTarget, 'safe\n', 'utf8');
    await symlink(safeTarget, outputPath);
    const readStarted = deferred();
    const allowRead = deferred();
    const payload = Buffer.from('payload', 'utf8');
    const stream = Readable.from(
      (async function* (): AsyncGenerator<Buffer> {
        readStarted.resolve();
        await allowRead.promise;
        yield payload;
      })(),
    );
    const source: ZipSource = {
      stream,
      size: payload.length,
      mtime: new Date(0),
      mode: 0o600,
      identity: { device: -1n, inode: -1n },
      close: async () => {
        stream.destroy();
      },
    };

    const writing = writeExportZip({
      outputPath,
      manifest: testManifest('ses_symlink_swap'),
      sessionDir: tmp,
      sessionFiles: [],
      extraEntries: [{ source, target: 'controlled.bin' }],
    });
    await readStarted.promise;
    await unlink(outputPath);
    await symlink(statePath, outputPath);
    allowRead.resolve();
    await writing;

    await expect(readFile(statePath)).resolves.toEqual(state);
    await expect(readFile(safeTarget, 'utf8')).resolves.toBe('safe\n');
    expect((await lstat(outputPath)).isSymbolicLink()).toBe(false);
    await expect(readZipEntry(outputPath, 'controlled.bin')).resolves.toEqual(payload);
    expect((await readdir(tmp)).toSorted()).toEqual(['export.zip', 'safe-output', 'state.json']);
  });

  it('throws a coded error when the session is unknown', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    ix = createTestServices(tmp, {
      summary: undefined,
      lifecycleHandle: undefined,
    });

    await expect(
      ix.get(ISessionExportService).export({
        sessionId: 'ses_missing',
        version: '1.0.0-test',
      }),
    ).rejects.toMatchObject({
      name: 'Error2',
      code: 'session.not_found',
      details: { sessionId: 'ses_missing' },
    } satisfies Partial<Error2>);

    await mkdir(join(tmp, 'logs'), { recursive: true });
    await writeFile(join(tmp, 'logs', 'kimi-code.log'), 'global log\n', 'utf8');
    const fallbackZip = join(tmp, 'fallback-global.zip');
    const fallbackResult = await ix.get(ISessionExportService).export({
      sessionId: '',
      outputPath: fallbackZip,
      includeGlobalLog: true,
      version: '1.0.0-test',
    });
    expect(fallbackResult.entries).toEqual(['manifest.json', 'logs/global/kimi-code.log']);
  });

  it('previews session files excluding file-history and resolves the latest main requestId', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-preview-'));
    const sessionDir = join(tmp, 'sessions', 'ws_live', 'ses_live');
    await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
    await mkdir(join(sessionDir, 'file-history'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf8');
    await writeFile(join(sessionDir, 'file-history', 'blob-1'), 'secret\n', 'utf8');
    await writeFile(join(sessionDir, 'agents', 'main', 'wire.jsonl'), '{}\n', 'utf8');
    ix = createTestServices(tmp, {
      summary: {
        id: 'ses_live',
        projectId: 'ws_live',
        title: 'Live',
        createdAt: 1,
        updatedAt: 2,
        archived: false,
      },
      lifecycleHandle: liveSessionHandle({
        meta: {
          id: 'ses_live',
          title: 'Live',
          createdAt: 1,
          updatedAt: 2,
          archived: false,
        },
        sessionLog: stubLog(),
        agentWire: { flush: async () => {} },
        lastRequestId: 'req-turn-2',
      }),
    });

    await expect(ix.get(ISessionExportService).preview!('ses_live')).resolves.toEqual({
      sessionId: 'ses_live',
      sessionDir,
      files: ['agents/main/wire.jsonl', 'state.json'],
      requestId: 'req-turn-2',
    });
  });

  it('flushes live session and agent state before packaging', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_live', 'ses_live');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');
    const outputPath = join(tmp, 'live.zip');
    let sessionLogFlushes = 0;
    let agentWireFlushes = 0;
    const liveHandle = liveSessionHandle({
      meta: {
        id: 'ses_live',
        title: 'Fresh title',
        createdAt: 1,
        updatedAt: 2,
        archived: false,
      },
      sessionLog: {
        ...stubLog(),
        flush: async () => {
          sessionLogFlushes += 1;
        },
      },
      agentWire: {
        flush: async () => {
          agentWireFlushes += 1;
        },
      },
    });
    ix = createTestServices(tmp, {
      summary: {
        id: 'ses_live',
        projectId: 'ws_live',
        title: 'Stale title',
        createdAt: 1,
        updatedAt: 1,
        archived: false,
      },
      lifecycleHandle: liveHandle,
    });

    const result = await ix.get(ISessionExportService).export({
      sessionId: 'ses_live',
      outputPath,
      version: '1.0.0-test',
    });

    expect(sessionLogFlushes).toBe(1);
    expect(agentWireFlushes).toBe(1);
    expect(result.manifest.title).toBe('Fresh title');
    expect(result.entries).toContain('state.json');
  });

  it('continues exporting when live flushes fail', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_live', 'ses_flush_failure');
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');
    const outputPath = join(tmp, 'flush-failure.zip');
    const warnings: string[] = [];
    const liveHandle = liveSessionHandle({
      meta: {
        id: 'ses_flush_failure',
        title: 'Fresh title',
        createdAt: 1,
        updatedAt: 2,
        archived: false,
      },
      sessionLog: {
        ...stubLog(),
        flush: async () => {
          throw new Error('session log flush failed');
        },
      },
      agentWire: {
        flush: async () => {
          throw new Error('agent wire flush failed');
        },
      },
    });
    ix = createTestServices(tmp, {
      summary: {
        id: 'ses_flush_failure',
        projectId: 'ws_live',
        title: 'Stale title',
        createdAt: 1,
        updatedAt: 1,
        archived: false,
      },
      lifecycleHandle: liveHandle,
      appLog: {
        ...stubLog(),
        warn: (message) => {
          warnings.push(message);
        },
        flush: async () => {
          throw new Error('global log flush failed');
        },
      },
    });

    const result = await ix.get(ISessionExportService).export({
      sessionId: 'ses_flush_failure',
      outputPath,
      includeGlobalLog: true,
      version: '1.0.0-test',
    });

    expect(result.manifest.title).toBe('Fresh title');
    expect(result.entries).toContain('state.json');
    expect(result.manifest.globalLogPath).toBeUndefined();
    expect(warnings).toEqual([
      'export session log flush failed',
      'export agent wire flush failed',
      'export global log flush failed',
    ]);
  });

  it('excludes session presence markers from both preview and exported archives', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'session-export-test-'));
    const sessionDir = join(tmp, 'sessions', 'ws_live', 'ses_presence');
    await mkdir(join(sessionDir, 'presence'), { recursive: true });
    await writeFile(join(sessionDir, 'state.json'), '{}\n', 'utf-8');
    await writeFile(
      join(sessionDir, 'presence', '1234-marker.json'),
      JSON.stringify({ version: 1, pid: 1234, hostname: 'secret-host.example.test', startedAt: 1 }),
      'utf-8',
    );
    const outputPath = join(tmp, 'presence.zip');
    ix = createTestServices(tmp, {
      summary: {
        id: 'ses_presence',
        projectId: 'ws_live',
        title: 'Presence test',
        createdAt: 1,
        updatedAt: 1,
        archived: false,
      },
      lifecycleHandle: undefined,
    });

    const preview = await ix.get(ISessionExportService).preview?.('ses_presence');
    const result = await ix.get(ISessionExportService).export({
      sessionId: 'ses_presence',
      outputPath,
      version: '1.0.0-test',
    });

    expect(preview?.files).toEqual(['state.json']);
    expect(result.entries).toEqual(['manifest.json', 'state.json']);
  });

  function createTestServices(
    homeDir: string,
    options: {
      readonly summary: SessionSummary | undefined;
      readonly lifecycleHandle: ISessionScopeHandle | undefined;
      readonly appLog?: LogService;
    },
  ): TestInstantiationService {
    return createServices(disposables, {
      strict: true,
      additionalServices: (reg) => {
        registerSessionExportServices(reg, homeDir, options);
      },
    });
  }
});

function registerSessionExportServices(
  reg: ServiceRegistration,
  homeDir: string,
  options: {
    readonly summary: SessionSummary | undefined;
    readonly lifecycleHandle: ISessionScopeHandle | undefined;
    readonly appLog?: LogService;
  },
): void {
  reg.defineInstance(IBootstrapService, stubBootstrap(homeDir));
  reg.defineInstance(ILogService, options.appLog ?? stubLog());
  reg.defineInstance(ISessionIndex, {
    _serviceBrand: undefined,
    prepare: async () => ({ state: 'uninitialized' as const, degradedCount: 0 }),
    status: () => ({ state: 'uninitialized' as const, degradedCount: 0 }),
    listRecent: async () => ({ items: options.summary === undefined ? [] : [options.summary] }),
    listByDirectory: async () => ({ groups: [], total: 0 }),
    get: async () => options.summary,
    count: async () => (options.summary === undefined || options.summary.archived ? 0 : 1),
    remove: async () => {},
  });
  reg.defineInstance(ISessionManager, {
    _serviceBrand: undefined,
    resolveCreationEnvironment: async () => { throw new Error('environment resolution should not be called by session export'); },
    create: async () => {
      throw new Error('create should not be called by session export');
    },
    move: async () => {
      throw new Error('move should not be called by session export');
    },
    resume: async () => options.lifecycleHandle,
    get: () => options.lifecycleHandle,
    status: async () => options.summary,
    whenResumeSettled: async () => {},
    withLifecycleSerialization: async <T>(
      _sessionId: string,
      work: (unguarded: UnguardedSessionLifecycle) => Promise<T>,
    ): Promise<T> => work({ archive: async () => {}, restore: async () => undefined, closeForHandoff: async () => {} }),
    list: () => (options.lifecycleHandle === undefined ? [] : [options.lifecycleHandle]),
    close: async () => {},
    closeIfIdle: async () => false,
    archive: async () => {},
    restore: async () => options.lifecycleHandle,
    delete: async () => {},
    fork: async () => {
      throw new Error('fork should not be called by session export');
    },
    createChild: async () => {
      throw new Error('createChild should not be called by session export');
    },
  });
  reg.define(ISessionExportService, SessionExportService);
}

function liveSessionHandle(options: {
  readonly meta: SessionMeta;
  readonly sessionLog: LogService;
  readonly agentWire: Pick<ReturnType<typeof stubAgentWire>, 'flush'>;
  readonly lastRequestId?: string;
}): ISessionScopeHandle {
  const agentHandle = testAgentHandle(options.agentWire);
  const lifecycle = stubAgentLifecycle([agentHandle]);
  return {
    id: options.meta.id,
    kind: LifecycleScope.Session,
    accessor: accessorFrom([
      [ISessionMetadata, stubSessionMetadata(options.meta)],
      [ILogService, options.sessionLog],
      [IAgentLifecycleService, lifecycle],
      [
        ISessionRequestAttributionService,
        {
          _serviceBrand: undefined,
          of: () => ({ lastRequestId: options.lastRequestId }),
          requestMetadata: () => ({ lastRequestId: options.lastRequestId }),
          observe: () => {},
          restoreAgent: () => {},
          noteModel: () => {},
          modelStep: () => undefined,
          turnSummary: () => undefined,
        } satisfies ISessionRequestAttributionService,
      ],
    ]),
    dispose: () => {},
  };
}

function testAgentHandle(agentWire: Pick<ReturnType<typeof stubAgentWire>, 'flush'>): IAgentScopeHandle {
  return {
    id: 'main',
    kind: LifecycleScope.Agent,
    accessor: accessorFrom([[IWireService, stubAgentWire(agentWire.flush)]]),
    dispose: () => {},
  };
}

function accessorFrom(
  entries: ReadonlyArray<readonly [ServiceIdentifier<unknown>, unknown]>,
): ServicesAccessor {
  const services = new Map<ServiceIdentifier<unknown>, unknown>(entries);
  return {
    get: <T>(id: ServiceIdentifier<T>): T => {
      if (!services.has(id as ServiceIdentifier<unknown>)) {
        throw new Error(`missing test service ${String(id)}`);
      }
      return services.get(id as ServiceIdentifier<unknown>) as T;
    },
  };
}

function stubSessionMetadata(meta: SessionMeta): ISessionMetadata {
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    effectiveCwd: meta.cwd ?? '',
    onDidChangeMetadata: noopEvent,
    read: async () => meta,
    update: async () => {},
    updateSnapshot: async () => {},
    applyPromptMetadata: () => undefined,
    addVisibleClients: async () => undefined,
    setTitle: async () => {},
    setGeneratedTitleIfUncustomized: async () => false,
    setArchived: async () => {},
    registerAgent: async () => {},
    unregisterAgent: async () => {},
  };
}

function stubAgentLifecycle(agents: readonly IAgentScopeHandle[]): IAgentLifecycleService {
  return {
    _serviceBrand: undefined,
    registerOpeningHook: () => ({ dispose: () => {} }),
    onDidCreate: noopEvent,
    onDidCreateScope: noopEvent,
    onAgentOpened: noopEvent,
    registerClosingHook: () => ({ dispose: () => {} }),
    onAgentClosed: noopEvent,
    create: async () => stubAgentContext(agents[0]!.id, 1),
    fork: async () => stubAgentContext(agents[0]!.id, 1),
    get: (agentId: string) =>
      agents.some((agent) => agent.id === agentId) ? stubAgentContext(agentId, 1) : undefined,
    list: () => agents.map((agent) => stubAgentContext(agent.id, 1)),
    remove: async () => {},
    handleOf: (agentId: string) => agents.find((agent) => agent.id === agentId),
    adopt: (handle: IAgentScopeHandle) => stubAgentContext(handle.id, 1),
  };
}
function testManifest(sessionId: string): ExportSessionManifest {
  return {
    sessionId,
    exportedAt: '2026-01-01T00:00:00.000Z',
    kimiCodeVersion: '1.0.0-test',
    wireProtocolVersion: '1',
    os: 'test',
    nodejsVersion: 'test',
  };
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function readZipEntry(path: string, target: string): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    openZip(path, { lazyEntries: true }, (openError, zip) => {
      if (openError !== null) {
        reject(openError);
        return;
      }

      let settled = false;
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(error);
      };

      zip.once('error', fail);
      zip.on('entry', (entry) => {
        if (entry.fileName !== target) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError !== null) {
            fail(streamError);
            return;
          }
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.once('error', fail);
          stream.once('end', () => {
            if (settled) return;
            settled = true;
            zip.close();
            resolve(Buffer.concat(chunks));
          });
        });
      });
      zip.once('end', () => {
        fail(new Error(`zip entry not found: ${target}`));
      });
      zip.readEntry();
    });
  });
}
