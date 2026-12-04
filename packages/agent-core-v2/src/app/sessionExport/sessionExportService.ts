import { join, relative, resolve } from 'pathe';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { resolveGlobalLogPath } from '#/_base/log/logConfig';
import { IWireService } from '#/wire/wire';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ISessionIndex, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import {
  sessionDirOf,
  projectPersistenceScope,
} from '#/project/sessionLifecycle/internal/addressing';
import { ErrorCodes, Error2 } from '#/errors';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { buildExportManifest, type ExportSessionManifestSummary } from './manifest';
import {
  type ExportSessionPayload,
  type ExportSessionPreview,
  type ExportSessionResult,
  type ExportSessionOptions,
  type ExportSessionStats,
  ISessionExportService,
} from './sessionExport';
import { scanSessionWire } from './wire-scan';
import {
  type ExtraZipEntry,
  type SessionZipEntry,
  collectFilesRecursive,
  writeExportZip,
} from './zip';
import {
  exportErrnoCode,
  isTransientExportLockError,
  openZipSource,
  type ZipSource,
} from './file-source';
import { SESSION_PRESENCE_DIR } from '#/app/sessionPresence/sessionPresence';
import { FILE_HISTORY_BLOB_PREFIX } from '#/features/fileHistory/fileHistoryService';

const EXCLUDED_SESSION_DIRS: ReadonlySet<string> = new Set([
  FILE_HISTORY_BLOB_PREFIX,
  SESSION_PRESENCE_DIR,
]);
const SESSION_LOG_REL = 'logs/kimi-code.log';
const GLOBAL_LOG_REL = 'logs/global/kimi-code.log';
const WEB_LOG_REL = 'logs/kimi-web.jsonl';
const DESKTOP_LOG_REL = 'logs/kimi-desktop.log';

