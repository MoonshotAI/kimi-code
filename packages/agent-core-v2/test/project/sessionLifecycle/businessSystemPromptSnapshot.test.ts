import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';

import '#/index';
import type { Scope, ScopeSeed } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { IAgentLoopService } from '#/agent/loop/loop';
import { bootstrap } from '#/app/composition/bootstrap';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { IBusinessSystemPromptService } from '#/app/businessSystemPrompt/businessSystemPrompt';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { ORGANIZATION_INSTRUCTIONS_HINT } from '#/app/agentProfileCatalog/organizationInstructions';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ensureMainAgent } from '#/session/agentLifecycle/mainAgent';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { ISessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshot';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

const MODEL_BINDING = { profile: 'agent', model: 'stub' } as const;

describe('business system prompt session snapshot lifecycle', () => {
  let homeDir: string;
  let workDir: string;
  let app: Scope | undefined;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-biz-snapshot-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-biz-snapshot-work-'));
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
  });

  afterEach(async () => {
    await disposeApp();
    await removeDirectory(homeDir);
    await removeDirectory(workDir);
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

  function startApp(captureForNewSession: () => Promise<string | undefined>) {
    const businessSystemPrompt: IBusinessSystemPromptService = {
      _serviceBrand: undefined,
      captureForNewSession: vi.fn(captureForNewSession),
    };
    const seeds: ScopeSeed = [
      [IBusinessSystemPromptService, businessSystemPrompt],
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
    return { sessions: app.accessor.get(ISessionManager), businessSystemPrompt };
  }

  async function readDiskMeta(sessionDir: string): Promise<SessionMeta> {
    return JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8')) as SessionMeta;
  }

  it('captures once per new session, including lazy sessions, and isolates existing sessions from refreshes', async () => {
    let current: string | undefined = 'ORG_V1_RULE';
    const { sessions, businessSystemPrompt } = startApp(async () => current);

    const first = await sessions.create({ workDir, sessionId: 'session-first' });
    expect(businessSystemPrompt.captureForNewSession).toHaveBeenCalledTimes(1);
    expect((await readDiskMeta(first.accessor.get(ISessionContext).sessionDir)).snapshot).toEqual({
      organizationInstructions: 'ORG_V1_RULE',
    });

    current = 'ORG_V2_RULE';
    const second = await sessions.create({ workDir, sessionId: 'session-second' });
    expect(businessSystemPrompt.captureForNewSession).toHaveBeenCalledTimes(2);
    expect((await readDiskMeta(second.accessor.get(ISessionContext).sessionDir)).snapshot).toEqual({
      organizationInstructions: 'ORG_V2_RULE',
    });

    const mainFirst = await ensureMainAgent(first, { binding: MODEL_BINDING });
    const firstLifecycle = first.accessor.get(IAgentLifecycleService);
    const firstHandle = firstLifecycle.handleOf(mainFirst.agentId)!;
    const firstPrompt = firstHandle.accessor.get(IAgentLoopService).getSystemPrompt();
    expect(await firstHandle.accessor.get(ISessionSnapshotService).get('organizationInstructions')).toBe('ORG_V1_RULE');
    expect(firstPrompt).not.toContain('ORG_V1_RULE');
    expect(firstPrompt).not.toContain('ORG_V2_RULE');

    const child = await firstLifecycle.create({ binding: { profile: 'coder', model: 'stub' } });
    const childHandle = firstLifecycle.handleOf(child.agentId)!;
    const childPrompt = childHandle.accessor.get(IAgentLoopService).getSystemPrompt();
    expect(await childHandle.accessor.get(ISessionSnapshotService).get('organizationInstructions')).toBe('ORG_V1_RULE');
    expect(childPrompt).not.toContain('ORG_V1_RULE');
    expect(childPrompt).not.toContain('ORG_V2_RULE');

    const mainSecond = await ensureMainAgent(second, { binding: MODEL_BINDING });
    const secondHandle = second
      .accessor.get(IAgentLifecycleService)
      .handleOf(mainSecond.agentId)!;
    const secondPrompt = secondHandle.accessor.get(IAgentLoopService).getSystemPrompt();
    expect(await secondHandle.accessor.get(ISessionSnapshotService).get('organizationInstructions')).toBe('ORG_V2_RULE');
    expect(secondPrompt).not.toContain('ORG_V1_RULE');
    expect(secondPrompt).not.toContain('ORG_V2_RULE');
    expect(businessSystemPrompt.captureForNewSession).toHaveBeenCalledTimes(2);
  });

  it('rebuilds a byte-identical system prompt for an open session after the business workspace changes', async () => {
    let current: string | undefined = 'ORG_V1_RULE';
    const { sessions, businessSystemPrompt } = startApp(async () => current);
    const open = await sessions.create({ workDir, sessionId: 'session-open' });
    const main = await ensureMainAgent(open, { binding: MODEL_BINDING });
    const loop = open.accessor.get(IAgentLifecycleService).handleOf(main.agentId)!.accessor.get(IAgentLoopService);
    const before = loop.getSystemPrompt();
    expect(before).not.toContain('ORG_V1_RULE');
    expect(await open.accessor.get(ISessionSnapshotService).get('organizationInstructions')).toBe('ORG_V1_RULE');

    current = 'ORG_V2_RULE';
    await sessions.create({ workDir, sessionId: 'session-after-switch' });
    expect(businessSystemPrompt.captureForNewSession).toHaveBeenCalledTimes(2);
    await loop.bindProfile(MODEL_BINDING);

    expect(loop.getSystemPrompt()).toBe(before);
  });

  it('copies the full session snapshot on fork without recapturing', async () => {
    const { sessions, businessSystemPrompt } = startApp(async () => 'ORG_V1_RULE');
    await sessions.create({
      workDir,
      sessionId: 'session-source',
      ensureMainAgent: true,
      mainAgentBinding: MODEL_BINDING,
    });

    const forkedMeta = await sessions.fork({
      sourceSessionId: 'session-source',
      newSessionId: 'session-fork',
    });
    expect(forkedMeta.snapshot).toEqual({ organizationInstructions: 'ORG_V1_RULE' });
    expect(businessSystemPrompt.captureForNewSession).toHaveBeenCalledTimes(1);

    const resumedFork = await sessions.resume('session-fork');
    expect(resumedFork).toBeDefined();
    const mainHandle = resumedFork!
      .accessor.get(IAgentLifecycleService)
      .handleOf('main')!;
    const prompt = mainHandle.accessor.get(IAgentLoopService).getSystemPrompt();
    expect(await mainHandle.accessor.get(ISessionSnapshotService).get('organizationInstructions')).toBe('ORG_V1_RULE');
    expect(prompt).not.toContain('ORG_V1_RULE');
    expect(businessSystemPrompt.captureForNewSession).toHaveBeenCalledTimes(1);
  });

  it('restores persisted snapshots across restart and freezes legacy sessions without one to null', async () => {
    let currentRule: string | undefined = 'ORG_V1_RULE';
    const firstRun = startApp(async () => currentRule);
    await firstRun.sessions.create({
      workDir,
      sessionId: 'session-current',
      ensureMainAgent: true,
      mainAgentBinding: MODEL_BINDING,
    });

    currentRule = undefined;
    const legacy = await firstRun.sessions.create({
      workDir,
      sessionId: 'session-legacy',
      ensureMainAgent: true,
      mainAgentBinding: MODEL_BINDING,
    });

    const legacyDir = legacy.accessor.get(ISessionContext).sessionDir;
    const legacyMeta = await readDiskMeta(legacyDir);
    delete (legacyMeta as { snapshot?: unknown }).snapshot;
    await writeFile(join(legacyDir, 'state.json'), JSON.stringify(legacyMeta), 'utf-8');

    await firstRun.sessions.close('session-current');
    await firstRun.sessions.close('session-legacy');
    await disposeApp();

    const secondRun = startApp(async () => 'ORG_V2_RULE');
    const resumedCurrent = await secondRun.sessions.resume('session-current');
    expect(resumedCurrent).toBeDefined();
    const currentMain = resumedCurrent!.accessor.get(IAgentLifecycleService).handleOf('main')!;
    expect(await currentMain.accessor.get(ISessionSnapshotService).get('organizationInstructions')).toBe('ORG_V1_RULE');
    expect(currentMain.accessor.get(IAgentLoopService).getSystemPrompt()).not.toContain('ORG_V1_RULE');

    const child = await resumedCurrent!.accessor.get(IAgentLifecycleService).create({
      binding: { profile: 'coder', model: 'stub' },
    });
    const childHandle = resumedCurrent!
      .accessor.get(IAgentLifecycleService)
      .handleOf(child.agentId)!;
    const childPrompt = childHandle.accessor.get(IAgentLoopService).getSystemPrompt();
    expect(await childHandle.accessor.get(ISessionSnapshotService).get('organizationInstructions')).toBe('ORG_V1_RULE');
    expect(childPrompt).not.toContain('ORG_V1_RULE');
    expect(childPrompt).not.toContain('ORG_V2_RULE');

    const resumedLegacy = await secondRun.sessions.resume('session-legacy');
    expect(resumedLegacy).toBeDefined();
    expect((await resumedLegacy!.accessor.get(ISessionMetadata).read()).snapshot).toEqual({
      organizationInstructions: null,
    });
    const legacyMain = resumedLegacy!.accessor.get(IAgentLifecycleService).handleOf('main')!;
    expect(await legacyMain.accessor.get(ISessionSnapshotService).get('organizationInstructions')).toBeNull();
    expect(legacyMain.accessor.get(IAgentLoopService).getSystemPrompt()).not.toContain(
      ORGANIZATION_INSTRUCTIONS_HINT,
    );

    const legacyChild = await resumedLegacy!.accessor.get(IAgentLifecycleService).create({
      binding: { profile: 'coder', model: 'stub' },
    });
    const legacyChildPrompt = resumedLegacy!
      .accessor.get(IAgentLifecycleService)
      .handleOf(legacyChild.agentId)!
      .accessor.get(IAgentLoopService)
      .getSystemPrompt();
    expect(legacyChildPrompt).not.toContain(ORGANIZATION_INSTRUCTIONS_HINT);
    expect(secondRun.businessSystemPrompt.captureForNewSession).not.toHaveBeenCalled();
  });
});
