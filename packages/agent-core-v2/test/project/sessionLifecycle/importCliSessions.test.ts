import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '#/index';
import type { ServicesAccessor } from '#/_base/di/instantiation';
import type { Scope } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { bootstrap } from '#/app/bootstrap/bootstrap';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex, ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { getLiveSessionById } from '#/app/sessionManager/sessionLookup';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { importCliSessionsBatch } from '#/project/sessionLifecycle/importCliSessions';
import type { SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

describe('importCliSessionsBatch', () => {
  let homeDir: string;
  let workDir: string;
  let app: Scope | undefined;
  let accessor: ServicesAccessor;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-import-cli-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-import-cli-work-'));
    app = bootstrap(
      {
        homeDir,
        clientIdentity: stubClientIdentity,
        env: { ...process.env },
        args: {},
      },
      logSeed({
        level: 'off',
        globalLogPath: join(homeDir, 'logs/kimi-code.log'),
        globalMaxBytes: 1024 * 1024,
        globalFiles: 1,
        sessionMaxBytes: 1024 * 1024,
        sessionFiles: 1,
      }),
    ).app;
    accessor = app.accessor;
    await accessor.get(ISessionIndex).prepare();
  });

  afterEach(async () => {
    if (app !== undefined) {
      app.dispose();
      await app.instantiation.disposeAsync();
      app = undefined;
    }
    await drainAppendLogRetirements();
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await drainSessionMetadataWrites();
    await drainLogCloses();
    await rm(homeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function readDiskMeta(sessionId: string): Promise<SessionMeta> {
    const summary = await accessor.get(ISessionIndex).get(sessionId);
    return JSON.parse(
      await readFile(join(homeDir, 'sessions', summary!.workspaceId, sessionId, 'state.json'), 'utf8'),
    ) as SessionMeta;
  }

  const importableQuery = {
    includeArchived: true,
    clientKinds: ['cli'],
    hiddenFrom: 'desktop',
    limit: 10,
  } as const;

  it('imports a cold CLI session without materializing it, widening its project and preserving timestamps', async () => {
    const sessions = accessor.get(ISessionManager);
    await sessions.create({ workDir, sessionId: 'cli-cold', clientKind: 'cli' });
    await sessions.close('cli-cold');
    await accessor.get(ISessionIndexMirror).drain();
    const before = await readDiskMeta('cli-cold');
    expect(getLiveSessionById(accessor, 'cli-cold')).toBeUndefined();
    expect(before.visibility).toEqual(['cli']);

    const outcomes = await importCliSessionsBatch(accessor, ['cli-cold']);
    await accessor.get(ISessionIndexMirror).drain();

    expect(outcomes).toEqual([{ id: 'cli-cold', ok: true, visibility: ['cli', 'desktop'] }]);
    expect(getLiveSessionById(accessor, 'cli-cold')).toBeUndefined();
    const after = await readDiskMeta('cli-cold');
    expect(after.visibility).toEqual(['cli', 'desktop']);
    expect(after.clientKind).toBe('cli');
    expect(after.updatedAt).toBe(before.updatedAt);

    const summary = await accessor.get(ISessionIndex).get('cli-cold');
    const project = await accessor.get(IProjectService).get(summary!.workspaceId);
    expect(project?.visibility).toEqual(['cli', 'desktop']);
    expect(summary?.visibility).toEqual(['cli', 'desktop']);
    expect((await accessor.get(ISessionIndex).listByDirectory(importableQuery)).total).toBe(0);
  });

  it('imports a live CLI session idempotently and appends the widened visibility to session_index.jsonl', async () => {
    const sessions = accessor.get(ISessionManager);
    await sessions.create({ workDir, sessionId: 'cli-live', clientKind: 'cli' });

    const first = await importCliSessionsBatch(accessor, ['cli-live']);
    const second = await importCliSessionsBatch(accessor, ['cli-live']);

    expect(first).toEqual([{ id: 'cli-live', ok: true, visibility: ['cli', 'desktop'] }]);
    expect(second).toEqual([{ id: 'cli-live', ok: true, visibility: ['cli', 'desktop'] }]);
    const disk = await readDiskMeta('cli-live');
    expect(disk.visibility).toEqual(['cli', 'desktop']);
    const indexText = await readFile(join(homeDir, 'session_index.jsonl'), 'utf8');
    expect(indexText).toContain('"visibility":["cli","desktop"]');
  });

  it('keeps archived CLI sessions archived after import', async () => {
    const sessions = accessor.get(ISessionManager);
    await sessions.create({ workDir, sessionId: 'cli-archived', clientKind: 'cli' });
    await sessions.archive('cli-archived');
    await sessions.close('cli-archived');

    const outcomes = await importCliSessionsBatch(accessor, ['cli-archived']);
    expect(outcomes[0]?.ok).toBe(true);
    const disk = await readDiskMeta('cli-archived');
    expect(disk.archived).toBe(true);
    expect(disk.visibility).toEqual(['cli', 'desktop']);
  });

  it('rejects non-CLI sessions, child sessions, and missing ids without touching them', async () => {
    const sessions = accessor.get(ISessionManager);
    await sessions.create({ workDir, sessionId: 'vsc', clientKind: 'vscode' });
    await sessions.create({ workDir, sessionId: 'parent', clientKind: 'cli' });
    await sessions.createChild({
      sourceSessionId: 'parent',
      newSessionId: 'child',
      clientKind: 'cli',
    });
    await sessions.close('parent');
    await sessions.close('child');

    const outcomes = await importCliSessionsBatch(accessor, ['vsc', 'child', 'missing']);

    expect(outcomes).toEqual([
      { id: 'vsc', ok: false, reason: 'not_importable', message: 'session vsc is not an importable CLI session' },
      { id: 'child', ok: false, reason: 'not_importable', message: 'session child is not an importable CLI session' },
      { id: 'missing', ok: false, reason: 'not_found', message: 'session missing does not exist' },
    ]);
    expect((await readDiskMeta('vsc')).visibility).toEqual(['vscode']);
    expect((await readDiskMeta('child')).visibility).toEqual(['cli']);
  });

  it('leaves the session untouched when widening the parent project fails', async () => {
    const sessions = accessor.get(ISessionManager);
    await sessions.create({ workDir, sessionId: 'cli-rollback', clientKind: 'cli' });
    await sessions.close('cli-rollback');
    vi.spyOn(accessor.get(IProjectService), 'addVisibleClients').mockRejectedValueOnce(
      new Error('projects.json write failed'),
    );

    const outcomes = await importCliSessionsBatch(accessor, ['cli-rollback']);

    expect(outcomes).toEqual([
      { id: 'cli-rollback', ok: false, reason: 'error', message: 'projects.json write failed' },
    ]);
    expect((await readDiskMeta('cli-rollback')).visibility).toEqual(['cli']);
  });
});
