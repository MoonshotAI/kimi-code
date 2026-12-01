import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry, ConfigService } from '#/app/config/configService';
import {
  EXPERIMENTAL_SECTION,
  experimentalFromToml,
  experimentalToToml,
  IFlagService,
} from '#/app/flag/flag';
import { IFlagRegistry, type FlagDefinitionInput } from '#/app/flag/flagRegistry';
import { FlagRegistryService } from '#/app/flag/flagRegistryService';
import { FlagService, MASTER_ENV } from '#/app/flag/flagService';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../bootstrap/stubs';

const allSurfaces = { tui: 'experimental', desktop: 'experimental', web: 'experimental' } as const;

const exampleFlag: FlagDefinitionInput = {
  id: 'example_flag',
  title: 'Example flag',
  description: 'Example experimental flag used to exercise the flag registry.',
  env: 'KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG',
  stages: { tui: 'ga', desktop: 'ga', web: 'ga' },
  effectTiming: 'immediate',
};

const offFlag: FlagDefinitionInput = {
  id: 'off_flag',
  title: 'Off-by-default flag',
  description: 'Experimental flag that stays off until something turns it on.',
  env: 'KIMI_CODE_EXPERIMENTAL_OFF_FLAG',
  stages: { ...allSurfaces },
};

const betaFlag: FlagDefinitionInput = {
  id: 'beta_flag',
  title: 'Beta flag',
  description: 'Flag released through the Beta master switch.',
  env: 'KIMI_CODE_EXPERIMENTAL_BETA_FLAG',
  stages: { tui: 'beta', desktop: 'beta', web: 'beta' },
};

describe('experimental config section', () => {
  it('migrates every legacy flat key into both profile buckets', () => {
    expect(experimentalFromToml({ notify_user: true, wait_for: false })).toEqual({
      cli: { notify_user: true, wait_for: false },
      desktop: { notify_user: true, wait_for: false },
    });
  });

  it('keeps an explicit bucket value over the legacy flat key', () => {
    expect(
      experimentalFromToml({ notify_user: true, desktop: { notify_user: false } }),
    ).toEqual({
      cli: { notify_user: true },
      desktop: { notify_user: false },
    });
  });

  it('passes an already bucketed section through unchanged', () => {
    expect(experimentalFromToml({ cli: { tower: true } })).toEqual({ cli: { tower: true } });
  });

  it('writes buckets back as nested tables and drops an empty bucket', () => {
    expect(experimentalToToml({ cli: { tower: true }, desktop: {} })).toEqual({
      cli: { tower: true },
    });
  });
});

describe('FlagRegistryService', () => {
  it('registers and resolves by id', () => {
    const reg = new FlagRegistryService();
    reg.register(exampleFlag);
    expect(reg.list().map((d) => d.id)).toEqual(['example_flag']);
    expect(reg.get('example_flag')?.env).toBe('KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG');
  });

  it('returns undefined for an unknown id', () => {
    const reg = new FlagRegistryService();
    expect(reg.get('does_not_exist')).toBeUndefined();
  });

  it('throws on a duplicate id', () => {
    const reg = new FlagRegistryService();
    reg.register(exampleFlag);
    expect(() => reg.register(exampleFlag)).toThrow();
  });

  it('unregisters when the returned disposable is disposed', () => {
    const reg = new FlagRegistryService();
    const handle = reg.register(exampleFlag);
    handle.dispose();
    expect(reg.get('example_flag')).toBeUndefined();
  });
});

