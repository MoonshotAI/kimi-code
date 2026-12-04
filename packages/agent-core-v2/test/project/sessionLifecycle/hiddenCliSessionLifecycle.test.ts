import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '#/index';
import type { Scope } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { bootstrap, IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { ClientKind } from '#/app/clientKind/clientKind';
import {
  HIDDEN_CLI_SESSIONS_MARKER_KEY,
  hasHiddenCliSessions,
} from '#/app/clientKind/hiddenCliSessionMarker';
import { IProjectService } from '#/app/project/project';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

describe('hidden CLI session marker lifecycle hooks', () => {
  let homeDir: string;
  let workDir: string;
  let app: Scope | undefined;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-hidden-cli-lifecycle-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-hidden-cli-lifecycle-work-'));
  });

  afterEach(async () => {
    await disposeApp();
    await rm(homeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function disposeApp(): Promise<void> {
    if (app === undefined) return;
    app.dispose();
    await app.instantiation.disposeAsync();
    app = undefined;
    await drainAppendLogRetirements();
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await drainSessionMetadataWrites();
    await drainLogCloses();
  }

  function startApp(clientKind?: ClientKind): ISessionManager {
    app = bootstrap(
      {
        homeDir,
        clientIdentity: stubClientIdentity,
        env: { ...process.env },
        args: clientKind === undefined ? {} : { clientKind },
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
    return app.accessor.get(ISessionManager);
  }

  async function markerExists(): Promise<boolean> {
    return access(join(homeDir, 'cache', HIDDEN_CLI_SESSIONS_MARKER_KEY)).then(
      () => true,
      () => false,
    );
  }

  it('marks hidden CLI sessions after create and manual fork succeed', async () => {
    const sessions = startApp('cli');
    expect(await markerExists()).toBe(false);

    await sessions.create({ workDir, sessionId: 'session-cli' });
    expect(await markerExists()).toBe(true);
    expect(
      JSON.parse(await readFile(join(homeDir, 'cache', HIDDEN_CLI_SESSIONS_MARKER_KEY), 'utf8')),
    ).toEqual({ version: 1, has_hidden_cli_sessions: true });

    await disposeApp();
    await rm(join(homeDir, 'cache', HIDDEN_CLI_SESSIONS_MARKER_KEY), { force: true });

    const next = startApp(undefined);
    await next.fork({
      sourceSessionId: 'session-cli',
      newSessionId: 'session-cli-fork',
      clientKind: 'cli',
    });
    expect(await markerExists()).toBe(true);
  });

  it.each([undefined, 'desktop', 'desktop/rc', 'cli/web', 'cli/rc', 'vscode', 'acp'] as const)(
    'does not mark sessions created by %s',
    async (clientKind) => {
      const sessions = startApp(clientKind);
      await sessions.create({ workDir });
      expect(await markerExists()).toBe(false);
    },
  );

  it('does not mark child sessions created by CLI', async () => {
    const sessions = startApp(undefined);
    await sessions.create({ workDir, sessionId: 'session-parent', clientKind: 'desktop' });
    await sessions.createChild({
      sourceSessionId: 'session-parent',
      newSessionId: 'session-child',
      clientKind: 'cli',
    });
    expect(await markerExists()).toBe(false);
  });

  it('does not mark when a CLI fork rolls back', async () => {
    const sessions = startApp(undefined);
    await sessions.create({ workDir, sessionId: 'session-source', clientKind: 'desktop' });
    vi.spyOn(app!.accessor.get(IProjectService), 'addVisibleClients').mockRejectedValueOnce(
      new Error('projects.json write failed'),
    );

    await expect(
      sessions.fork({
        sourceSessionId: 'session-source',
        newSessionId: 'session-rolled-back',
        clientKind: 'cli',
      }),
    ).rejects.toThrow('projects.json write failed');

    expect(await markerExists()).toBe(false);
    expect(
      await hasHiddenCliSessions(
        app!.accessor.get(IAtomicDocumentStore),
        app!.accessor.get(IBootstrapService),
      ),
    ).toBe(false);
  });
});
