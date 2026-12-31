import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { stringify as stringifyToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type CollectionToken, type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { ScopeActivation } from '#/_base/di/instantiation';
import { type InstantiationService } from '#/_base/di/instantiationService';
import { DisposableStore } from '#/_base/di/lifecycle';
import {
    type Scope,
} from '#/_base/di/scope';
import { TestInstantiationService, createScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { AgentProfileContribution } from '#/features/agentProfile/catalog/agentProfileContribution';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { MASTER_ENV } from '#/app/flag/experimentalConfig';
import { EXPERIMENTAL_SECTION, IFlagService } from '#/app/flag/flag';
import { IFlagRegistry } from '#/app/flag/flagRegistry';
import { FlagRegistryService } from '#/app/flag/flagRegistryService';
import { FlagService } from '#/app/flag/flagService';
import { LifecycleScope } from '#/app/scopes';
import { TOWER_FLAG_ENV } from '#/features/tower/flag';
import { TOWER_FLAG_ID } from '#/features/tower/tower';
import {
    TOWER_TOOL_CONTRIBUTIONS,
    TowerFeature,
    isTowerFeatureAssembled,
} from '#/features/tower/towerFeature';
import { ITowerRateLimitService } from '#/features/tower/towerRateLimit';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { registerTestConfigService } from '../../app/config/stubs';
import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';
import { stubFlag } from '../../app/flag/stubs';
const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IFeatureManager, new SyncDescriptor(FeatureManagerService, [[TowerFeature]]), ScopeActivation.OnScopeCreated, 'feature');
  },
};

function collectionViewOf<T>(scope: Scope, token: CollectionToken<T>): CollectionView<T> {
  return (scope.instantiation as InstantiationService).fiberHost.collectionView(token);
}

describe('TowerFeature — experimental flag gating', () => {

  it('assembles an empty unit when the tower flag is off', () => {
    const host = createScopedTestHost([[IFlagService, stubFlag(false)]], scopedTestServices);
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['tower']);
    expect(manager.contributedServices()).toHaveLength(0);
    expect(collectionViewOf(host.app, AgentProfileContribution).items).toHaveLength(0);
    const agent = host.child(LifecycleScope.Agent, 'agent-1');
    expect(collectionViewOf(agent, AgentToolContribution).items).toHaveLength(0);
    host.dispose();
  });

  it('contributes tools, profile, and rate-limit service when the tower flag is on', () => {
    const host = createScopedTestHost([
      [IFlagService, stubFlag((id) => id === TOWER_FLAG_ID)],
    ], scopedTestServices);
    const manager = host.app.accessor.get(IFeatureManager);
    expect(
      manager
        .contributedServices()
        .filter(
          (entry) => entry.scope === LifecycleScope.App && entry.id === ITowerRateLimitService,
        ),
    ).toHaveLength(1);
    const profiles = collectionViewOf(host.app, AgentProfileContribution).items;
    expect(profiles).toHaveLength(1);
    expect(profiles[0]!.sourceId).toBe('feature:tower');
    const contributedAgentServices = manager
      .contributedServices()
      .filter((entry) => entry.scope === LifecycleScope.Agent)
      .map((entry) => entry.id);
    for (const tool of TOWER_TOOL_CONTRIBUTIONS) {
      expect(contributedAgentServices).toContain(tool.id);
    }
    const agent = host.child(LifecycleScope.Agent, 'agent-1');
    const records = collectionViewOf(agent, AgentToolContribution).items;
    expect(records.map((record) => record.options.name)).toEqual(['TowerExec']);
    expect(records[0]!.options.disclosure).toBeUndefined();
    expect(
      records
        .filter((record) => record.options.when !== undefined)
        .map((record) => record.options.name),
    ).toEqual(['TowerExec']);
    host.dispose();
  });

  it('clears the assembly marker when the feature unit unloads', async () => {
    const flags = stubFlag((id) => id === TOWER_FLAG_ID);
    const host = createScopedTestHost([[IFlagService, flags]], scopedTestServices);
    const manager = host.app.accessor.get(IFeatureManager);
    expect(isTowerFeatureAssembled(flags)).toBe(true);

    await manager.unprovideUnit('tower');

    expect(isTowerFeatureAssembled(flags)).toBe(false);
    host.dispose();
  });
});

