import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it } from 'vitest';

import '#/index';
import type { Scope } from '#/_base/di/scope';
import { logSeed, resolveLoggingConfig } from '#/_base/log/logConfig';
import { bootstrap } from '#/app/composition/bootstrap';
import { IProjectService } from '#/app/project/project';
import { LifecycleScope } from '#/app/scopes';
import {
  isServiceAvailableInScope,
  resolveRouteScope,
  resolveServiceRoute,
  type ServiceRouteScope,
} from '#/app/serviceRouter';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

import { stubClientIdentity } from './bootstrap/stubs';

describe('serviceRouter allowlist and scope visibility', () => {
  it('resolves only explicitly routed service names', () => {
    expect(resolveServiceRoute('sessionIndex')?.scope).toBe(LifecycleScope.App);
    expect(resolveServiceRoute('sessionMetadata')?.scope).toBe(LifecycleScope.Session);
    expect(resolveServiceRoute('agentLoopService')?.scope).toBe(LifecycleScope.Agent);
    expect(resolveServiceRoute('featureManager')).toBeUndefined();
    expect(resolveServiceRoute('__proto__')).toBeUndefined();
  });

  it.each<[
    LifecycleScope,
    ServiceRouteScope,
    boolean,
  ]>([
    [LifecycleScope.App, 'core', true],
    [LifecycleScope.App, 'workspace', true],
    [LifecycleScope.App, 'session', true],
    [LifecycleScope.App, 'agent', true],
    [LifecycleScope.Session, 'core', false],
    [LifecycleScope.Session, 'workspace', false],
    [LifecycleScope.Session, 'session', true],
    [LifecycleScope.Session, 'agent', true],
    [LifecycleScope.Agent, 'core', false],
    [LifecycleScope.Agent, 'workspace', false],
    [LifecycleScope.Agent, 'session', false],
    [LifecycleScope.Agent, 'agent', true],
  ])('service scope %s visible from %s => %s', (serviceScope, requested, expected) => {
    expect(isServiceAvailableInScope(serviceScope, requested)).toBe(expected);
  });
});

describe('resolveRouteScope against a live engine', () => {
  let app: Scope | undefined;
  let homeDir: string | undefined;

  afterEach(async () => {
    app?.dispose();
    app = undefined;
    if (homeDir !== undefined) await removeDirectory(homeDir);
    homeDir = undefined;
  });

  async function boot() {
    homeDir = await mkdtemp(join(tmpdir(), 'service-router-test-'));
    const booted = bootstrap(
      {
        homeDir,
        clientIdentity: stubClientIdentity,
        args: {},
      },
      logSeed(resolveLoggingConfig({ homeDir, env: process.env })),
    );
    app = booted.app;
    const session = await app.accessor.get(ISessionManager).create({ workDir: homeDir });
    return { root: app, session };
  }

  it('resolves core, session, lazily constructed main agent, and live subagents', async () => {
    const { root, session } = await boot();
    const sessionId = session.id;

    expect(await resolveRouteScope(root, {})).toEqual({ kind: 'core', handle: root });
    expect(await resolveRouteScope(root, { sessionId: 'missing' })).toBeUndefined();
    expect(await resolveRouteScope(root, { sessionId })).toEqual({
      kind: 'session',
      handle: session,
      sessionId,
    });

    const main = await resolveRouteScope(root, { sessionId, agentId: 'main' });
    expect(main?.kind).toBe('agent');
    expect(main?.handle.id).toBe('main');

    await session.accessor.get(IAgentLifecycleService).create({ agentId: 'child-1' });
    const child = await resolveRouteScope(root, { sessionId, agentId: 'child-1' });
    expect(child?.kind).toBe('agent');
    expect(child?.handle.id).toBe('child-1');

    expect(await resolveRouteScope(root, { sessionId, agentId: 'missing-agent' })).toBeUndefined();
  });

  it('restores a persisted subagent that is not currently live', async () => {
    const { root, session } = await boot();
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'persisted-sub' });
    await drainSessionMetadataWrites();

    const persisted = lifecycle.get('persisted-sub');
    if (persisted !== undefined) await lifecycle.remove(persisted);
    await drainSessionMetadataWrites();

    const restored = await resolveRouteScope(root, {
      sessionId: session.id,
      agentId: 'persisted-sub',
    });
    expect(restored?.kind).toBe('agent');
    expect(restored?.handle.id).toBe('persisted-sub');
  });

  it('resolves a workspace scope through the project instance manager', async () => {
    const { root } = await boot();
    const workspace = await root.accessor.get(IProjectService).resolveImplicit(homeDir!);

    const resolved = await resolveRouteScope(root, { workspaceId: workspace.id });
    expect(resolved).toEqual({ kind: 'workspace', handle: root });
  });
});
