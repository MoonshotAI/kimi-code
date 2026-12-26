import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';

import '#/index';
import type { Scope, ScopeSeed } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { bootstrap } from '#/app/composition/bootstrap';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

const MODEL_BINDING = { profile: 'agent', model: 'stub' } as const;

describe('session creation disk writes', () => {
  let homeDir: string;
  let workDir: string;
  let app: Scope | undefined;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-create-writes-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-create-writes-work-'));
    await writeFile(
      join(homeDir, 'config.toml'),
      [
        'default_model = "stub"',
        '',
        '[providers.stub]',
        'type = "openai"',
        'base_url = "https://api.example.test/v1"',
        'api_key = "stub"',
        '',
        '[models.stub]',
        'provider = "stub"',
        'model = "stub"',
        'max_context_size = 10000',
        '',
      ].join('\n'),
      'utf-8',
    );
    const seeds: ScopeSeed = [
      ...logSeed({
        level: 'off',
        globalLogPath: join(homeDir, 'logs/kimi-code.log'),
        globalMaxBytes: 1024 * 1024,
        globalFiles: 1,
        sessionMaxBytes: 1024 * 1024,
        sessionFiles: 1,
      }),
    ];
    app = bootstrap({ homeDir, clientIdentity: stubClientIdentity }, seeds).app;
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
    await removeDirectory(homeDir);
    await removeDirectory(workDir);
  });

  async function readDiskMeta(sessionDir: string): Promise<SessionMeta | undefined> {
    try {
      return JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8')) as SessionMeta;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  it('writes the session document once, after the creation hook, with everything creation set', async () => {
    const docs = app!.accessor.get(IAtomicDocumentStore);
    const set = vi.spyOn(docs, 'set');
    let documentDuringPrepare: SessionMeta | undefined;

    const session = await app!.accessor.get(ISessionManager).create({
      workDir,
      sessionId: 'session-once',
      mainAgentBinding: MODEL_BINDING,
      prepare: async (handle) => {
        await handle.accessor.get(ISessionMetadata).update({ custom: { origin: 'test' } });
        documentDuringPrepare = await readDiskMeta(handle.accessor.get(ISessionContext).sessionDir);
      },
    });

    const context = session.accessor.get(ISessionContext);
    const documentWrites = set.mock.calls.filter(
      ([scope, key]) => scope === context.metaScope && key === 'state.json',
    );
    expect(documentDuringPrepare).toBeUndefined();
    expect(documentWrites).toHaveLength(1);
    expect(await readDiskMeta(context.sessionDir)).toMatchObject({
      id: 'session-once',
      custom: { origin: 'test' },
      agents: { main: { type: 'main' } },
      snapshot: { organizationInstructions: null },
    });

    const journal = (await readFile(join(context.sessionDir, 'agents/main/wire.jsonl'), 'utf-8'))
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => (JSON.parse(line) as { type: string }).type);
    expect(journal[0]).toBe('metadata');
    expect(journal).toContain('profile.bind');
  });

  it('keeps writing the session document on every change once creation has finished', async () => {
    const session = await app!.accessor.get(ISessionManager).create({ workDir, sessionId: 'session-after' });
    const context = session.accessor.get(ISessionContext);

    await session.accessor.get(ISessionMetadata).setTitle('Renamed');

    expect((await readDiskMeta(context.sessionDir))?.title).toBe('Renamed');
  });

  it('leaves no session document behind when creation fails', async () => {
    let sessionDir: string | undefined;
    await expect(
      app!.accessor.get(ISessionManager).create({
        workDir,
        sessionId: 'session-failed',
        prepare: async (handle) => {
          sessionDir = handle.accessor.get(ISessionContext).sessionDir;
          throw new Error('prepare failed');
        },
      }),
    ).rejects.toThrow('prepare failed');

    expect(sessionDir).toBeDefined();
    expect(await readDiskMeta(sessionDir!)).toBeUndefined();
  });
});
