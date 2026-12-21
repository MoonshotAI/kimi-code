import type { PluginSummary } from '@moonshot-ai/kimi-code-sdk/lite';
import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PluginsPanelComponent,
  type PluginsPanelSelection,
} from '#/tui/components/dialogs/plugins-selector';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';
import type { PluginMarketplaceEntry } from '#/utils/plugin-marketplace';

import {
  blurToEditor,
  click,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  type Screen,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const ALT_Z = '\u001Bz';
const ALT_SHIFT_Z = '\u001BZ';
const SELECT_ALL = '\u001B[97;9u';
const CTRL_C = '\u0003';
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
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('PluginsPanelComponent on TuiDomScreen', () => {
  it('supports hover/click across all 4 tabs and plugin rows, native DOM Input on Custom tab with IME cursor progression across empty, ASCII, and CJK, and unfocused fading', async () => {
    const selections: PluginsPanelSelection[] = [];
    const cancelled = vi.fn();
    const requestedMarket = vi.fn();
    const panel = new PluginsPanelComponent({
      installed: [...INSTALLED],
      onSelect: (sel) => selections.push(sel),
      onCancel: cancelled,
      onRequestMarketplace: requestedMarket,
    });
    expect(DOM_ELEMENT in panel).toBe(true);

    const screen = await mountPlugins(panel);
    const dom = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);

    let rows = screen.vt.getViewport();
    const betaRowY = rows.findIndex((r) => r.includes('Beta Plugin'));
    const idleRowBg = screen.vt.getCell(10, betaRowY).bg;

    pointer(35, 'Beta Plugin')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().find((r) => r.includes('Beta Plugin'))).toContain('❯ Beta Plugin');
    expect(screen.vt.getCell(10, betaRowY).bg).not.toBe(idleRowBg);

    click('Beta Plugin')(screen);
    await settle(screen);
    expect(selections).toEqual([{ kind: 'details', id: 'beta' }]);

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
    expect(screen.vt.getViewport().join('\n')).toContain('Kimi Data');
    click('Kimi Data')(screen);
    await settle(screen);
    expect(selections.at(-1)).toEqual({ kind: 'install', entry: MARKET[0] });

    click('Curated')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Partner Pack');

    click('Custom')(screen);
    await settle(screen);
    const customInput = dom.document.activeElement as Input;
    expect(customInput).toBeInstanceOf(Input);

    const cursor0 = screen.vt.getCursorPosition()!;
    screen.vt.sendInput('/tmp/');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: cursor0.x + 5, y: cursor0.y });

    screen.vt.sendInput('你好');
    await settle(screen);
    expect(screen.vt.getCursorPosition()).toEqual({ x: cursor0.x + 9, y: cursor0.y });

    for (let col = 0; col < screen.vt.columns; col++) {
      expect(screen.vt.getCell(col, cursor0.y).inverse).toBe(false);
    }

    screen.vt.sendInput(ALT_Z);
    await settle(screen);
    expect(customInput.value).toBe('');
    screen.vt.sendInput(ALT_SHIFT_Z);
    await settle(screen);
    expect(customInput.value).toBe('/tmp/你好');

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies).toEqual(['/tmp/你好']);
    expect(cancelled).not.toHaveBeenCalled();

    screen.vt.sendInput('\r');
    await settle(screen);
    expect(selections.at(-1)).toEqual({ kind: 'install-source', source: '/tmp/你好' });

    screen.vt.sendInput(SHIFT_TAB);
    await settle(screen);
    expect(dom.document.activeElement).toBeNull();
    expect(screen.vt.getViewport().join('\n')).toContain('Partner Pack');

    rows = screen.vt.getViewport();
    const titleY = rows.findIndex((r) => r.includes('Plugins'));
    const focusedTitleCell = screen.vt.getCell(3, titleY);
    blurToEditor(screen);
    await settle(screen);
    const fadedTitleCell = screen.vt.getCell(3, titleY);
    expect(fadedTitleCell.dim || fadedTitleCell.fg !== focusedTitleCell.fg).toBe(true);
  });
});
