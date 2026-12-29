import type { PluginSummary } from '@moonshot-ai/kimi-code-sdk/lite';
import { Text, TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PluginsPanelComponent,
  type PluginsPanelSelection,
} from '#/tui/components/dialogs/plugins-selector';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';
import { setEditorSlot } from '#/tui/tui-state';
import type { PluginMarketplaceEntry } from '#/utils/plugin-marketplace';

import {
  asLines,
  blurToEditor,
  click,
  elementTexts,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  type Screen,
  type Shown,
} from '../../../helpers/element-parity';

const ALT_Z = '\u001Bz';
const CTRL_C = '\u0003';
const CTRL_D = '\u0004';
const ESC = '\u001B';
const LEFT = '\u001B[D';
const SHIFT_TAB = '\u001B[Z';

const INSTALLED: readonly PluginSummary[] = [
  {
    id: 'alpha',
    displayName: 'Alpha Plugin',
    version: '1.0.0',
    enabled: true,
    state: 'ok',
    skillCount: 2,
    mcpServerCount: 1,
    enabledMcpServerCount: 1,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'custom',
    installedAt: '2026-06-01T00:00:00.000Z',
  },
  {
    id: 'beta',
    displayName: 'Beta Plugin',
    version: '2.0.0',
    enabled: false,
    state: 'ok',
    skillCount: 1,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'custom',
    installedAt: '2026-06-01T00:00:00.000Z',
  },
];

