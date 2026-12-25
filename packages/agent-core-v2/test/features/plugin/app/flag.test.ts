import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService, isPreReleaseOrDevBootstrap } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import { BETA_MASTER_CONFIG_KEY, MASTER_ENV } from '#/app/flag/experimentalConfig';
import { EXPERIMENTAL_SECTION, IFlagService } from '#/app/flag/flag';
import {
  type ExperimentalProfile,
  type ExperimentalSurface,
  IFlagRegistry,
} from '#/app/flag/flagRegistry';
import { FlagRegistryService } from '#/app/flag/flagRegistryService';
import { FlagService } from '#/app/flag/flagService';
import { UI_PLUGINS_FLAG_ENV, UI_PLUGINS_FLAG_ID } from '#/features/plugin/app/flag';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { stubLog } from '../../../_base/log/stubs';
import { stubBootstrap, stubClientIdentity } from '../../../app/bootstrap/stubs';
import { registerTestConfigService } from '../../../app/config/stubs';

describe('ui_plugins canary stage gating', () => {
  let disposables: DisposableStore;

  beforeEach(() => {
    disposables = new DisposableStore();
  });
  afterEach(() => disposables.dispose());

  function makeFlags(options: {
    readonly version: string;
    readonly surface?: ExperimentalSurface;
    readonly profile?: ExperimentalProfile;
    readonly env?: Readonly<Record<string, string | undefined>>;
  }) {
    const surface = options.surface ?? 'desktop';
    const experimentalProfile = options.profile ?? (surface === 'desktop' ? 'desktop' : 'cli');
    const homeDir = `/tmp/kimi-code-ui-plugins-flag-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const base = stubBootstrap(homeDir, options.env ?? {}, {
      surface,
      experimentalProfile,
    });
    const bootstrap: IBootstrapService = {
      ...base,
      clientIdentity: {
        ...stubClientIdentity,
        platform: surface === 'desktop' ? 'kimi_code_desktop' : 'kimi_code_cli',
        version: options.version,
      },
    };
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IBootstrapService, bootstrap);
    ix.stub(ILogService, stubLog());
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    registerTestConfigService(ix);
    ix.set(IFlagRegistry, new SyncDescriptor(FlagRegistryService));
    ix.set(IFlagService, new SyncDescriptor(FlagService));
    return {
      bootstrap,
      config: ix.get(IConfigService),
      flags: ix.get(IFlagService),
    };
  }

  it.each([
    ['desktop', 'desktop', '1.8.0'],
    ['web', 'cli', '2.11.0'],
    ['tui', 'cli', '2.11.0'],
  ] as const)(
    'hides ui_plugins from %s Stable (%s %s) and forces it off even when shared config.toml enables it',
    async (surface, profile, version) => {
      const { bootstrap, config, flags } = makeFlags({
        version,
        surface,
        profile,
        env: { [MASTER_ENV]: '1' },
      });
      expect(isPreReleaseOrDevBootstrap(bootstrap)).toBe(false);
      expect(flags.enabled(UI_PLUGINS_FLAG_ID)).toBe(false);
      expect(flags.snapshot()[UI_PLUGINS_FLAG_ID]).toBe(false);
      expect(flags.explainAll().map((feature) => feature.id)).not.toContain(UI_PLUGINS_FLAG_ID);
      expect(flags.exposedIds()).not.toContain(UI_PLUGINS_FLAG_ID);

      await config.set(EXPERIMENTAL_SECTION, {
        cli: { [BETA_MASTER_CONFIG_KEY]: true, [UI_PLUGINS_FLAG_ID]: true },
        desktop: { [BETA_MASTER_CONFIG_KEY]: true, [UI_PLUGINS_FLAG_ID]: true },
      });

      expect(flags.enabled(UI_PLUGINS_FLAG_ID)).toBe(false);
      expect(flags.snapshot()[UI_PLUGINS_FLAG_ID]).toBe(false);
      expect(flags.enabledIds()).not.toContain(UI_PLUGINS_FLAG_ID);
      expect(flags.exposedIds()).not.toContain(UI_PLUGINS_FLAG_ID);
      expect(flags.explainAll().map((feature) => feature.id)).not.toContain(UI_PLUGINS_FLAG_ID);
      expect(flags.explain(UI_PLUGINS_FLAG_ID)).toMatchObject({
        id: UI_PLUGINS_FLAG_ID,
        stage: 'canary',
        enabled: false,
        active: false,
        source: 'default',
        configValue: true,
      });
    },
  );

  it.each([
    ['desktop', '1.8.0', '1'],
    ['web', '2.11.0', 'true'],
  ] as const)(
    'honors explicit KIMI_CODE_EXPERIMENTAL_UI_PLUGINS escape hatch on %s Stable (%s) without exposing a catalog entry',
    (surface, version, envValue) => {
      const { flags } = makeFlags({
        version,
        surface,
        env: { [UI_PLUGINS_FLAG_ENV]: envValue },
      });
      expect(flags.enabled(UI_PLUGINS_FLAG_ID)).toBe(true);
      expect(flags.snapshot()[UI_PLUGINS_FLAG_ID]).toBe(true);
      expect(flags.enabledIds()).toContain(UI_PLUGINS_FLAG_ID);
      expect(flags.explain(UI_PLUGINS_FLAG_ID)).toMatchObject({
        id: UI_PLUGINS_FLAG_ID,
        stage: 'canary',
        enabled: true,
        active: true,
        source: 'env',
      });
      expect(flags.explainAll().map((feature) => feature.id)).not.toContain(UI_PLUGINS_FLAG_ID);
      expect(flags.exposedIds()).not.toContain(UI_PLUGINS_FLAG_ID);
    },
  );

  it.each([
    ['desktop Canary', 'desktop', 'desktop', '1.9.0-canary.20261225.1', {}],
    ['web Canary', 'web', 'cli', '2.12.0-canary.1', {}],
    ['desktop Preview', 'desktop', 'desktop', '1.8.0-preview.12.1.g1234abcd', {}],
    ['dev version 0.0.0', 'desktop', 'desktop', '0.0.0', {}],
    ['local desktop dev', 'desktop', 'desktop', '1.8.0', { KIMI_DESKTOP_DEV_SUPERVISOR: '1' }],
    ['local web dev', 'web', 'cli', '2.11.0', { KIMI_CODE_DEV_SERVER: '1' }],
  ] as const)(
    'enables ui_plugins as stage "canary" by default on %s, excludes it from user experiment exposedIds, and respects debug opt-outs',
    async (_label, surface, profile, version, extraEnv) => {
      const { bootstrap, config, flags } = makeFlags({
        version,
        surface,
        profile,
        env: extraEnv,
      });
      expect(isPreReleaseOrDevBootstrap(bootstrap)).toBe(true);
      expect(flags.enabled(UI_PLUGINS_FLAG_ID)).toBe(true);
      expect(flags.snapshot()[UI_PLUGINS_FLAG_ID]).toBe(true);
      expect(flags.exposedIds()).not.toContain(UI_PLUGINS_FLAG_ID);
      expect(flags.explainAll()).toContainEqual(
        expect.objectContaining({
          id: UI_PLUGINS_FLAG_ID,
          stage: 'canary',
          effectTiming: 'immediate',
          env: UI_PLUGINS_FLAG_ENV,
          enabled: true,
          active: true,
          source: 'default',
        }),
      );

      await config.set(EXPERIMENTAL_SECTION, {
        [profile]: { [UI_PLUGINS_FLAG_ID]: false },
      });
      expect(flags.enabled(UI_PLUGINS_FLAG_ID)).toBe(false);
      expect(flags.snapshot()[UI_PLUGINS_FLAG_ID]).toBe(false);
      expect(flags.explainAll()).toContainEqual(
        expect.objectContaining({
          id: UI_PLUGINS_FLAG_ID,
          stage: 'canary',
          enabled: false,
          active: false,
          source: 'config',
          configValue: false,
        }),
      );

      const envDisabled = makeFlags({
        version,
        surface,
        profile,
        env: { ...extraEnv, [UI_PLUGINS_FLAG_ENV]: '0' },
      });
      await envDisabled.config.set(EXPERIMENTAL_SECTION, {
        [profile]: { [UI_PLUGINS_FLAG_ID]: true },
      });
      expect(envDisabled.flags.enabled(UI_PLUGINS_FLAG_ID)).toBe(false);
      expect(envDisabled.flags.explain(UI_PLUGINS_FLAG_ID)).toMatchObject({
        stage: 'canary',
        enabled: false,
        active: false,
        source: 'env',
        configValue: true,
      });
    },
  );
});
