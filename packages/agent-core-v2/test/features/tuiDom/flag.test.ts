import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import { MASTER_ENV } from '#/app/flag/experimentalConfig';
import { EXPERIMENTAL_SECTION, IFlagService } from '#/app/flag/flag';
import { type ExperimentalSurface, IFlagRegistry } from '#/app/flag/flagRegistry';
import { FlagRegistryService } from '#/app/flag/flagRegistryService';
import { FlagService } from '#/app/flag/flagService';
import { TUI_DOM_FLAG_ENV, TUI_DOM_FLAG_ID } from '#/features/tuiDom/flag';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { registerTestConfigService } from '../../app/config/stubs';
import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';

describe('tui_dom flag', () => {
  let disposables: DisposableStore;

  beforeEach(() => {
    disposables = new DisposableStore();
  });
  afterEach(() => disposables.dispose());

  function makeFlags(env: Readonly<Record<string, string>> = {}, surface: ExperimentalSurface = 'tui') {
    const homeDir = `/tmp/kimi-code-tui-dom-flag-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IBootstrapService, stubBootstrap(homeDir, env, { surface }));
    ix.stub(ILogService, stubLog());
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    registerTestConfigService(ix);
    ix.set(IFlagRegistry, new SyncDescriptor(FlagRegistryService));
    ix.set(IFlagService, new SyncDescriptor(FlagService));
    return { config: ix.get(IConfigService), flags: ix.get(IFlagService) };
  }

  it('lists New fullscreen renderer as an off-by-default Beta feature of the TUI only', () => {
    expect(makeFlags().flags.explainAll()).toContainEqual(
      expect.objectContaining({
        id: TUI_DOM_FLAG_ID,
        title: 'New fullscreen renderer',
        description: 'Use the new rendering engine for fullscreen mode.',
        stage: 'beta',
        effectTiming: 'restart',
        env: TUI_DOM_FLAG_ENV,
        enabled: false,
      }),
    );
    for (const surface of ['desktop', 'web'] as const) {
      expect(makeFlags({}, surface).flags.explainAll().map((feature) => feature.id)).not.toContain(TUI_DOM_FLAG_ID);
    }
  });

  it.each([
    ['its own variable', { [TUI_DOM_FLAG_ENV]: '1' }],
    ['the Beta master switch', { [MASTER_ENV]: '1' }],
  ])('turns on through %s', (_source, env) => {
    expect(makeFlags(env).flags.enabled(TUI_DOM_FLAG_ID)).toBe(true);
  });

  it('turns on through the [experimental.cli] entry that /lab writes', async () => {
    const { config, flags } = makeFlags();
    await config.set(EXPERIMENTAL_SECTION, { cli: { [TUI_DOM_FLAG_ID]: true } });
    expect(flags.enabled(TUI_DOM_FLAG_ID)).toBe(true);
  });
});