const MARKET: readonly PluginMarketplaceEntry[] = [
  {
    id: 'kimi-data',
    displayName: 'Kimi Data',
    tier: 'official',
    version: '3.0.0',
    platforms: ['darwin', 'linux', 'win32'],
    source: 'https://example.test/kimi-data.zip',
    cliDescription: 'Official data connector',
  },
  {
    id: 'partner-pack',
    displayName: 'Partner Pack',
    tier: 'curated',
    version: '1.2.0',
    platforms: ['darwin', 'linux', 'win32'],
    source: 'https://example.test/partner.zip',
    cliDescription: 'Curated partner tools',
  },
];

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountPlugins(panel: PluginsPanelComponent, width = 92): Promise<Screen> {
  const screen = await showOnDomHost(panel, { width, height: 32 });
  screen.state.ui.setShowHardwareCursor(true);
  screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  screen.vt.sendInput('\u001B[?1;2c');
  await settle(screen);
  activeScreens.push(screen);
  return screen;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  while (activeScreens.length > 0) {
    activeScreens.pop()?.state.ui.stop();
  }
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

async function panelRows(height: number, tabs: number, lines: boolean, width = 60): Promise<string[]> {
  const panel = new PluginsPanelComponent({
    installed: INSTALLED,
    terminalRows: () => height,
    onSelect: vi.fn(),
    onCancel: vi.fn(),
  });
  panel.setMarketplace(MARKET, 'https://example.test');
  const shown: Shown = lines ? asLines(panel) : panel;
  const screen = await showOnDomHost(shown, { width, height });
  activeScreens.push(screen);
  for (let tab = 0; tab < tabs; tab++) screen.vt.sendInput('\t');
  await settle(screen);
  return screen.vt.getViewport().map((row) => row.trimEnd());
}

const isRule = (row: string): boolean => /^ ?─+$/.test(row);

async function openPlugins() {
  const selections: PluginsPanelSelection[] = [];
  const requestedMarket = vi.fn();
  const panel = new PluginsPanelComponent({
    installed: [...INSTALLED],
    onSelect: (selection) => selections.push(selection),
    onCancel: vi.fn(),
    onRequestMarketplace: requestedMarket,
  });
  expect(DOM_ELEMENT in panel).toBe(true);
  const screen = await mountPlugins(panel);
  pastClickGuard(screen);
  return { screen, panel, selections, requestedMarket };
}

describe('PluginsPanelComponent on TuiDomScreen', () => {
  it('shows a description whole beside the scroll bar in a terminal too short for the panel', async () => {
    const cliDescription = Array.from({ length: 30 }, (_, index) => `w${String(100 + index)}`).join(' ');
    const panel = new PluginsPanelComponent({
      installed: [],
      terminalRows: () => 14,
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    panel.setMarketplace([{ ...MARKET[0]!, cliDescription }], 'https://example.test');
    const screen = await showOnDomHost(panel, { width: 60, height: 14 });
    activeScreens.push(screen);
    screen.vt.sendInput('\t');
    await settle(screen);
    const rows = screen.vt.getViewport();
    expect(rows.some((row) => row[58] === '┃')).toBe(true);
    const shown = rows.filter((row) => /^ {5}w\d/u.test(row)).map((row) => row.slice(5, 58).trim());
    expect(shown.length).toBeGreaterThan(0);
    expect(cliDescription.startsWith(shown.join(' '))).toBe(true);
  });

  it('lists the same plugins when rows below it leave the panel too little room', async () => {
    const description = 'Coordinate several agents that work on one task at the same time and report back';
    const installed = Array.from({ length: 6 }, (_, index) => ({
      ...INSTALLED[0]!,
      displayName: `Plugin ${String(index)}`,
      description: description.slice(0, 30 + index * 10),
    }));
    const panel = new PluginsPanelComponent({
      installed,
      terminalRows: () => 18,
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    const screen = await showOnDomHost(panel, { width: 64, height: 18 });
    activeScreens.push(screen);
    const { state, vt } = screen;
    const below = new Text('', 0, 0);
    state.activityContainer.addChild(below);
    const listed = (rows: number): string[] => {
      below.setText('row\n'.repeat(rows).trimEnd());
      state.ui.renderNow();
      return elementTexts(screen).filter((text) => text.includes('Plugin '));
    };
    for (let width = 64; width >= 40; width--) {
      vt.resize(width, 18);
      const plugins = listed(0);
      expect(plugins.length).toBeGreaterThan(0);
      for (const rows of [1, 2, 3, 4]) {
        expect(listed(rows), `${String(rows)} rows at ${String(width)} columns`).toEqual(plugins);
      }
    }
  });

  it.each([0, 1, 2, 3])('is as tall as the line-drawn panel on tab %i', async (tabs) => {
    const rows = await panelRows(42, tabs, false, 120);
    expect(rows.filter(isRule)).toHaveLength(2);
    expect(rows).toEqual(await panelRows(42, tabs, true, 120));
  });

  it.each([0, 1, 2, 3])('keeps its bottom rule in a short terminal on tab %i', async (tabs) => {
    expect((await panelRows(20, tabs, false)).filter(isRule)).toHaveLength(2);
  });

  it('selects the plugin under the pointer and opens its details with a click', async () => {
    const { screen, selections } = await openPlugins();
    const row = screen.vt.getViewport().findIndex((r) => r.includes('Beta Plugin'));
    const idleBg = screen.vt.getCell(10, row).bg;
    pointer(35, 'Beta Plugin')(screen);
    await settle(screen);
    expect(screen.vt.getViewport()[row]).toContain('❯ Beta Plugin');
    expect(screen.vt.getCell(10, row).bg).not.toBe(idleBg);

    click('Beta Plugin')(screen);
    await settle(screen);
    expect(selections).toEqual([{ kind: 'details', id: 'beta' }]);
  });

  it('loads the marketplace on a click on its tab, and installs the clicked plugin', async () => {
    const { screen, panel, selections, requestedMarket } = await openPlugins();
    const rows = screen.vt.getViewport();
    const tabRowY = rows.findIndex((r) => r.includes('Official') && r.includes('Custom'));
    const officialX = rows[tabRowY]!.indexOf('Official');
    const idleTabBg = screen.vt.getCell(officialX, tabRowY).bg;
    pointer(35, 'Official')(screen);
    await settle(screen);
    expect(screen.vt.getCell(officialX, tabRowY).bg).not.toBe(idleTabBg);

    click('Official')(screen);
    await settle(screen);
    expect(requestedMarket).toHaveBeenCalledOnce();
    expect(screen.vt.getViewport().join('\n')).toContain('Loading marketplace…');

    panel.setMarketplace(MARKET, 'https://example.test/catalog.json');
    await settle(screen);
    click('Kimi Data')(screen);
    await settle(screen);
    expect(selections).toEqual([{ kind: 'install', entry: MARKET[0] }]);
    click('Curated')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Partner Pack');
  });

  it('shows the new name and description of a listed plugin, and installs the new entry', async () => {
    const { screen, panel, selections } = await openPlugins();
    panel.setMarketplace(MARKET, 'https://example.test/catalog.json');
    click('Official')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Kimi Data');

    const renamed = { ...MARKET[0]!, displayName: 'Kimi Tables', cliDescription: 'Reads your tables' };
    panel.setMarketplace([renamed, MARKET[1]!], 'https://example.test/catalog.json');
    await settle(screen);
    const shown = screen.vt.getViewport().join('\n');
    expect(shown).toContain('Kimi Tables');
    expect(shown).toContain('Reads your tables');
    expect(shown).not.toContain('Kimi Data');
    click('Kimi Tables')(screen);
    await settle(screen);
    expect(selections).toEqual([{ kind: 'install', entry: renamed }]);
  });

  it('shows the new name and MCP servers of an installed plugin', async () => {
    const { screen, panel } = await openPlugins();
    expect(screen.vt.getViewport().join('\n')).toContain('MCP 1/1');
    panel.setInstalled([{ ...INSTALLED[0]!, displayName: 'Alpha Renamed', mcpServerCount: 2 }, INSTALLED[1]!]);
    await settle(screen);
    const shown = screen.vt.getViewport().join('\n');
    expect(shown).toContain('Alpha Renamed');
    expect(shown).toContain('MCP 1/2');
  });

  it('draws the marks of the cut tabs in the color of the tabs', async () => {
    const { screen } = await openPlugins();
    screen.vt.resize(30, 32);
    screen.vt.sendInput('\t');
    await settle(screen);
    const rows = screen.vt.getViewport();
    const tabRowY = rows.findIndex((row) => row.includes(' Official '));
    const mutedColor = Number.parseInt(darkColors.textMuted.slice(1), 16);
    expect(rows[tabRowY]).toMatch(/ >\s*$/);
    expect(screen.vt.getCell(rows[tabRowY]!.lastIndexOf('>'), tabRowY).fg).toBe(mutedColor);
  });

  it('installs from the typed path with Enter, and Shift+Tab goes back to the list', async () => {
    const { screen, panel, selections } = await openPlugins();
    const { document } = screen.state.ui as TuiDomScreen;
    panel.setMarketplace(MARKET, 'https://example.test/catalog.json');
    click('Custom')(screen);
    await settle(screen);
    expect(document.activeElement).toBeInstanceOf(Input);
    screen.vt.sendInput('/tmp/你好');
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(selections).toEqual([{ kind: 'install-source', source: '/tmp/你好' }]);

    screen.vt.sendInput(SHIFT_TAB);
    await settle(screen);
    expect(document.activeElement).toBeNull();
    expect(screen.vt.getViewport().join('\n')).toContain('Partner Pack');
  });

  it('keeps its colors without the focus', async () => {
    const { screen } = await openPlugins();
    const titleY = screen.vt.getViewport().findIndex((r) => r.includes('Plugins'));
    const focusedTitleCell = screen.vt.getCell(3, titleY);
    blurToEditor(screen);
    await settle(screen);
    expect(screen.vt.getCell(3, titleY)).toEqual(focusedTitleCell);
  });

  describe('the URL on the Custom tab', () => {
    const onSelect = vi.fn();
    const onCancel = vi.fn();

    beforeEach(() => {
      onSelect.mockClear();
      onCancel.mockClear();
    });

    async function openCustomTab(): Promise<{ panel: PluginsPanelComponent; screen: Screen; press: (...keys: string[]) => Promise<void> }> {
      const panel = new PluginsPanelComponent({ installed: INSTALLED, initialTab: 'custom', onSelect, onCancel });
      const screen = await mountPlugins(panel);
      screen.state.ui.setShowHardwareCursor(false);
      await settle(screen);
      return {
        panel,
        screen,
        press: async (...keys) => {
          for (const data of keys) screen.vt.sendInput(data);
          await settle(screen);
        },
      };
    }

    const url = (screen: Screen): string | undefined =>
      /│\s+> (.*?)\s*│/.exec(screen.vt.getViewport().find((row) => /│\s+> /.test(row)) ?? '')?.[1];

    const caretCells = ({ vt }: Screen): { x: number; y: number }[] =>
      Array.from({ length: vt.rows * vt.columns }, (_, cell) => ({
        x: cell % vt.columns,
        y: Math.floor(cell / vt.columns),
      })).filter(({ x, y }) => vt.getCell(x, y).inverse);

    const replacePanel = ({ state }: Screen, shown: Shown): void => {
      setEditorSlot(state, shown);
      state.ui.setFocus(shown);
      state.ui.requestRender();
    };

    it.each([
      {
        during: 'the progress shown in the panel',
        start: ({ panel }: { panel: PluginsPanelComponent }) => {
          panel.setInstalling('/tmp/plugin');
        },
        fail: ({ panel }: { panel: PluginsPanelComponent }) => {
          panel.clearInstalling();
        },
        shown: 'Installing /tmp/plugin…',
      },
      {
        during: 'the trust question in place of the panel',
        start: ({ screen }: { screen: Screen }) => {
          replacePanel(screen, asLines(new PluginsPanelComponent({ installed: [], onSelect, onCancel })));
        },
        fail: ({ panel, screen }: { panel: PluginsPanelComponent; screen: Screen }) => {
          replacePanel(screen, panel);
        },
        shown: 'No plugins installed.',
      },
    ])('keeps the text, the caret and the undo history over $during when an install fails', async ({ start, fail, shown }) => {
      const { panel, screen, press } = await openCustomTab();
      await press('/tmp/plugin', LEFT, LEFT, '\r');
      expect(onSelect).toHaveBeenLastCalledWith({ kind: 'install-source', source: '/tmp/plugin' });
      const caret = caretCells(screen);
      expect(caret).toHaveLength(1);

      start({ panel, screen });
      await settle(screen);
      const installing = screen.vt.getViewport().join('\n');
      expect(installing).toContain(shown);
      expect(installing).not.toContain('Install from a GitHub URL');
      expect(caretCells(screen)).toEqual([]);

      fail({ panel, screen });
      await settle(screen);
      expect(caretCells(screen)).toEqual(caret);
      await press('X');
      expect(url(screen)).toBe('/tmp/plugXin');
      await press(ALT_Z);
      expect(url(screen)).toBe('/tmp/plugin');
      await press(ALT_Z);
      expect(url(screen)).toBe('');
    });

    it('takes keys while an install runs, and Esc still closes the panel', async () => {
      const { panel, screen, press } = await openCustomTab();
      await press('/tmp/a');
      panel.setInstalling('/tmp/a');
      await settle(screen);
      await press('b', '\r');
      expect(onSelect).toHaveBeenLastCalledWith({ kind: 'install-source', source: '/tmp/ab' });
      await press(ESC);
      expect(onCancel).toHaveBeenCalledOnce();
      panel.clearInstalling();
      await settle(screen);
      expect(url(screen)).toBe('/tmp/ab');
    });

    it('deletes the character after the caret with Ctrl+D and stays open on Ctrl+C', async () => {
      const { screen, press } = await openCustomTab();
      await press('abc', LEFT, LEFT, CTRL_D);
      expect(url(screen)).toBe('ac');
      await press(CTRL_C);
      expect(url(screen)).toBe('ac');
      expect(onCancel).not.toHaveBeenCalled();
    });
  });
});