describe('TowerFeature — config-sourced flag assembly', () => {
  let disposables: DisposableStore;
  let homeDir: string;

  beforeEach(() => {
    disposables = new DisposableStore();
    homeDir = `/tmp/kimi-code-tower-assembly-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  });
  afterEach(() => disposables.dispose());

  async function makeRealFlags(preseed?: Record<string, unknown>) {
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IBootstrapService, stubBootstrap(homeDir));
    ix.stub(ILogService, stubLog());
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    registerTestConfigService(ix);
    ix.set(IFlagRegistry, new SyncDescriptor(FlagRegistryService));
    ix.set(IFlagService, new SyncDescriptor(FlagService));
    if (preseed !== undefined) {
      mkdirSync(homeDir, { recursive: true });
      writeFileSync(join(homeDir, 'config.toml'), `${stringifyToml(preseed)}\n`);
      await ix.get(IAtomicTomlDocumentStore).set('', 'config.toml', preseed);
    }
    return { config: ix.get(IConfigService), flags: ix.get(IFlagService) };
  }

  it('assembles a config-sourced flag at startup', async () => {
    const { flags } = await makeRealFlags({ experimental: { cli: { [TOWER_FLAG_ID]: true } } });
    const host = createScopedTestHost([[IFlagService, flags]], scopedTestServices);

    expect(isTowerFeatureAssembled(flags)).toBe(true);
    expect(flags.explain(TOWER_FLAG_ID)).toMatchObject({ enabled: true, source: 'config' });
    const manager = host.app.accessor.get(IFeatureManager);
    expect(
      manager
        .contributedServices()
        .filter(
          (entry) => entry.scope === LifecycleScope.App && entry.id === ITowerRateLimitService,
        ),
    ).toHaveLength(1);
    const agent = host.child(LifecycleScope.Agent, 'agent-1');
    expect(collectionViewOf(agent, AgentToolContribution).items).toHaveLength(1);
    host.dispose();
  });

  it('does not assemble on a config flip after startup — a restart is required', async () => {
    const { config, flags } = await makeRealFlags();
    const host = createScopedTestHost([[IFlagService, flags]], scopedTestServices);
    const manager = host.app.accessor.get(IFeatureManager);
    expect(manager.units().map((unit) => unit.name)).toEqual(['tower']);
    expect(isTowerFeatureAssembled(flags)).toBe(false);

    await config.set(EXPERIMENTAL_SECTION, { cli: { [TOWER_FLAG_ID]: true } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(flags.enabled(TOWER_FLAG_ID)).toBe(true);
    expect(isTowerFeatureAssembled(flags)).toBe(false);
    expect(manager.contributedServices()).toHaveLength(0);
    const agent = host.child(LifecycleScope.Agent, 'agent-1');
    expect(collectionViewOf(agent, AgentToolContribution).items).toHaveLength(0);
    host.dispose();
  });
});

describe('tower flag — resolution', () => {
  let disposables: DisposableStore;
  let homeDir: string;

  beforeEach(() => {
    disposables = new DisposableStore();
    homeDir = `/tmp/kimi-code-tower-flag-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  });
  afterEach(() => disposables.dispose());

  function makeFlags(env: Readonly<Record<string, string | undefined>> = {}) {
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IBootstrapService, stubBootstrap(homeDir, env));
    ix.stub(ILogService, stubLog());
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    registerTestConfigService(ix);
    ix.set(IFlagRegistry, new SyncDescriptor(FlagRegistryService));
    ix.set(IFlagService, new SyncDescriptor(FlagService));
    return { config: ix.get(IConfigService), flags: ix.get(IFlagService) };
  }

  it('is registered and disabled by default', () => {
    const { flags } = makeFlags();
    expect(flags.explain(TOWER_FLAG_ID)).toMatchObject({
      id: TOWER_FLAG_ID,
      env: TOWER_FLAG_ENV,
      stage: 'experimental',
      effectTiming: 'restart',
      enabled: false,
      active: false,
      source: 'default',
    });
  });

  it('is enabled by the dedicated env', () => {
    const { flags } = makeFlags({ [TOWER_FLAG_ENV]: '1' });
    expect(flags.explain(TOWER_FLAG_ID)).toMatchObject({
      enabled: true,
      source: 'env',
    });
  });

  it('uses config unless the dedicated env overrides it', async () => {
    const configured = makeFlags();
    await configured.config.set(EXPERIMENTAL_SECTION, { cli: { [TOWER_FLAG_ID]: true } });
    expect(configured.flags.explain(TOWER_FLAG_ID)).toMatchObject({
      enabled: true,
      source: 'config',
      configValue: true,
    });

    const overridden = makeFlags({ [TOWER_FLAG_ENV]: 'false' });
    await overridden.config.set(EXPERIMENTAL_SECTION, { cli: { [TOWER_FLAG_ID]: true } });
    expect(overridden.flags.explain(TOWER_FLAG_ID)).toMatchObject({
      enabled: false,
      source: 'env',
      configValue: true,
    });
  });

  it('ignores the beta master env and beta config switch because tower is experimental', async () => {
    const masterOnly = makeFlags({ [MASTER_ENV]: 'true' });
    expect(masterOnly.flags.explain(TOWER_FLAG_ID)).toMatchObject({
      enabled: false,
      source: 'default',
    });

    const betaConfigured = makeFlags();
    await betaConfigured.config.set(EXPERIMENTAL_SECTION, { cli: { beta: true } });
    expect(betaConfigured.flags.explain(TOWER_FLAG_ID)).toMatchObject({
      enabled: false,
      source: 'default',
    });

    const overridden = makeFlags({ [TOWER_FLAG_ENV]: 'true', [MASTER_ENV]: 'false' });
    expect(overridden.flags.explain(TOWER_FLAG_ID)).toMatchObject({
      enabled: true,
      source: 'env',
    });
  });
});
