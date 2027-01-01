import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isError2 } from '#/_base/errors/errors';
import { currentProcessLiveness } from '#/_base/utils/processLiveness';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { SessionLockChangedEvent, SessionLockHolder } from '#/persistence/interface/sessionLock';
import {
  SESSION_LOCK_ENV,
  SessionLockService,
} from '#/persistence/backends/node-fs/sessionLockService';
import { noopLogger } from '../../../wire/stubs';

const mocks = vi.hoisted(() => ({
  execFileSync: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: mocks.execFileSync,
}));

const SID = 'session-1';

function bootstrapStub(
  homeDir: string,
  platform = 'test_client',
  env: Record<string, string> = {},
  userAgentSuffix?: string,
): IBootstrapService {
  return {
    homeDir,
    clientIdentity: { productName: 'test', version: '0.0.0', platform, userAgentSuffix },
    getEnv: (name: string) => env[name],
  } as IBootstrapService;
}

function lockPath(homeDir: string, sessionId: string): string {
  return join(homeDir, 'locks', 'sessions', `${sessionId}.lock`);
}

function readLockFile(homeDir: string, sessionId: string): SessionLockHolder {
  return JSON.parse(readFileSync(lockPath(homeDir, sessionId), 'utf8')) as SessionLockHolder;
}

