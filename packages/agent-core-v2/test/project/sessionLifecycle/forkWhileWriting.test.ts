import { copyFile, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';

import '#/index';
import type { Scope } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { bootstrap } from '#/app/composition/bootstrap';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { ensureMainAgent } from '#/session/agentLifecycle/mainAgent';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { AGENT_WIRE_RECORD_KEY } from '#/wire/record';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

describe('forking a session while its files are being written', () => {
  let homeDir: string;
  let workDir: string;
  let app: Scope;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-fork-writing-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-fork-writing-work-'));
    app = bootstrap(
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
  });

  afterEach(async () => {
    app.dispose();
    await app.instantiation.disposeAsync();
    await drainAppendLogRetirements();
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await drainSessionMetadataWrites();
    await drainLogCloses();
    await removeDirectory(homeDir);
    await removeDirectory(workDir);
  });

  async function historyFileOf(sessionId: string): Promise<string> {
    const files = await readdir(homeDir, { recursive: true });
    return join(homeDir, files.find((file) => file.includes(sessionId) && basename(file) === AGENT_WIRE_RECORD_KEY)!);
  }

  it('forks the session when a temporary file is renamed away between listing the folder and copying it', async () => {
    const sessions = app.accessor.get(ISessionManager);
    await sessions.create({ workDir, sessionId: 'session-source' });
    const hostFs = app.accessor.get(IHostFileSystem);
    const list = hostFs.readdir.bind(hostFs);
    let replaced = false;
    vi.spyOn(hostFs, 'readdir').mockImplementation(async (path) => {
      if (basename(path) !== 'session-source' || replaced) return list(path);
      const target = join(path, 'state.json');
      const temporary = `${target}.tmp.1.abcd`;
      await copyFile(target, temporary);
      const entries = await list(path);
      await rename(temporary, target);
      replaced = true;
      return entries;
    });

    await sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-fork' });

    expect(replaced).toBe(true);
    expect(await app.accessor.get(ISessionIndex).get('session-fork')).toMatchObject({ id: 'session-fork' });
  });

  it('forks the session when a file next to its history disappears between listing the folder and copying it', async () => {
    const sessions = app.accessor.get(ISessionManager);
    await ensureMainAgent(await sessions.create({ workDir, sessionId: 'session-source' }));
    const hostFs = app.accessor.get(IHostFileSystem);
    const list = hostFs.readdir.bind(hostFs);
    let removed = false;
    vi.spyOn(hostFs, 'readdir').mockImplementation(async (path) => {
      if (removed || !(await list(path)).some((entry) => entry.name === AGENT_WIRE_RECORD_KEY)) return list(path);
      const other = join(path, 'notes.json');
      await writeFile(other, '{}');
      const entries = await list(path);
      await rm(other);
      removed = true;
      return entries;
    });

    await sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-fork' });

    expect(removed).toBe(true);
    expect(await app.accessor.get(ISessionIndex).get('session-fork')).toMatchObject({ id: 'session-fork' });
  });

  it('reports an error instead of returning a fork without history when the history file is missing while it is copied', async () => {
    const sessions = app.accessor.get(ISessionManager);
    await ensureMainAgent(await sessions.create({ workDir, sessionId: 'session-source' }));
    const hostFs = app.accessor.get(IHostFileSystem);
    const list = hostFs.readdir.bind(hostFs);
    let removed = false;
    vi.spyOn(hostFs, 'readdir').mockImplementation(async (path) => {
      const entries = await list(path);
      if (!removed && entries.some((entry) => entry.name === AGENT_WIRE_RECORD_KEY)) {
        await rm(join(path, AGENT_WIRE_RECORD_KEY));
        removed = true;
      }
      return entries;
    });

    const forked = sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-fork' });

    await expect(forked).rejects.toThrow('path does not exist');
    expect(removed).toBe(true);
  });

  it('reports an error when the history file of the session is empty', async () => {
    const sessions = app.accessor.get(ISessionManager);
    await ensureMainAgent(await sessions.create({ workDir, sessionId: 'session-source' }));
    await sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-before' });
    await writeFile(await historyFileOf('session-source'), '');

    await expect(sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-fork' })).rejects.toThrow('history file is missing or empty');
  });

  it('keeps reporting an error when a session whose history file is already gone is forked again', async () => {
    const sessions = app.accessor.get(ISessionManager);
    await ensureMainAgent(await sessions.create({ workDir, sessionId: 'session-source' }));
    await sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-before' });
    await rm(await historyFileOf('session-source'));

    const fork = () => sessions.fork({ sourceSessionId: 'session-source', newSessionId: 'session-fork' });

    await expect(fork()).rejects.toThrow('history file is missing or empty');
    await expect(fork()).rejects.toThrow('history file is missing or empty');
    expect(await app.accessor.get(ISessionIndex).get('session-fork')).toBeUndefined();
  });
});
