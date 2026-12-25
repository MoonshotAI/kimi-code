import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';

import '#/index';
import type { Scope } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { bootstrap } from '#/app/composition/bootstrap';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

describe('session fork rollback', () => {
  let homeDir: string;
  let workDir: string;
  let app: Scope | undefined;

  const start = (): Scope =>
    bootstrap(
      {
        homeDir,
        clientIdentity: stubClientIdentity,
        env: { ...process.env, KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: '1' },
        args: { clientKind: 'cli' },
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

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-fork-rollback-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-fork-rollback-work-'));
  });

  afterEach(async () => {
    if (app !== undefined) {
      app.dispose();
      await app.instantiation.disposeAsync();
      app = undefined;
      await drainAppendLogRetirements();
      await drainSessionIndexMirror();
      await drainQueryStoreDisposals();
      await drainSessionMetadataWrites();
      await drainLogCloses();
    }
    await removeDirectory(homeDir);
    await removeDirectory(workDir);
  });

  it('leaves no session index entry when widening the project visibility fails', async () => {
    app = start();
    const sessions = app.accessor.get(ISessionManager);
    const index = app.accessor.get(ISessionIndex);
    expect((await index.prepare()).state).toBe('ready');
    await sessions.create({ workDir, sessionId: 'session-source' });
    vi.spyOn(app.accessor.get(IProjectService), 'addVisibleClients').mockRejectedValueOnce(
      new Error('projects.json write failed'),
    );

    await expect(
      sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-fork', clientKind: 'desktop' }),
    ).rejects.toThrow('projects.json write failed');

    expect(await index.get('session-fork')).toBeUndefined();
    expect((await index.listRecent({})).items.map((summary) => summary.id)).toEqual(['session-source']);
  });

  it('forks a session while a temporary file of its folder disappears', async () => {
    app = start();
    const sessions = app.accessor.get(ISessionManager);
    await sessions.create({ workDir, sessionId: 'session-source' });
    const hostFs = app.accessor.get(IHostFileSystem);
    const readdir = hostFs.readdir.bind(hostFs);
    const gone = { name: 'state.json.tmp.1', isFile: true, isDirectory: false };
    vi.spyOn(hostFs, 'readdir').mockImplementation(async (path) => {
      const entries = await readdir(path);
      return path.endsWith('session-source') ? [...entries, gone] : entries;
    });

    await sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-fork' });

    expect(await app.accessor.get(ISessionIndex).get('session-fork')).toMatchObject({ id: 'session-fork' });
  });
});