describe('SessionLockService', () => {
  let homeDir: string;
  let serviceA: SessionLockService;
  let serviceB: SessionLockService;

  beforeEach(() => {
    mocks.execFileSync.mockReturnValue('S\n');
    homeDir = mkdtempSync(join(tmpdir(), 'session-lock-'));
    serviceA = new SessionLockService(bootstrapStub(homeDir, 'client_a'), noopLogger);
    serviceB = new SessionLockService(bootstrapStub(homeDir, 'client_b'), noopLogger);
  });

  afterEach(() => {
    serviceA.dispose();
    serviceB.dispose();
    rmSync(homeDir, { recursive: true, force: true });
    mocks.execFileSync.mockReset();
  });

  it('hold publishes a lock and release removes it', () => {
    serviceA.hold(SID);
    expect(existsSync(lockPath(homeDir, SID))).toBe(true);
    const holder = readLockFile(homeDir, SID);
    expect(holder.pid).toBe(process.pid);
    expect(holder.clientIdentity).toBe('client_a');
    expect(holder.liveness).toBe(currentProcessLiveness());
    serviceA.release(SID);
    expect(existsSync(lockPath(homeDir, SID))).toBe(false);
  });

  it('hold is re-entrant within the same process', () => {
    serviceA.hold(SID);
    expect(() => serviceA.hold(SID)).not.toThrow();
    const lease = serviceA.lease(SID);
    expect(() => serviceA.hold(SID)).not.toThrow();
    lease.release();
    serviceA.release(SID);
    expect(existsSync(lockPath(homeDir, SID))).toBe(false);
  });

  it('throws session.occupied with holder details when another client holds the lock', () => {
    serviceA.hold(SID);
    let caught: unknown;
    try {
      serviceB.hold(SID);
    } catch (error) {
      caught = error;
    }
    expect(isError2(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe('session.occupied');
    const holder = (caught as { details?: { holder?: SessionLockHolder } }).details?.holder;
    expect(holder?.clientIdentity).toBe('client_a');
    expect(holder?.pid).toBe(process.pid);
    expect(serviceB.held(SID)).toBe(false);
  });

  it.each([
    {
      platform: 'kimi_code_cli',
      userAgentSuffix: undefined,
      displayName: 'Kimi Code CLI',
    },
    {
      platform: 'kimi_code_desktop',
      userAgentSuffix: undefined,
      displayName: 'Kimi Code Desktop',
    },
    {
      platform: 'kimi_code_cli',
      userAgentSuffix: 'web',
      displayName: 'Kimi Code Web',
    },
    {
      platform: 'kimi_code_vscode',
      userAgentSuffix: undefined,
      displayName: 'Kimi Code for VS Code',
    },
  ])('names $displayName in the occupied error', ({ platform, userAgentSuffix, displayName }) => {
    const lockingService = new SessionLockService(
      bootstrapStub(homeDir, platform, {}, userAgentSuffix),
      noopLogger,
    );
    try {
      lockingService.hold(SID);
      expect(() => {
        serviceB.hold(SID);
      }).toThrowError(
        `This session is in use by another ${displayName} instance. Stop the session in that instance or exit it, then try again.`,
      );
    } finally {
      lockingService.dispose();
    }
  });

  it('reclaims a lock whose owner is dead', () => {
    const stale: SessionLockHolder = {
      version: 1,
      token: 'dead-token',
      pid: 1,
      hostname: '',
      startedAt: 0,
      clientIdentity: 'ghost',
    };
    serviceA.hold('warmup');
    serviceA.release('warmup');
    writeFileSync(lockPath(homeDir, SID), JSON.stringify(stale), { mode: 0o600 });
    expect(() => serviceA.hold(SID)).not.toThrow();
    expect(readLockFile(homeDir, SID).token).not.toBe('dead-token');
    serviceA.release(SID);
  });

  it.skipIf(process.platform === 'win32')('reclaims a lock whose owner is a zombie', () => {
    const stale: SessionLockHolder = {
      version: 1,
      token: 'zombie-token',
      pid: process.pid,
      hostname: '',
      startedAt: Date.now(),
      clientIdentity: 'ghost',
    };
    serviceA.hold('warmup');
    serviceA.release('warmup');
    writeFileSync(lockPath(homeDir, SID), JSON.stringify(stale), { mode: 0o600 });
    const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true);
    mocks.execFileSync.mockReturnValue('Z\n');
    try {
      expect(() => serviceA.hold(SID)).not.toThrow();
      expect(readLockFile(homeDir, SID).token).not.toBe('zombie-token');
      expect(mocks.execFileSync).toHaveBeenCalled();
      serviceA.release(SID);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('reclaims a lock whose pid now belongs to a process started after it', () => {
    const reused: SessionLockHolder = {
      version: 1,
      token: 'reused-token',
      pid: process.pid,
      hostname: '',
      startedAt: Date.now() - 60_000,
      clientIdentity: 'ghost',
      liveness: 'kimi-code-live-0-00000000000000000000000000000000',
    };
    serviceA.hold('warmup');
    serviceA.release('warmup');
    writeFileSync(lockPath(homeDir, SID), JSON.stringify(reused), { mode: 0o600 });
    const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true);
    mocks.execFileSync.mockReturnValue('S    00:10\n');
    try {
      expect(() => serviceA.hold(SID)).not.toThrow();
      expect(readLockFile(homeDir, SID).token).not.toBe('reused-token');
      serviceA.release(SID);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('reclaims a lock from another hostname even when its pid is locally alive', () => {
    const foreign: SessionLockHolder = {
      version: 1,
      token: 'foreign-token',
      pid: process.pid,
      hostname: 'definitely-not-this-host',
      startedAt: Date.now(),
      clientIdentity: 'ghost',
    };
    serviceA.hold('warmup');
    serviceA.release('warmup');
    writeFileSync(lockPath(homeDir, SID), JSON.stringify(foreign), { mode: 0o600 });
    expect(() => serviceA.hold(SID)).not.toThrow();
    expect(readLockFile(homeDir, SID).token).not.toBe('foreign-token');
    serviceA.release(SID);
  });

  it('does not expose a force-evict or takeover API on the lock service', () => {
    expect('takeover' in serviceA).toBe(false);
    expect('evict' in serviceA).toBe(false);
    serviceB.hold(SID);
    expect(serviceB.held(SID)).toBe(true);
    expect(existsSync(lockPath(homeDir, SID))).toBe(true);
    serviceB.release(SID);
  });

  it('skips the lock file when KIMI_CODE_SESSION_LOCK is off', () => {
    const unlocked = new SessionLockService(
      bootstrapStub(homeDir, 'client_c', { [SESSION_LOCK_ENV]: '0' }),
      noopLogger,
    );
    serviceB.hold(SID);
    expect(() => unlocked.hold(SID)).not.toThrow();
    expect(unlocked.held(SID)).toBe(true);
    unlocked.release(SID);
    expect(existsSync(lockPath(homeDir, SID))).toBe(true);
    serviceB.release(SID);
    unlocked.dispose();
  });

  it('a lease keeps the lock through release until it is released', () => {
    const lease = serviceA.lease(SID);
    serviceA.hold(SID);
    serviceA.release(SID);
    expect(existsSync(lockPath(homeDir, SID))).toBe(true);
    expect(() => serviceB.hold(SID)).toThrowError(/in use by another Kimi Code process/);
    lease.release();
    expect(existsSync(lockPath(homeDir, SID))).toBe(false);
    expect(() => serviceB.hold(SID)).not.toThrow();
    serviceB.release(SID);
  });

  it('continues without a lock when the lock directory is not writable', () => {
    const blockedHome = join(homeDir, 'blocked');
    writeFileSync(blockedHome, 'not a directory');
    const degraded = new SessionLockService(bootstrapStub(blockedHome), noopLogger);
    expect(() => degraded.hold(SID)).not.toThrow();
    expect(degraded.held(SID)).toBe(true);
    expect(() => degraded.release(SID)).not.toThrow();
    degraded.dispose();
  });

  describe('while its lock file cannot be read', () => {
    function blockReads(): () => void {
      const read = readFileSync;
      let refused = 0;
      const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((path: string, encoding: 'utf8') => {
        if (normalize(path) === lockPath(homeDir, SID)) {
          refused++;
          throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
        }
        return read(path, encoding);
      }) as typeof readFileSync);
      return () => {
        spy.mockRestore();
        expect(refused).toBeGreaterThan(0);
      };
    }

    it('keeps a session it holds', () => {
      serviceA.hold(SID);
      const { token } = readLockFile(homeDir, SID);

      const unblock = blockReads();
      expect(serviceA.held(SID)).toBe(true);
      expect(serviceA.tryHold(SID)).toBe(true);
      unblock();

      expect(readLockFile(homeDir, SID).token).toBe(token);
      expect(serviceB.tryHold(SID)).toBe(false);
    });

    it('can hold a session again that it released meanwhile', () => {
      serviceA.hold(SID);
      const unblock = blockReads();
      serviceA.release(SID);
      unblock();

      expect(serviceA.tryHold(SID)).toBe(true);
      expect(serviceB.tryHold(SID)).toBe(false);
      serviceA.release(SID);
      expect(existsSync(lockPath(homeDir, SID))).toBe(false);
    });
  });

  it('releases held locks when the process exit hook fires', () => {
    const onSpy = vi.spyOn(process, 'on');
    const offSpy = vi.spyOn(process, 'off');
    try {
      serviceA.hold(SID);
      serviceA.hold('other');
      expect(existsSync(lockPath(homeDir, SID))).toBe(true);
      const exitCalls = onSpy.mock.calls.filter(([event]) => event === 'exit');
      expect(exitCalls).toHaveLength(1);
      const exitListener = exitCalls[0]?.[1] as () => void;
      exitListener();
      expect(existsSync(lockPath(homeDir, SID))).toBe(false);
      expect(existsSync(lockPath(homeDir, 'other'))).toBe(false);
      expect(offSpy.mock.calls.filter(([event]) => event === 'exit')).toHaveLength(1);
    } finally {
      onSpy.mockRestore();
      offSpy.mockRestore();
    }
  });
});

describe('SessionLockService handoff and safe release primitives', () => {
  let homeDir: string;
  let serviceA: SessionLockService;
  let serviceB: SessionLockService;

  beforeEach(() => {
    mocks.execFileSync.mockReturnValue('S\n');
    homeDir = mkdtempSync(join(tmpdir(), 'session-lock-ho-'));
    serviceA = new SessionLockService(bootstrapStub(homeDir, 'client_a'), noopLogger);
    serviceB = new SessionLockService(bootstrapStub(homeDir, 'client_b'), noopLogger);
  });

  afterEach(() => {
    serviceA.dispose();
    serviceB.dispose();
    rmSync(homeDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function handoffPath(sessionId = SID): string {
    return `${lockPath(homeDir, sessionId)}.handoff`;
  }

  function writeHandoff(overrides: Record<string, unknown> = {}): void {
    mkdirSync(join(homeDir, 'locks', 'sessions'), { recursive: true });
    writeFileSync(
      handoffPath(),
      JSON.stringify({
        targetPid: process.ppid,
        targetStartedAt: Date.now(),
        hostname: os.hostname(),
        requestId: 'req-1',
        expiresAt: Date.now() + 30_000,
        ...overrides,
      }),
      { mode: 0o600 },
    );
  }

  it('peekHolder returns a live external holder without acquiring or deleting the lock', () => {
    expect(serviceA.peekHolder(SID)).toBeUndefined();
    serviceB.hold(SID);
    const peeked = serviceA.peekHolder(SID);
    expect(peeked?.pid).toBe(process.pid);
    expect(peeked?.clientIdentity).toBe('client_b');
    expect(serviceA.held(SID)).toBe(false);
    expect(existsSync(lockPath(homeDir, SID))).toBe(true);
    serviceB.release(SID);
    expect(serviceA.peekHolder(SID)).toBeUndefined();
  });

  it('peekHolder ignores a lock whose owner pid is dead', () => {
    mkdirSync(join(homeDir, 'locks', 'sessions'), { recursive: true });
    writeFileSync(
      lockPath(homeDir, SID),
      JSON.stringify({
        version: 1,
        token: 'dead-token',
        pid: 99_999_999,
        hostname: os.hostname(),
        startedAt: Date.now(),
        clientIdentity: 'ghost',
      }),
    );
    expect(serviceA.peekHolder(SID)).toBeUndefined();
  });

  it('releaseForHandoff unpublishes even when leases remain and old lease release cannot remove a later holder lock', () => {
    serviceA.hold(SID);
    const lease = serviceA.lease(SID);
    const secondLease = serviceA.lease(SID);
    expect(serviceA.held(SID)).toBe(true);

    expect(serviceA.releaseForHandoff(SID)).toBe(true);
    expect(existsSync(lockPath(homeDir, SID))).toBe(false);
    expect(serviceA.held(SID)).toBe(false);

    serviceB.hold(SID);
    const bToken = readLockFile(homeDir, SID).token;
    lease.release();
    secondLease.release();
    expect(readLockFile(homeDir, SID).token).toBe(bToken);
    serviceB.release(SID);
  });

  it('claim rejects non-target claimants while a live target handoff is active and lets the target pid claim', () => {
    writeHandoff();
    expect(() => serviceA.hold(SID)).toThrowError(expect.objectContaining({ code: 'session.occupied' }));
    expect(existsSync(lockPath(homeDir, SID))).toBe(false);

    writeHandoff({ targetPid: process.pid });
    expect(() => serviceA.hold(SID)).not.toThrow();
    serviceA.release(SID);
  });

  it('claim ignores expired or dead-target handoffs and cleans them up', () => {
    writeHandoff({ expiresAt: Date.now() - 1_000 });
    expect(() => serviceA.hold(SID)).not.toThrow();
    expect(existsSync(handoffPath())).toBe(false);
    serviceA.release(SID);

    writeHandoff({ targetPid: 99_999_999 });
    expect(() => serviceB.hold(SID)).not.toThrow();
    expect(existsSync(handoffPath())).toBe(false);
    serviceB.release(SID);
  });

  it('claim rechecks handoff after publishing and withdraws a lock that lost a handoff race', () => {
    serviceA.hold('warmup');
    serviceA.release('warmup');
    const originalLink = fs.linkSync.bind(fs);
    const linkSpy = vi.spyOn(fs, 'linkSync').mockImplementation((src, dest) => {
      originalLink(src, dest);
      writeHandoff();
    });
    try {
      expect(() => serviceA.hold(SID)).toThrowError(expect.objectContaining({ code: 'session.occupied' }));
      expect(existsSync(lockPath(homeDir, SID))).toBe(false);
    } finally {
      linkSpy.mockRestore();
    }
  });

  it('forceClaimLocal evicts a live same-host lock and clears a conflicting handoff reservation', () => {
    serviceB.hold(SID);
    writeHandoff({ targetPid: process.ppid });
    expect(serviceA.tryHold(SID)).toBe(false);

    expect(serviceA.forceClaimLocal(SID)).toBe(true);
    expect(serviceA.held(SID)).toBe(true);
    expect(readLockFile(homeDir, SID).clientIdentity).toBe('client_a');
    expect(existsSync(handoffPath())).toBe(false);
    expect(serviceB.held(SID)).toBe(false);
    expect(serviceB.tryHold(SID)).toBe(false);
  });

  it('forceClaimLocal refuses to evict a lock owned by another host', () => {
    mkdirSync(join(homeDir, 'locks', 'sessions'), { recursive: true });
    writeFileSync(
      lockPath(homeDir, SID),
      JSON.stringify({
        version: 1,
        token: 'remote-token',
        pid: 12345,
        hostname: 'other-host',
        startedAt: Date.now(),
        clientIdentity: 'remote',
      }),
    );

    expect(serviceA.forceClaimLocal(SID)).toBe(false);
    expect(serviceA.held(SID)).toBe(false);
    expect(readLockFile(homeDir, SID).token).toBe('remote-token');
  });

  it('sessionOccupiedError strips token and liveness from public holder details', () => {
    serviceB.hold(SID);
    let caught: unknown;
    try {
      serviceA.hold(SID);
    } catch (error) {
      caught = error;
    }
    const holder = (caught as { details?: { holder?: Record<string, unknown> } }).details?.holder;
    expect(holder).toBeDefined();
    expect(holder).not.toHaveProperty('token');
    expect(holder).not.toHaveProperty('liveness');
    expect(holder).toMatchObject({ pid: process.pid, clientIdentity: 'client_b' });
    expect(holder?.['clientDisplayName']).toBeUndefined();
    serviceB.release(SID);
  });

  describe('onDidChange', () => {
    it('emits remote acquired and released once per transition without echoing local idle release', async () => {
      const events: SessionLockChangedEvent[] = [];
      const sub = serviceA.onDidChange((event) => {
        if (event.sessionId === SID) events.push(event);
      });
      try {
        serviceB.hold(SID);
        await vi.waitFor(() => expect(events).toHaveLength(1));
        expect(events[0]).toMatchObject({
          sessionId: SID,
          writable: false,
          local: false,
          holder: { clientIdentity: 'client_b' },
        });

        serviceB.release(SID);
        await vi.waitFor(() => expect(events).toHaveLength(2));
        expect(events[1]).toMatchObject({ sessionId: SID, writable: true, local: false });
        expect(events[1]?.holder).toBeUndefined();

        serviceA.hold(SID);
        serviceA.release(SID);
        const third = new SessionLockService(bootstrapStub(homeDir, 'client_c'), noopLogger);
        try {
          third.hold(SID);
          await vi.waitFor(() => expect(events).toHaveLength(3));
          expect(events[2]).toMatchObject({ sessionId: SID, writable: false, local: false, holder: { clientIdentity: 'client_c' } });
          third.release(SID);
          await vi.waitFor(() => expect(events).toHaveLength(4));
          expect(events[3]).toMatchObject({ sessionId: SID, writable: true, local: false });
        } finally {
          third.dispose();
        }
      } finally {
        sub.dispose();
      }
    });

    it('emits local acquired when claiming a remote-held lock and remote released to the evicted holder', async () => {
      serviceB.hold(SID);
      const eventsA: SessionLockChangedEvent[] = [];
      const eventsB: SessionLockChangedEvent[] = [];
      const subA = serviceA.onDidChange((event) => {
        if (event.sessionId === SID) eventsA.push(event);
      });
      const subB = serviceB.onDidChange((event) => {
        if (event.sessionId === SID) eventsB.push(event);
      });
      try {
        await vi.waitFor(() => expect(eventsA).toHaveLength(1));
        expect(eventsA[0]?.writable).toBe(false);
        expect(eventsB).toHaveLength(0);

        expect(serviceA.forceClaimLocal(SID)).toBe(true);
        expect(eventsA.at(-1)).toMatchObject({ writable: true, local: true });
        await vi.waitFor(() => expect(eventsB.some((event) => !event.local && !event.writable)).toBe(true));

        serviceA.release(SID);
        await vi.waitFor(() => expect(eventsB.some((event) => !event.local && event.writable)).toBe(true));
      } finally {
        subA.dispose();
        subB.dispose();
      }
    });

    it('emits released when a remote holder process dies without unlinking', async () => {
      serviceB.hold(SID);
      const events: SessionLockChangedEvent[] = [];
      const sub = serviceA.onDidChange((event) => {
        if (event.sessionId === SID) events.push(event);
      });
      try {
        await vi.waitFor(() => expect(events).toHaveLength(1));
        expect(events[0]?.writable).toBe(false);

        mocks.execFileSync.mockReturnValue('Z 00:01\n');
        writeFileSync(lockPath(homeDir, SID), JSON.stringify(readLockFile(homeDir, SID)));
        await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 4_000 });
        expect(events[1]).toMatchObject({ sessionId: SID, writable: true, local: false });
      } finally {
        sub.dispose();
        serviceB.dispose();
      }
    });
  });
});