export class SessionExportService implements ISessionExportService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ISessionIndex private readonly index: ISessionIndex,
    @ISessionManager private readonly sessions: ISessionManager,
    @ILogService private readonly log: ILogService,
  ) {}

  async export(
    input: ExportSessionPayload,
    options: ExportSessionOptions = {},
  ): Promise<ExportSessionResult> {
    options.signal?.throwIfAborted();
    if (input.version.trim().length === 0) {
      throw new Error2(
        ErrorCodes.SESSION_EXPORT_MISSING_VERSION,
        'Session export requires a host version.',
        { details: { sessionId: input.sessionId } },
      );
    }

    const summary = await this.index.get(input.sessionId);
    const globalLogOnly = input.includeGlobalLog === true && input.sessionId.trim().length === 0;
    if (summary === undefined && !globalLogOnly) {
      throw new Error2(
        ErrorCodes.SESSION_NOT_FOUND,
        `Session "${input.sessionId}" does not exist`,
        { details: { sessionId: input.sessionId } },
      );
    }

    const liveSummary =
      summary === undefined
        ? {
            id: input.sessionId,
            sessionDir: join(this.bootstrap.homeDir, '.empty-session'),
          }
        : await this.flushLiveSession(summary);
    options.signal?.throwIfAborted();
    if (input.includeGlobalLog === true) {
      await this.warnIfFails('export global log flush failed', () => this.log.flush(), {
        retry: true,
      });
    }

    return exportSessionDirectory({
      request: input,
      summary: liveSummary,
      globalLogPath: resolveGlobalLogPath(this.bootstrap.homeDir),
      desktopLogPath:
        input.includeDesktopLog === true
          ? join(this.bootstrap.homeDir, 'logs', 'kimi-code-desktop.log')
          : undefined,
      webLog: options.webLog,
      signal: options.signal,
      onStats: options.onStats,
    });
  }

  async preview(sessionId: string): Promise<ExportSessionPreview | undefined> {
    const id = sessionId.trim();
    if (id.length === 0) return undefined;
    const summary = await this.index.get(id);
    if (summary === undefined) return undefined;
    const liveSummary = await this.flushLiveSession(summary);
    const files = await collectFilesRecursive(liveSummary.sessionDir, EXCLUDED_SESSION_DIRS);
    return {
      sessionId: liveSummary.id,
      sessionDir: liveSummary.sessionDir,
      files: files.map((file) => relative(liveSummary.sessionDir, file).split(/[\\/]/).join('/')),
      requestId: liveSummary.lastRequestId,
    };
  }

  private async flushLiveSession(summary: SessionSummary): Promise<ExportSessionDirectorySummary> {
    const sessionDir = sessionDirOf(
      this.bootstrap.homeDir,
      projectPersistenceScope(this.bootstrap.scope('sessions'), summary.workspaceId),
      summary.id,
    );
    let exportSummary: ExportSessionDirectorySummary = {
      id: summary.id,
      title: summary.title,
      workspaceDir: summary.cwd,
      sessionDir,
    };
    const handle = this.liveSession(summary.id);
    if (handle === undefined) {
      return exportSummary;
    }

    try {
      const metadata = handle.accessor.get(ISessionMetadata);
      await metadata.ready;
      const meta = await metadata.read();
      exportSummary = {
        id: meta.id,
        title: meta.title,
        workspaceDir: summary.cwd,
        sessionDir,
      };
    } catch (error) {
      this.log.warn('flushMetadata failed before export', { error });
    }

    await this.warnIfFails('export session log flush failed', () =>
      handle.accessor.get(ILogService).flush(),
    );
    const agents = handle.accessor.get(IAgentLifecycleService);
    for (const agent of agents.list()) {
      const agentHandle = agents.handleOf(agent.agentId);
      if (agentHandle === undefined) continue;
      await this.warnIfFails('export agent wire flush failed', () =>
        agentHandle.accessor.get(IWireService).flush(),
      );
    }
    try {
      const lastRequestId = handle.accessor
        .get(ISessionRequestAttributionService)
        .of('main').lastRequestId;
      if (lastRequestId !== undefined) {
        exportSummary = { ...exportSummary, lastRequestId };
      }
    } catch {}

    return exportSummary;
  }

  private liveSession(sessionId: string): ISessionScopeHandle | undefined {
    return this.sessions.get(sessionId);
  }

  private async warnIfFails(
    message: string,
    operation: () => Promise<void>,
    options: { readonly retry?: boolean } = {},
  ): Promise<void> {
    try {
      await operation();
      return;
    } catch (error) {
      this.log.warn(message, { error });
    }
    if (options.retry !== true) return;
    try {
      await operation();
    } catch {}
  }
}

export interface ExportSessionDirectorySummary extends ExportSessionManifestSummary {
  readonly sessionDir: string;
  readonly lastRequestId?: string;
}

