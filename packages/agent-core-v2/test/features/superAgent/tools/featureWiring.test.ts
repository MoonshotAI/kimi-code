import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CollectionToken, CollectionView } from '#/_base/di/collection';
import { ScopeActivation } from '#/_base/di/instantiation';
import type { InstantiationService } from '#/_base/di/instantiationService';
import { _clearScopedRegistryForTests, registerScopedService, type Scope } from '#/_base/di/scope';
import { createScopedTestHost } from '#/_base/di/test';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { AgentProfileContribution } from '#/app/agentProfileCatalog/agentProfileContribution';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { IFlagService } from '#/app/flag/flag';
import { LifecycleScope } from '#/app/scopes';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IFeatureAssemblyService } from '#/features/featureAssembly';
import { FeatureAssemblyService } from '#/features/featureAssemblyService';
import { _clearFeatureRecipesForTests, registerFeature } from '#/features/featureRegistry';
import {
  ISuperAgentService,
  isSuperAgentFeatureAssembled,
  SUPERAGENT_TOOL_NAMES,
  superAgentFlag,
  SuperAgentFeature,
} from '#/features/superAgent/index';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

function flagService(enabled: boolean): IFlagService {
  return {
    enabled: (id: string) => enabled && id === 'superagent',
    snapshot: () => ({}),
    enabledIds: () => [],
    exposedIds: () => [],
    explain: () => undefined,
    explainAll: () => [],
    setConfigOverrides: () => {},
  } as unknown as IFlagService;
}

function appSeeds(enabled: boolean, homeDir: string): ReadonlyArray<readonly [never, unknown]> {
  const project = { id: 'ws-1', root: '/repo' };
  const bootstrap = {
    homeDir,
    cwd: '/repo',
    getEnv: () => undefined,
  };
  const config = { ready: Promise.resolve(), get: () => undefined };
  const sessions = {
    create: () => Promise.reject(new Error('not used')),
    resume: () => Promise.resolve(undefined),
    get: () => undefined,
    close: () => Promise.resolve(),
  };
  const projects = {
    get: (id: string) => (id === 'ws-1' ? project : undefined),
    list: () => [project],
    findContaining: (cwd: string) => (cwd === '/repo' ? project : undefined),
    findByRoot: (root: string) => (root === '/repo' ? project : undefined),
  };
  return [
    [IFlagService as never, flagService(enabled)],
    [IBootstrapService as never, bootstrap],
    [IConfigService as never, config],
    [ISessionManager as never, sessions],
    [IProjectInstanceManager as never, projects],
  ];
}

function createEnvHost(home: string, envName: string) {
  const project = { id: 'ws-1', root: '/repo' };
  const envMap: Record<string, string | undefined> = { [envName]: 'secret-token' };
  const configMap: Record<string, unknown> = {
    superagent: { allowed: ['alice'], github: { repo: 'owner/repo', tokenEnv: envName } },
  };
  return createScopedTestHost([
    [IFlagService as never, flagService(true)],
    [
      IBootstrapService as never,
      {
        homeDir: home,
        cwd: '/repo',
        getEnv: (name: string) => envMap[name],
      },
    ],
    [
      IConfigService as never,
      {
        ready: Promise.resolve(),
        get: (section: string) => configMap[section],
      },
    ],
    [
      ISessionManager as never,
      {
        create: () => Promise.reject(new Error('not used')),
        resume: () => Promise.resolve(undefined),
        get: () => undefined,
        close: () => Promise.resolve(),
      },
    ],
    [
      IProjectInstanceManager as never,
      {
        get: (id: string) => (id === 'ws-1' ? project : undefined),
        list: () => [project],
        findContaining: (cwd: string) => (cwd === '/repo' ? project : undefined),
        findByRoot: (root: string) => (root === '/repo' ? project : undefined),
      },
    ],
  ]);
}

