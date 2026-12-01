import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ISessionIndex, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import {
  ISessionPresence,
  SESSION_PRESENCE_DIR,
} from '#/app/sessionPresence/sessionPresence';
import { SessionPresenceService } from '#/app/sessionPresence/sessionPresenceService';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import {
  projectPersistenceScope,
  sessionDirOf,
} from '#/project/sessionLifecycle/internal/addressing';

const WORKSPACE_ID = 'wd_project';

describe('SessionPresenceService', () => {
  let home: string;
  let disposables: DisposableStore;
  let presence: ISessionPresence;
  let indexed: SessionSummary[];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'session-presence-'));
    indexed = [];
    disposables = new DisposableStore();
    const ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IHostFileSystem, new HostFileSystem());
        reg.definePartialInstance(IBootstrapService, { homeDir: home, scope: () => 'sessions' });
        reg.definePartialInstance(ISessionIndex, { listRecent: async () => ({ items: indexed }) });
        reg.definePartialInstance(ILogService, { warn: () => {} });
        reg.define(ISessionPresence, SessionPresenceService);
      },
    });
    presence = ix.get(ISessionPresence);
  });

  afterEach(() => {
    disposables.dispose();
    rmSync(home, { recursive: true, force: true });
  });

  function indexSession(id: string, cwd: string): string {
    indexed.push({ id, workspaceId: WORKSPACE_ID, cwd, createdAt: 0, updatedAt: 0, archived: false });
    return sessionDirOf(home, projectPersistenceScope('sessions', WORKSPACE_ID), id);
  }

  it('removes a staged marker a crash left behind and keeps a fresh one', async () => {
    const cwd = join(home, 'project');
    mkdirSync(cwd, { recursive: true });
    const sessionDir = indexSession('crashed', cwd);
    const markers = join(sessionDir, SESSION_PRESENCE_DIR);
    mkdirSync(markers, { recursive: true });
    const stale = join(markers, '123-stale.json.tmp');
    const fresh = join(markers, '456-fresh.json.tmp');
    writeFileSync(stale, '{}');
    writeFileSync(fresh, '{}');
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(stale, anHourAgo, anHourAgo);

    const result = await presence.sessionsUnder(cwd);

    expect(result).toEqual({ openSessionIds: [], closedSessionCount: 1 });
    expect(readdirSync(markers)).toEqual(['456-fresh.json.tmp']);
  });
});