export async function exportSessionDirectory(input: {
  readonly request: ExportSessionPayload;
  readonly summary: ExportSessionDirectorySummary;
  readonly globalLogPath?: string | undefined;
  readonly desktopLogPath?: string | undefined;
  readonly webLog?: string;
  readonly signal?: AbortSignal;
  readonly onStats?: (stats: ExportSessionStats) => void;
}): Promise<ExportSessionResult> {
  input.signal?.throwIfAborted();
  const sessionDir = input.summary.sessionDir;
  const sessionLogPath = join(sessionDir, SESSION_LOG_REL);
  const sessionLogSlot: OptionalLogSlot = {
    path: sessionLogPath,
    source: undefined,
    transferred: false,
  };
  const globalLogSlot: OptionalLogSlot = {
    path: input.request.includeGlobalLog === true ? input.globalLogPath : undefined,
    source: undefined,
    transferred: false,
  };
  const desktopLogSlot: OptionalLogSlot = {
    path: input.desktopLogPath,
    source: undefined,
    transferred: false,
  };
  const logSlots = [sessionLogSlot, globalLogSlot, desktopLogSlot] as const;

  let skippedFiles = 0;
  let lockRetries = 0;
  const reportStats = (): void => {
    input.onStats?.({
      ...(skippedFiles === 0 ? {} : { skippedFiles }),
      ...(lockRetries === 0 ? {} : { lockRetries }),
    });
  };
  const onLockRetry = (): void => {
    lockRetries += 1;
    reportStats();
  };
  const onSkip = (): void => {
    skippedFiles += 1;
    reportStats();
  };
  const optionalLockPolicy = {
    onRetry: onLockRetry,
    onSkip,
  };
  const openOptionalLog = async (slot: OptionalLogSlot): Promise<void> => {
    slot.source = undefined;
    slot.transferred = false;
    if (slot.path !== undefined) {
      slot.source = await openOptionalZipSource(slot.path, input.signal, optionalLockPolicy);
    }
  };

  try {
    for (const slot of logSlots) {
      await openOptionalLog(slot);
    }
    const sessionFiles = await collectFilesRecursive(sessionDir, EXCLUDED_SESSION_DIRS);
    if (
      !input.request.includeGlobalLog &&
      sessionFiles.length === 0 &&
      sessionLogSlot.source === undefined
    ) {
      throw new Error2(
        ErrorCodes.SESSION_EXPORT_NOT_FOUND,
        `Session "${input.summary.id}" has no exportable directory at "${sessionDir}"`,
        { details: { sessionId: input.summary.id, sessionDir } },
      );
    }

    const sessionScan = await scanSessionWire(sessionDir, input.signal, { onRetry: onLockRetry });
    const selectedSessionFiles = sessionFiles.filter(
      (file) =>
        file !== sessionLogPath &&
        !relative(sessionDir, file)
          .split(/[\\/]/)
          .some((part) => EXCLUDED_SESSION_DIRS.has(part)),
    );
    const bundledWebLog = input.webLog !== undefined;
    const now = new Date();
    const baseManifest = buildExportManifest({
      summary: input.summary,
      now,
      version: input.request.version,
      sessionScan,
      webLogPath: bundledWebLog ? WEB_LOG_REL : undefined,
      desktopVersion: input.request.desktopVersion,
      installSource: input.request.installSource,
      shellEnv: input.request.shellEnv,
    });
    const outputPath =
      input.request.outputPath !== undefined
        ? resolve(input.request.outputPath)
        : resolve(defaultExportZipName(input.summary.id, now));
    const staticExtras: ExtraZipEntry[] = [];
    if (input.webLog !== undefined) {
      staticExtras.push({ data: Buffer.from(input.webLog, 'utf8'), target: WEB_LOG_REL });
    }
    const omitted = new Set<string>();
    for (;;) {
      const attemptSessionFiles: SessionZipEntry[] = selectedSessionFiles.filter(
        (entry) => !omitted.has(entry),
      );
      if (sessionLogSlot.source !== undefined) {
        attemptSessionFiles.push({ path: sessionLogPath, source: sessionLogSlot.source });
        attemptSessionFiles.sort((left, right) =>
          sessionZipEntryPath(left).localeCompare(sessionZipEntryPath(right)),
        );
      }
      const attemptExtras: ExtraZipEntry[] = [...staticExtras];
      if (globalLogSlot.source !== undefined) {
        attemptExtras.push({ source: globalLogSlot.source, target: GLOBAL_LOG_REL });
      }
      if (desktopLogSlot.source !== undefined) {
        attemptExtras.push({ source: desktopLogSlot.source, target: DESKTOP_LOG_REL });
      }
      const manifest = {
        ...baseManifest,
        sessionLogPath: sessionLogSlot.source === undefined ? undefined : SESSION_LOG_REL,
        globalLogPath: globalLogSlot.source === undefined ? undefined : GLOBAL_LOG_REL,
        desktopLogPath: desktopLogSlot.source === undefined ? undefined : DESKTOP_LOG_REL,
        ...(skippedFiles === 0 ? {} : { skippedFiles }),
      };
      const writing = writeExportZip({
        outputPath,
        manifest,
        sessionDir,
        sessionFiles: attemptSessionFiles,
        extraEntries: attemptExtras,
        signal: input.signal,
        lockRetry: { onRetry: onLockRetry },
      });
      for (const slot of logSlots) {
        slot.transferred = slot.source !== undefined;
      }
      try {
        const entries = await writing;
        return {
          zipPath: outputPath,
          entries,
          sessionDir,
          manifest,
          ...(skippedFiles === 0 ? {} : { skippedFiles }),
          ...(lockRetries === 0 ? {} : { lockRetries }),
        };
      } catch (error) {
        input.signal?.throwIfAborted();
        const failed = omitted.size < MAX_SKIPPED_SESSION_FILES
          ? skippableFailedSessionFile(sessionDir, selectedSessionFiles, omitted, error)
          : undefined;
        if (failed === undefined) throw error;
        omitted.add(failed);
        onSkip();
        for (const slot of logSlots) {
          if (slot.transferred) {
            await openOptionalLog(slot);
          }
        }
      }
    }
  } finally {
    for (const slot of logSlots) {
      if (slot.source !== undefined && !slot.transferred) {
        await slot.source.close().catch(() => {});
      }
    }
  }
}

