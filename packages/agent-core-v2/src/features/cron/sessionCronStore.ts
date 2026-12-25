import type { ServicesAccessor } from '#/_base/di/instantiation';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { event2FromRecord, type Event2Class } from '#/app/event/event2';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import type { CronDeletedEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import { CRON_SECTION, DEFAULT_CRON_CONFIG, type CronConfig } from '#/features/cron/configSection';
import { CronAdd, CronCursor, CronDelete } from '#/features/cron/cronOps';
import { CRON_DELETED, IAgentCronService } from '#/features/cron/cronService';
import type { CronTask } from '#/features/cron/cronTask';
import {
  type AppendLogTruncation,
  IAppendLogStore,
} from '#/persistence/interface/appendLogStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import {
  IFileSystemStorageService,
  StorageError,
  StorageErrors,
} from '#/persistence/interface/storage';
import {
  agentScopeOf,
  projectPersistenceScope,
  sessionScopeOf,
} from '#/project/sessionLifecycle/internal/addressing';
import {
  IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '#/session/agentLifecycle/agentLifecycle';
import { Forked } from '#/session/agentLifecycle/forked';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { IEventDispatcher } from '#/state/eventDispatcher';
import {
  isNewerWireVersion,
  migrateV1_4ToV1_5,
  migrateWireRecord,
  resolveWireMigrations,
  WIRE_MIN_READER_VERSION,
  WIRE_PROTOCOL_VERSION,
} from '#/wire/migration/migration';
import {
  AGENT_WIRE_RECORD_KEY,
  assertWireRecordsReaderVersion,
  createWireMetadataRecord,
  isWireMetadataRecord,
  isWireRecord,
  type WireRecord,
} from '#/wire/record';
import { repairWireJournal } from '#/wire/repair';

const COLD_CRON_EVENT_CLASSES: Readonly<Record<string, Event2Class>> = {
  'cron.add': CronAdd,
  'cron.delete': CronDelete,
  'cron.cursor': CronCursor,
  forked: Forked,
};

const textEncoder = new TextEncoder();

export type DeleteSessionCronTaskOutcome = 'deleted' | 'job_not_found';

export async function readSessionCronConfig(accessor: ServicesAccessor): Promise<CronConfig> {
  const config = accessor.get(IConfigService);
  await config.ready;
  return config.get<CronConfig>(CRON_SECTION) ?? DEFAULT_CRON_CONFIG;
}

function mainCronWireScopeOf(
  accessor: ServicesAccessor,
  projectId: string,
  sessionId: string,
): string {
  const projectScope = projectPersistenceScope(
    accessor.get(IBootstrapService).scope('sessions'),
    projectId,
  );
  return agentScopeOf(sessionScopeOf(projectScope, sessionId), MAIN_AGENT_ID);
}

function liveMainAgentOf(
  accessor: ServicesAccessor,
  sessionId: string,
): IAgentScopeHandle | undefined {
  return getLiveSessionById(accessor, sessionId)
    ?.accessor.get(IAgentLifecycleService)
    .handleOf(MAIN_AGENT_ID);
}

function withMainAgentSerialization<T>(
  accessor: ServicesAccessor,
  sessionId: string,
  work: () => Promise<T>,
): Promise<T> {
  const lifecycle = getLiveSessionById(accessor, sessionId)?.accessor.get(IAgentLifecycleService);
  if (lifecycle?.withLifecycleSerialization !== undefined) {
    return lifecycle.withLifecycleSerialization(MAIN_AGENT_ID, work);
  }
  return work();
}

async function waitForLiveCronReplay(agent: IAgentScopeHandle): Promise<void> {
  const dispatcher = agent.accessor.get(IEventDispatcher);
  await agent.accessor.get(IAgentConversationUndoService).whenUndoSettled();
  await dispatcher.whenRestoreSettled();
  if (dispatcher.restorePhase !== 'ready') {
    throw new Error2(
      ErrorCodes.SESSION_BUSY,
      `Agent state is not ready for cron access (phase '${dispatcher.restorePhase}'); retry after restore completes`,
    );
  }
}

async function settledLiveMainCronAgentOf(
  accessor: ServicesAccessor,
  sessionId: string,
): Promise<IAgentScopeHandle | undefined> {
  const agent = liveMainAgentOf(accessor, sessionId);
  if (agent === undefined) return undefined;
  await waitForLiveCronReplay(agent);
  return liveMainAgentOf(accessor, sessionId);
}

export function settledLiveMainAgentOf(
  accessor: ServicesAccessor,
  sessionId: string,
): Promise<IAgentScopeHandle | undefined> {
  return withMainAgentSerialization(accessor, sessionId, () =>
    settledLiveMainCronAgentOf(accessor, sessionId),
  );
}

function emitPanelDeleteTelemetry(
  accessor: ServicesAccessor,
  sessionId: string,
  jobId: string,
): void {
  const base =
    getLiveSessionById(accessor, sessionId)?.accessor.get(ITelemetryService) ??
    accessor.get(ITelemetryService);
  const properties: CronDeletedEvent = { task_id: jobId, agent_id: undefined };
  base.withContext({ session_id: sessionId, agent_id: undefined }).track2(CRON_DELETED, properties);
}

function foldCronWireRecord(tasks: Map<string, CronTask>, record: WireRecord): void {
  const cls = COLD_CRON_EVENT_CLASSES[record.type];
  if (cls === undefined) return;
  const source =
    cls.agentDomain && record['agentId'] === undefined
      ? { ...record, agentId: MAIN_AGENT_ID }
      : record;
  const event = event2FromRecord(cls, source);
  if (event instanceof CronAdd) {
    tasks.set(event.task.id, event.task);
    return;
  }
  if (event instanceof CronDelete) {
    for (const id of event.ids) tasks.delete(id);
    return;
  }
  if (event instanceof CronCursor) {
    const task = tasks.get(event.id);
    if (task !== undefined) tasks.set(event.id, { ...task, lastFiredAt: event.lastFiredAt });
    return;
  }
  if (event instanceof Forked) tasks.clear();
}

async function foldColdCronWireLog(
  appendLog: IAppendLogStore,
  scope: string,
): Promise<{
  first: WireRecord | undefined;
  tasks: Map<string, CronTask>;
  truncation: AppendLogTruncation | undefined;
}> {
  const tasks = new Map<string, CronTask>();
  let first: WireRecord | undefined;
  let truncation: AppendLogTruncation | undefined;
  for await (const candidate of appendLog.read<unknown>(scope, AGENT_WIRE_RECORD_KEY, {
    onTruncate: (info) => {
      truncation ??= info;
    },
  })) {
    if (!isWireRecord(candidate)) continue;
    if (first === undefined) {
      first = candidate;
      assertWireRecordsReaderVersion([candidate]);
    }
    foldCronWireRecord(tasks, candidate);
  }
  return { first, tasks, truncation };
}

async function hasTrailingNewline(
  storage: IFileSystemStorageService,
  scope: string,
): Promise<boolean> {
  const size = await storage.size(scope, AGENT_WIRE_RECORD_KEY);
  if (size === undefined || size === 0) return false;
  for await (const chunk of storage.readStream(scope, AGENT_WIRE_RECORD_KEY, {
    start: size - 1,
    end: size - 1,
  })) {
    if (chunk.byteLength > 0) return chunk[chunk.byteLength - 1] === 0x0a;
  }
  return false;
}

async function readColdCronTasks(
  appendLog: IAppendLogStore,
  scope: string,
): Promise<CronTask[]> {
  const { tasks } = await foldColdCronWireLog(appendLog, scope);
  return [...tasks.values()];
}

export async function listSessionCronTasks(
  accessor: ServicesAccessor,
  sessionId: string,
): Promise<readonly CronTask[]> {
  return withMainAgentSerialization(accessor, sessionId, async () => {
    const agent = await settledLiveMainCronAgentOf(accessor, sessionId);
    if (agent !== undefined) return agent.accessor.get(IAgentCronService).list();
    const summary = await accessor.get(ISessionIndex).get(sessionId);
    if (summary === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
    }
    return readColdCronTasks(
      accessor.get(IAppendLogStore),
      mainCronWireScopeOf(accessor, summary.projectId, sessionId),
    );
  });
}

export async function deleteSessionCronTask(
  accessor: ServicesAccessor,
  sessionId: string,
  jobId: string,
): Promise<DeleteSessionCronTaskOutcome> {
  const manager = accessor.get(ISessionManager);
  await manager.whenResumeSettled(sessionId).catch(() => undefined);
  return manager.withLifecycleSerialization(sessionId, () =>
    withMainAgentSerialization(accessor, sessionId, async () => {
      const agent = await settledLiveMainCronAgentOf(accessor, sessionId);
      if (agent !== undefined) {
        const session = getLiveSessionById(accessor, sessionId)!;
        const writeLease = session.accessor.get(ISessionRunGate).acquire();
        try {
          const cron = agent.accessor.get(IAgentCronService);
          const dispatcher = agent.accessor.get(IEventDispatcher);
          const removed = cron.removeTasks([jobId]);
          if (removed.length === 0) {
            await dispatcher.flush();
            return 'job_not_found';
          }
          await dispatcher.flush();
          emitPanelDeleteTelemetry(accessor, sessionId, jobId);
          return 'deleted';
        } finally {
          writeLease.release();
        }
      }

      const summary = await accessor.get(ISessionIndex).get(sessionId);
      if (summary === undefined) {
        throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
      }
      const scope = mainCronWireScopeOf(accessor, summary.projectId, sessionId);
      const appendLog = accessor.get(IAppendLogStore);
      const storage = accessor.get(IFileSystemStorageService);
      const lease = accessor.get(ISessionLockService).lease(sessionId);
      try {
        const { first, tasks, truncation } = await foldColdCronWireLog(appendLog, scope);
        if (first === undefined || !tasks.has(jobId)) return 'job_not_found';
        const deletion = new CronDelete({ ids: [jobId] }).serialize();
        if (
          first.type === 'metadata' &&
          truncation === undefined &&
          (await hasTrailingNewline(storage, scope))
        ) {
          await storage.append(
            scope,
            AGENT_WIRE_RECORD_KEY,
            textEncoder.encode(`${JSON.stringify(deletion)}\n`),
            { durable: true },
          );
        } else {
          const newerWireVersion = isWireMetadataRecord(first) && isNewerWireVersion(first.protocol_version);
          const records: WireRecord[] = first.type === 'metadata' ? [] : [createWireMetadataRecord()];
          const migrations = isWireMetadataRecord(first)
            ? resolveWireMigrations(first.protocol_version)
            : [migrateV1_4ToV1_5];
          for await (const candidate of appendLog.read<unknown>(scope, AGENT_WIRE_RECORD_KEY, { onTruncate: () => {} })) {
            if (!isWireRecord(candidate)) continue;
            const migrated = migrateWireRecord(candidate, migrations);
            records.push(
              !newerWireVersion && migrated.type === 'metadata'
                ? {
                    ...migrated,
                    protocol_version: WIRE_PROTOCOL_VERSION,
                    min_protocol_version: WIRE_MIN_READER_VERSION,
                  }
                : migrated,
            );
          }
          records.push(deletion);
          if (truncation !== undefined) {
            const outcome = await repairWireJournal(
              {
                appendLog,
                storage,
                log: accessor.get(ILogService),
                telemetry: accessor.get(ITelemetryService),
              },
              scope,
              AGENT_WIRE_RECORD_KEY,
              records,
              truncation,
            );
            if (outcome !== 'repaired') {
              throw new StorageError(
                StorageErrors.codes.STORAGE_IO_FAILED,
                `failed to repair wire journal for session ${sessionId}`,
              );
            }
          } else {
            let rewriteFailure: { readonly error: unknown } | undefined;
            await appendLog.rewrite(scope, AGENT_WIRE_RECORD_KEY, records, {
              onError: (error) => {
                rewriteFailure = { error };
              },
            });
            if (rewriteFailure !== undefined) throw rewriteFailure.error;
          }
        }
        emitPanelDeleteTelemetry(accessor, sessionId, jobId);
        return 'deleted';
      } finally {
        lease.release();
      }
    }),
  );
}
