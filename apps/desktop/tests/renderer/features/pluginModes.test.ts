// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { usePlugins } from '../../../src/renderer/client/composables/plugins/usePlugins';
import { startUiPluginHost, useUiPlugins } from '../../../src/renderer/client/plugins';
import {
  closePluginBench,
  pluginSummary,
  serverPluginsOn,
  uiPluginsOn,
} from '../client/uiPluginBench';
import { closeComposer, eventually, field, installComposerBrowser, openComposer } from './helpers/composerPage';
import { msg, screen, settle } from './helpers/dom';

const PLUGIN_SVG_DATA_URI =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PGNpcmNsZSBjeD0iOCIgY3k9IjgiIHI9IjYiIGZpbGw9IiMzYjgyZjYiLz48L3N2Zz4=';

beforeEach(() => {
  installComposerBrowser();
});

afterEach(() => {
  closeComposer();
  closePluginBench();
});

describe('Plugin declarative session modes in Composer (+ menu, / slash menu, and toolbar pill with trailing plugin icon)', () => {
  it('renders declared plugin modes with trailing owning plugin icon in + menu, / slash menu, and active toolbar pill, and syncs session modes', async () => {
    uiPluginsOn.value = true;
    serverPluginsOn.value = true;
    const summary = pluginSummary('super-agent', {
      displayName: 'SuperAgent',
      icon: PLUGIN_SVG_DATA_URI,
      ui: {
        modes: [
          {
            id: 'orchestrator',
            title: '编排模式',
            description: '将任务派发至后台隐藏会话并行执行',
            icon: 'git-branch',
            slashCommand: 'orchestrate',
            tools: ['super_dispatch_child'],
          },
        ],
      },
      interfaceLocales: {
        en: {
          'modes.orchestrator.title': 'Orchestrator Mode',
          'modes.orchestrator.description': 'Dispatch parallel subtasks',
        },
      },
    });

    const page = await openComposer({
      flags: { ui_plugins: true },
      api: {
        listPluginsState: async () => ({
          plugins: [summary],
          uiPluginsEnabled: true,
          hostVersion: '1.5.0',
        }),
      },
    });
    startUiPluginHost({ enabled: () => true });
    await usePlugins().refreshInstalledOnly();
    await settle();

    screen.getByRole('button', { name: msg('composer.addMenu') }).click();
    await settle();
    const modeItem = screen.getByRole('menuitem', {
      name: (text) => text.includes('Orchestrator Mode'),
    });
    expect(modeItem.textContent).toContain('Dispatch parallel subtasks');
    const addMenuBrand = modeItem.querySelector('[data-plugin-brand-icon]');
    expect(addMenuBrand).not.toBeNull();
    expect(addMenuBrand?.getAttribute('title')).toBe('SuperAgent');
    expect(addMenuBrand?.querySelector('img')?.getAttribute('src')).toBe(PLUGIN_SVG_DATA_URI);

    modeItem.click();
    await eventually(() => expect(screen.queryByRole('menu')).toBeNull());
    await settle();

    expect(page.updateSession).toHaveBeenCalledWith(page.sessionId, {
      pluginModes: ['super-agent:orchestrator'],
    });
    const chip = document.querySelector('[data-plugin-mode="super-agent:orchestrator"]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain('Orchestrator Mode');
    const chipBrand = chip?.querySelector('[data-plugin-mode-brand]');
    expect(chipBrand).not.toBeNull();
    expect(chipBrand?.getAttribute('title')).toBe('SuperAgent');
    expect(chipBrand?.querySelector('img')?.getAttribute('src')).toBe(PLUGIN_SVG_DATA_URI);
    expect(document.activeElement).toBe(field());

    const dismissLabel = msg('status.pluginModeDismiss', { title: 'Orchestrator Mode' });
    screen.getByRole('button', { name: dismissLabel }).click();
    await settle();

    expect(page.updateSession).toHaveBeenLastCalledWith(page.sessionId, {
      pluginModes: [],
    });
    expect(document.querySelector('[data-plugin-mode="super-agent:orchestrator"]')).toBeNull();

    await page.type('/orch');
    await eventually(() => {
      const slashBrand = document.querySelector('[data-slash-plugin-icon]');
      expect(slashBrand).not.toBeNull();
      expect(slashBrand?.getAttribute('title')).toBe('SuperAgent');
      expect(slashBrand?.querySelector('img')?.getAttribute('src')).toBe(PLUGIN_SVG_DATA_URI);
    });
    page.composer.fillDraft('');
    await settle();

    const uiPlugins = useUiPlugins();
    expect(uiPlugins.slashCommands.value).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: '/orchestrate',
          desc: 'Dispatch parallel subtasks',
          noArgs: true,
          pluginIcon: 'plugin',
          pluginIconDataUri: PLUGIN_SVG_DATA_URI,
          pluginDisplayName: 'SuperAgent',
        }),
      ]),
    );
    await expect(uiPlugins.runSlashCommand('/orchestrate')).resolves.toBe(true);
    await settle();
    expect(page.updateSession).toHaveBeenLastCalledWith(page.sessionId, {
      pluginModes: ['super-agent:orchestrator'],
    });
    expect(document.querySelector('[data-plugin-mode="super-agent:orchestrator"]')).not.toBeNull();
  });
});