interface OptionalLogSlot {
  readonly path: string | undefined;
  source: ZipSource | undefined;
  transferred: boolean;
}

function defaultExportZipName(sessionId: string, now: Date): string {
  const shortId = sessionId.slice(0, 8);
  const timestamp = now.toISOString().replaceAll(/[-:]/g, '').replace(/T/, '-').slice(0, 15);
  return `kimi-debug-${shortId}-${timestamp}.zip`;
}

function sessionZipEntryPath(entry: SessionZipEntry): string {
  return typeof entry === 'string' ? entry : entry.path;
}

const MAX_SKIPPED_SESSION_FILES = 8;

function skippableFailedSessionFile(
  sessionDir: string,
  candidates: readonly SessionZipEntry[],
  omitted: ReadonlySet<string>,
  error: unknown,
): string | undefined {
  const code = exportErrnoCode(error);
  if (code !== 'ENOENT' && !isTransientExportLockError(error)) return undefined;
  if (!(error instanceof Error)) return undefined;
  const failedPath = (error as NodeJS.ErrnoException).path;
  if (typeof failedPath !== 'string') return undefined;
  const resolvedFailure = resolve(failedPath);
  const match = candidates.find(
    (entry): entry is string =>
      typeof entry === 'string' && !omitted.has(entry) && resolve(entry) === resolvedFailure,
  );
  if (match === undefined) return undefined;
  const rel = relative(sessionDir, match).split(/[\\/]/).join('/');
  return isCoreSessionEntry(rel) ? undefined : match;
}

function isCoreSessionEntry(relativePath: string): boolean {
  return (
    relativePath === 'wire.jsonl' ||
    relativePath === 'state.json' ||
    relativePath.startsWith('session-meta/') ||
    (relativePath.startsWith('agents/') && relativePath.endsWith('/wire.jsonl'))
  );
}

async function openOptionalZipSource(
  path: string,
  signal: AbortSignal | undefined,
  lock: { onRetry: () => void; onSkip: () => void },
): Promise<ZipSource | undefined> {
  try {
    return await openZipSource(path, signal, { onRetry: lock.onRetry });
  } catch (error) {
    signal?.throwIfAborted();
    if (exportErrnoCode(error) === 'ENOENT') return undefined;
    if (isTransientExportLockError(error)) {
      lock.onSkip();
      return undefined;
    }
    throw error;
  }
}

registerScopedService(
  LifecycleScope.App,
  ISessionExportService,
  SessionExportService,
  ScopeActivation.OnScopeCreated,
  'sessionExport',
);
