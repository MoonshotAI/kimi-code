import { readFile } from 'node:fs/promises';

import { createTestHome, gate, kimiCliEnv, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '#/index';
import type { Scope } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { bootstrap } from '#/app/composition/bootstrap';
import { SESSION_INDEX_KEY } from '#/app/project/projectAlias';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ensureMainAgent } from '#/session/agentLifecycle/mainAgent';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { AGENT_WIRE_RECORD_KEY, createWireMetadataRecord } from '#/wire/record';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

describe('saving a new session', () => {
  let app: Scope;
  let home: Awaited<ReturnType<typeof createTestHome>>;

  beforeEach(async () => {
    home = await createTestHome('session-write-isolation');
    app = bootstrap({
      homeDir: home.dataDir,
      env: kimiCliEnv(home),
      clientIdentity: stubClientIdentity,
      args: { clientKind: 'cli' },
    }, logSeed({
      level: 'off',
      globalLogPath: join(home.dataDir, 'logs/kimi-code.log'),
      globalMaxBytes: 1024 * 1024,
      globalFiles: 1,
      sessionMaxBytes: 1024 * 1024,
      sessionFiles: 1,
    })).app;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    app.dispose();
    await app.instantiation.disposeAsync();
    await drainAppendLogRetirements();
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await drainSessionMetadataWrites();
    await drainLogCloses();
    await home.remove();
  });

  it('can finish while another session in the same workspace is still saving its journal', async () => {
    const sessions = app.accessor.get(ISessionManager);
    const other = await sessions.create({ workDir: home.workspace, sessionId: 'task-older' });
    const otherScope = other.accessor.get(ISessionContext).scope('agents/main');
    const storage = app.accessor.get(IFileSystemStorageService);
    const append = storage.append.bind(storage);
    const writing = gate();
    const allowWrite = gate();
    vi.spyOn(storage, 'append').mockImplementation(async (scope, key, data, options) => {
      if (scope === otherScope && key === AGENT_WIRE_RECORD_KEY) {
        writing.open();
        await allowWrite.wait();
      }
      await append(scope, key, data, options);
    });

    const pending = ensureMainAgent(other);
    const unblock = setTimeout(() => allowWrite.open(), TIMEOUTS.wait);
    try {
      await Promise.race([writing.wait(), pending]);
      expect(writing.isOpen).toBe(true);
      const fresh = await sessions.create({ workDir: home.workspace, sessionId: 'task', ensureMainAgent: true });
      expect(allowWrite.isOpen).toBe(false);
      const dir = fresh.accessor.get(ISessionContext).sessionDir;
      const index = await readFile(join(home.dataDir, SESSION_INDEX_KEY), 'utf8');
      expect(index.trim().split('\n').map(line => JSON.parse(line).sessionId)).toContain('task');
      expect(await readFile(join(dir, 'agents/main', AGENT_WIRE_RECORD_KEY), 'utf8')).toContain('metadata');
    } finally {
      clearTimeout(unblock);
      allowWrite.open();
      await pending;
    }
    const older = other.accessor.get(ISessionContext).sessionDir;
    expect(await readFile(join(older, 'agents/main', AGENT_WIRE_RECORD_KEY), 'utf8')).toContain('metadata');
  });

  it.for([
    { key: SESSION_INDEX_KEY, agent: 'main' },
    { key: AGENT_WIRE_RECORD_KEY, agent: 'main' },
    { key: AGENT_WIRE_RECORD_KEY, agent: 'child' },
  ])('propagates a failure writing $key when preparing $agent', async ({ key, agent }) => {
    const storage = app.accessor.get(IFileSystemStorageService);
    const append = storage.append.bind(storage);
    const failure = new Error('cannot save new session');
    vi.spyOn(storage, 'append').mockImplementation(async (scope, name, data, options) => {
      if (key === name) throw failure;
      await append(scope, name, data, options);
    });
    await expect(app.accessor.get(ISessionManager).create({
      workDir: home.workspace,
      sessionId: 'task',
      prepare: async session => {
        const scope = session.accessor.get(ISessionContext).scope(`agents/${agent}`);
        app.accessor.get(IAppendLogStore).append(scope, AGENT_WIRE_RECORD_KEY, createWireMetadataRecord());
      },
    })).rejects.toBe(failure);
  });
});