describe('FlagService', () => {
  let disposables: DisposableStore;
  let homeDir: string;

  beforeEach(() => {
    disposables = new DisposableStore();
    homeDir = `/tmp/kimi-code-flag-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  });
  afterEach(() => disposables.dispose());

  function makeFlags(env: Readonly<Record<string, string | undefined>> = {}) {
    const warnings: { message: string; payload: unknown }[] = [];
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IBootstrapService, stubBootstrap(homeDir, env));
    ix.stub(ILogService, {
      ...stubLog(),
      warn: (message: string, payload?: unknown) => {
        warnings.push({ message, payload });
      },
    });
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    ix.set(IFlagRegistry, new SyncDescriptor(FlagRegistryService));
    ix.set(IFlagService, new SyncDescriptor(FlagService));
    ix.get(IFlagRegistry).register(exampleFlag);
    ix.get(IFlagRegistry).register(offFlag);
    ix.get(IFlagRegistry).register(betaFlag);
    return {
      registry: ix.get(IConfigRegistry),
      flagRegistry: ix.get(IFlagRegistry),
      config: ix.get(IConfigService),
      flags: ix.get(IFlagService),
      warnings,
    };
  }

  it('registers the experimental config section downward', () => {
    const { registry } = makeFlags();
    expect(registry.getSection(EXPERIMENTAL_SECTION)).toMatchObject({
      domain: EXPERIMENTAL_SECTION,
    });
    expect(registry.getSection(EXPERIMENTAL_SECTION)?.schema).toBeDefined();
  });

  it('resolves a ga flag to on when nothing overrides it', () => {
    const { flags } = makeFlags();
    const state = flags.explain('example_flag');
    expect(state?.enabled).toBe(true);
    expect(state?.source).toBe('default');
    expect(state?.stage).toBe('ga');
    expect(flags.enabled('example_flag')).toBe(true);
  });

  it('resolves an experimental flag to off when nothing overrides it', () => {
    const { flags } = makeFlags();
    expect(flags.explain('off_flag')?.enabled).toBe(false);
    expect(flags.explain('off_flag')?.source).toBe('default');
  });

  it('returns undefined for an unregistered flag', () => {
    const { flags } = makeFlags();
    expect(flags.explain('does_not_exist')).toBeUndefined();
    expect(flags.enabled('does_not_exist')).toBe(false);
  });

  it('applies config overrides above the default', async () => {
    const { config, flags } = makeFlags();
    await config.set(EXPERIMENTAL_SECTION, { cli: { example_flag: false } });
    const state = flags.explain('example_flag');
    expect(state?.enabled).toBe(false);
    expect(state?.source).toBe('config');
    expect(state?.configValue).toBe(false);
  });

  it('lets per-feature env override config and the master env', async () => {
    const { config, flags } = makeFlags({
      KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG: 'true',
      [MASTER_ENV]: '1',
    });
    await config.set(EXPERIMENTAL_SECTION, { cli: { example_flag: false } });
    const state = flags.explain('example_flag');
    expect(state?.enabled).toBe(true);
    expect(state?.source).toBe('env');
    expect(state?.configValue).toBe(false);
  });

  it('lets per-feature env force a flag off against config and the master env', async () => {
    const { config, flags } = makeFlags({
      KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG: 'false',
      [MASTER_ENV]: '1',
    });
    await config.set(EXPERIMENTAL_SECTION, { cli: { example_flag: true } });
    const state = flags.explain('example_flag');
    expect(state?.enabled).toBe(false);
    expect(state?.source).toBe('env');
    expect(state?.configValue).toBe(true);
  });

  it('lets config override the master env', async () => {
    const { config, flags } = makeFlags({ [MASTER_ENV]: '1' });
    await config.set(EXPERIMENTAL_SECTION, { cli: { off_flag: false } });
    const state = flags.explain('off_flag');
    expect(state?.enabled).toBe(false);
    expect(state?.source).toBe('config');
    expect(state?.configValue).toBe(false);
  });

  it('lets the master env switch turn experimental flags on when nothing else is set', () => {
    const { flags } = makeFlags({ [MASTER_ENV]: '1' });
    const state = flags.explain('off_flag');
    expect(state?.enabled).toBe(true);
    expect(state?.source).toBe('master-env');
  });

  it('treats a falsy master env as unset', () => {
    const { flags } = makeFlags({ [MASTER_ENV]: '0' });
    const state = flags.explain('off_flag');
    expect(state?.enabled).toBe(false);
    expect(state?.source).toBe('default');
  });

  it('keeps a ga flag on for the master env, which only ever turns flags on', () => {
    const { flags } = makeFlags({ [MASTER_ENV]: '1' });
    expect(flags.explain('example_flag')?.enabled).toBe(true);
  });

  it('lets an explicit config value turn a ga flag off', async () => {
    const { config, flags } = makeFlags();
    await config.set(EXPERIMENTAL_SECTION, { cli: { example_flag: false } });
    expect(flags.enabled('example_flag')).toBe(false);
    expect(flags.explain('example_flag')?.source).toBe('config');
  });

  it('reads the beta master switch from config and reports it', async () => {
    const { config, flags } = makeFlags();
    expect(flags.betaState()).toMatchObject({ profile: 'cli', enabled: false, source: 'default' });
    await config.set(EXPERIMENTAL_SECTION, { cli: { beta: true } });
    expect(flags.betaState()).toMatchObject({ enabled: true, source: 'config', configValue: true });
  });

  it('turns a beta flag on through the beta master switch', async () => {
    const { config, flags } = makeFlags();
    expect(flags.enabled('beta_flag')).toBe(false);
    await config.set(EXPERIMENTAL_SECTION, { cli: { beta: true } });
    const state = flags.explain('beta_flag');
    expect(state?.enabled).toBe(true);
    expect(state?.source).toBe('beta-config');
    expect(state?.stage).toBe('beta');
  });

  it('turns a beta flag on through the master env', () => {
    const { flags } = makeFlags({ [MASTER_ENV]: '1' });
    const state = flags.explain('beta_flag');
    expect(state?.enabled).toBe(true);
    expect(state?.source).toBe('master-env');
  });

  it('lets the beta master switch win over an explicit off in config', async () => {
    const { config, flags } = makeFlags();
    await config.set(EXPERIMENTAL_SECTION, { cli: { beta: true, beta_flag: false } });
    expect(flags.enabled('beta_flag')).toBe(true);
  });

  it('falls back to config for a beta flag when the beta master switch is off', async () => {
    const { config, flags } = makeFlags();
    await config.set(EXPERIMENTAL_SECTION, { cli: { beta_flag: true } });
    const state = flags.explain('beta_flag');
    expect(state?.enabled).toBe(true);
    expect(state?.source).toBe('config');
  });

  it('resolves the profile and surface from the host identity', () => {
    const { flags } = makeFlags();
    expect(flags.profile).toBe('cli');
  });

  it('omits a flag that declares no stage for the current surface', () => {
    const { flagRegistry, flags } = makeFlags();
    flagRegistry.register({
      id: 'desktop_only',
      title: 'Desktop-only flag',
      description: 'Only meaningful on the desktop surface.',
      env: 'KIMI_CODE_EXPERIMENTAL_DESKTOP_ONLY',
      stages: { desktop: 'experimental' },
    });
    expect(flags.explainAll().map((state) => state.id)).not.toContain('desktop_only');
    expect(flags.enabled('desktop_only')).toBe(false);
    expect(flags.snapshot()['desktop_only']).toBe(false);
  });

  it('refreshes overrides when the experimental config section changes', async () => {
    const { config, flags } = makeFlags();
    expect(flags.enabled('example_flag')).toBe(true);
    await config.set(EXPERIMENTAL_SECTION, { cli: { example_flag: false } });
    expect(flags.enabled('example_flag')).toBe(false);
    await config.set(EXPERIMENTAL_SECTION, { cli: { example_flag: true } });
    expect(flags.enabled('example_flag')).toBe(true);
  });

  it('fires onDidChangeFlags when the experimental config section changes', async () => {
    const { config, flags } = makeFlags();
    let fired = 0;
    const subscription = flags.onDidChangeFlags(() => {
      fired += 1;
    });
    await config.set(EXPERIMENTAL_SECTION, { cli: { example_flag: false } });
    expect(fired).toBe(1);
    subscription.dispose();
  });

  it('ignores unrelated config section changes', async () => {
    const { config, flags } = makeFlags();
    await config.set('agent', { modelAlias: 'k2' });
    expect(flags.explain('off_flag')?.source).toBe('default');
  });

  it('supports imperative setConfigOverrides', () => {
    const { flags } = makeFlags();
    flags.setConfigOverrides({ example_flag: false });
    expect(flags.enabled('example_flag')).toBe(false);
    flags.setConfigOverrides(undefined);
    expect(flags.enabled('example_flag')).toBe(true);
  });

  it('fires onDidChangeFlags for imperative setConfigOverrides', () => {
    const { flags } = makeFlags();
    let fired = 0;
    const subscription = flags.onDidChangeFlags(() => {
      fired += 1;
    });
    flags.setConfigOverrides({ example_flag: false });
    expect(fired).toBe(1);
    subscription.dispose();
  });

  it('exposes snapshot / enabledIds / explainAll', () => {
    const { flags } = makeFlags();
    expect(flags.snapshot()).toEqual({ example_flag: true, off_flag: false, beta_flag: false });
    expect(flags.enabledIds()).toEqual(['example_flag']);
    expect(flags.explainAll().map((s) => s.id)).toEqual(['example_flag', 'off_flag', 'beta_flag']);
  });

  it('keeps a ga flag in exposedIds so it stays in session_started.experimental_flags', () => {
    const { flags } = makeFlags();
    expect(flags.exposedIds()).toEqual(['example_flag']);
  });

  it('filters enabled flags out of exposedIds when their isExposed predicate fails', () => {
    const { flagRegistry, flags } = makeFlags();
    flagRegistry.register({
      id: 'assembled_only',
      title: 'Assembled-only flag',
      description: 'Enabled but only exposed once its feature is assembled.',
      env: 'KIMI_CODE_EXPERIMENTAL_ASSEMBLED_ONLY',
      stages: { ...allSurfaces },
      isExposed: () => false,
    });
    flags.setConfigOverrides({ assembled_only: true, off_flag: true });

    expect(flags.enabledIds().toSorted()).toEqual([
      'assembled_only',
      'example_flag',
      'off_flag',
    ]);
    expect(flags.exposedIds()).toEqual(['example_flag', 'off_flag']);
    expect(flags.explain('assembled_only')?.active).toBe(false);
    expect(flags.explain('off_flag')?.active).toBe(true);
  });

  it('treats truthy env values case-insensitively', () => {
    const { flags } = makeFlags({ KIMI_CODE_EXPERIMENTAL_OFF_FLAG: 'YES' });
    expect(flags.enabled('off_flag')).toBe(true);
  });

  it('treats falsy env values case-insensitively', () => {
    const { flags } = makeFlags({ KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG: 'off' });
    expect(flags.enabled('example_flag')).toBe(false);
  });

  it('reads only the env name declared in the registry', () => {
    const { flags } = makeFlags({ KIMI_CODE_EXPERIMENTAL_UNKNOWN: 'false' });
    expect(flags.enabled('example_flag')).toBe(true);
  });

  it('ignores garbage env values', () => {
    const { flags } = makeFlags({ KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG: 'maybe' });
    expect(flags.enabled('example_flag')).toBe(true);
  });

  it('warns with the variable, original value and accepted values for garbage env', () => {
    const { flags, warnings } = makeFlags({ KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG: 'maybe' });
    expect(flags.enabled('example_flag')).toBe(true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain('KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG');
    expect(warnings[0]?.message).toContain('maybe');
    expect(warnings[0]?.message).toContain('1/true/yes/on');
    expect(warnings[0]?.message).toContain('0/false/no/off');
  });

  it('does not warn for accepted env values', () => {
    const { warnings } = makeFlags({
      KIMI_CODE_EXPERIMENTAL_EXAMPLE_FLAG: 'YES',
      [MASTER_ENV]: 'off',
    });
    expect(warnings).toHaveLength(0);
  });

  it('warns for an invalid master env value', () => {
    const { flags, warnings } = makeFlags({ [MASTER_ENV]: 'sometimes' });
    expect(flags.enabled('example_flag')).toBe(true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain(MASTER_ENV);
    expect(warnings[0]?.message).toContain('sometimes');
    expect(warnings[0]?.message).toContain('1/true/yes/on');
    expect(warnings[0]?.message).toContain('0/false/no/off');
  });

  it('ignores obsolete config ids outside the registry', async () => {
    const { config, flags } = makeFlags();
    await config.set(EXPERIMENTAL_SECTION, {
      cli: { obsolete_flag: false, example_flag: false },
    });

    expect(flags.snapshot()).toEqual({
      example_flag: false,
      off_flag: false,
      beta_flag: false,
    });
    expect(flags.explain('obsolete_flag')).toBeUndefined();
  });

  it('accepts a hyphenated config key for a registered flag id', async () => {
    const { config, flags } = makeFlags();
    await config.set(EXPERIMENTAL_SECTION, { cli: { 'off-flag': true } });
    expect(flags.enabled('off_flag')).toBe(true);
  });
});