describe('SuperAgentFeature assembly', () => {
  const homes: string[] = [];

  beforeEach(() => {
    _clearScopedRegistryForTests();
    _clearFeatureRecipesForTests();
    registerScopedService(
      LifecycleScope.App,
      IFeatureManager,
      FeatureManagerService,
      ScopeActivation.OnScopeCreated,
      'feature',
    );
    registerScopedService(
      LifecycleScope.App,
      IFeatureAssemblyService,
      FeatureAssemblyService,
      ScopeActivation.OnScopeCreated,
      'features',
    );
  });

  afterEach(async () => {
    while (homes.length > 0) {
      const home = homes.pop();
      if (home !== undefined) await rm(home, { recursive: true, force: true });
    }
  });

  async function tempHome(): Promise<string> {
    const home = await mkdtemp(join(tmpdir(), 'superagent-feature-'));
    homes.push(home);
    return home;
  }

  it('contributes the service, six tools and two profiles when the flag is on', async () => {
    registerFeature(SuperAgentFeature);
    const home = await tempHome();
    const host = createScopedTestHost(appSeeds(true, home));
    try {
      const manager = host.app.accessor.get(IFeatureManager);
      expect(manager.units().map((unit) => unit.name)).toEqual(['superagent']);

      const agent = host.child(LifecycleScope.Agent, 'agent-1');
      const tools = collectionViewOf(agent, AgentToolContribution).items;
      expect(tools.map((tool) => tool.options.name).toSorted()).toEqual(
        [...SUPERAGENT_TOOL_NAMES].toSorted(),
      );
      for (const tool of tools) {
        expect(tool.options.domain).toBe('superagent');
        expect(typeof tool.options.when).toBe('function');
      }

      const profiles = collectionViewOf(host.app, AgentProfileContribution).items;
      expect(profiles).toHaveLength(1);
      expect(profiles[0]?.sourceId).toBe('feature:superagent');
      expect(
        (profiles[0]?.contribution.profiles ?? []).map((profile) => profile.name).toSorted(),
      ).toEqual(['superagent-router', 'superagent-worker']);

      const service = host.app.accessor.get(ISuperAgentService);
      expect(service.workspace).toEqual({ workspaceId: 'ws-1', root: '/repo' });
      expect(service.status().started).toBe(false);

      await service.start();
      const status = service.status();
      expect(status.started).toBe(true);
      expect(status.workspaceId).toBe('ws-1');
      expect(status.acceptMode).toBe('observe');
      expect(status.setup.ready).toBe(status.setup.problems.length === 0);
      expect(status.sources).toBe(1);
      expect(status.health.ok).toBe(true);
      expect(service.sources().map((source) => source.id)).toEqual(['inbox']);
      expect((await stat(join(home, 'superagent', 'ws-1', 'state.json'))).isFile()).toBe(true);

      await service.stop();
      expect(service.status().started).toBe(false);
    } finally {
      host.dispose();
    }
  });

  it('contributes nothing when the flag is off', async () => {
    registerFeature(SuperAgentFeature);
    const home = await tempHome();
    const host = createScopedTestHost(appSeeds(false, home));
    try {
      const manager = host.app.accessor.get(IFeatureManager);
      expect(manager.units().map((unit) => unit.name)).toEqual(['superagent']);

      const agent = host.child(LifecycleScope.Agent, 'agent-1');
      expect(collectionViewOf(agent, AgentToolContribution).items).toHaveLength(0);
      expect(collectionViewOf(host.app, AgentProfileContribution).items).toHaveLength(0);
      expect(() => host.app.accessor.get(ISuperAgentService)).toThrow();
    } finally {
      host.dispose();
    }
  });

  it('marks superAgentFlag restart-required and checks assembled state in isExposed', async () => {
    expect(superAgentFlag.effectTiming).toBe('restart');
    registerFeature(SuperAgentFeature);
    const offHome = await tempHome();
    const offSeeds = appSeeds(false, offHome);
    const offFlags = offSeeds[0]?.[1] as IFlagService;
    const offHost = createScopedTestHost(offSeeds);
    try {
      expect(isSuperAgentFeatureAssembled(offFlags)).toBe(false);
      expect(superAgentFlag.isExposed?.(offFlags)).toBe(false);
    } finally {
      offHost.dispose();
    }

    const onHome = await tempHome();
    const onSeeds = appSeeds(true, onHome);
    const onFlags = onSeeds[0]?.[1] as IFlagService;
    const onHost = createScopedTestHost(onSeeds);
    try {
      expect(isSuperAgentFeatureAssembled(onFlags)).toBe(true);
      expect(superAgentFlag.isExposed?.(onFlags)).toBe(true);
    } finally {
      onHost.dispose();
    }
  });

  it('uses bootstrap.getEnv when checking source setup problems', async () => {
    registerFeature(SuperAgentFeature);
    const home = await tempHome();
    const envName = 'CUSTOM_GH_TOKEN_FOR_TEST';
    delete process.env[envName];
    const host = createEnvHost(home, envName);
    try {
      const service = host.app.accessor.get(ISuperAgentService);
      expect(service.status().setup.problems).toEqual([]);
    } finally {
      host.dispose();
    }
  });
});
