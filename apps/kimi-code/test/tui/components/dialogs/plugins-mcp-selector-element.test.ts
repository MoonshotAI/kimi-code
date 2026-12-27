import type { PluginInfo, PluginMcpServerInfo } from '@moonshot-ai/kimi-code-sdk/lite';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PluginMcpSelectorComponent, type PluginMcpSelection } from '#/tui/components/dialogs/plugins-selector';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  asLines,
  blurToEditor,
  click,
  copyRows,
  dragRows,
  expectElementsSameAsLines,
  key,
  pastClickGuard,
  pointer,
  showOnDomHost,
  type Step,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const UP = '\u001B[A';
const DOWN = '\u001B[B';

function server(name: string, overrides: Partial<PluginMcpServerInfo> = {}): PluginMcpServerInfo {
  return {
    name,
    runtimeName: `plugin-datasource-${name}`,
    enabled: true,
    transport: 'stdio',
    command: 'node',
    args: [`./bin/${name}.mjs`],
    cwd: '/plugins/datasource',
    ...overrides,
  } as PluginMcpServerInfo;
}

function info(mcpServers: readonly PluginMcpServerInfo[], overrides: Partial<PluginInfo> = {}): PluginInfo {
  return {
    id: 'datasource',
    displayName: 'Datasource',
    version: '1.0.0',
    enabled: true,
    state: 'ok',
    skillCount: 0,
    mcpServerCount: mcpServers.length,
    enabledMcpServerCount: mcpServers.filter((item) => item.enabled).length,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin: 'custom',
    installedAt: '2026-05-29T00:00:00.000Z',
    root: '/plugins/datasource',
    manifest: undefined,
    skills: [],
    mcpServers: [...mcpServers],
    diagnostics: [],
    ...overrides,
  } as PluginInfo;
}

const SERVERS = info([
  server('data'),
  server('search', { enabled: false, transport: 'http', url: 'https://example.test/mcp/search' }),
  server('files', { args: ['--root', '/plugins/datasource/files', '--watch', '--log-level', 'debug'] }),
]);

function selector(
  plugin: PluginInfo,
  record: (selection: string) => void,
  serverHint?: { readonly server: string; readonly text: string },
): PluginMcpSelectorComponent {
  return new PluginMcpSelectorComponent({
    info: plugin,
    serverHint,
    onSelect: (selection: PluginMcpSelection) =>
      record(selection.kind === 'back' ? 'back' : `${selection.server} ${String(selection.enabled)}`),
    onCancel: vi.fn(),
  });
}

function expectSameAsLines(plugin: PluginInfo, steps: readonly Step[] = [], width = 72): Promise<readonly string[]> {
  return expectElementsSameAsLines<string>((record) => selector(plugin, record, { server: 'search', text: 'restart needed' }), steps, {
    width,
  });
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('PluginMcpSelectorComponent on the new host', () => {
  it('draws the servers, their states and descriptions, and moves the pointer, as the lines did', async () => {
    const picked = await expectSameAsLines(SERVERS, [key(DOWN), key(DOWN), key(DOWN), key(UP), key(' '), key(DOWN), key('\r')]);
    expect(picked).toEqual(['files false', 'back']);
  });

  it('draws a plugin without servers and a managed one as the lines did', async () => {
    await expectSameAsLines(info([]), [key(DOWN), key('\r')]);
    await expectSameAsLines(info([server('data')], { managed: true } as Partial<PluginInfo>), [key(' ')]);
  });

  it('fades nothing without the focus and follows a theme switch, as the lines did', async () => {
    await expectSameAsLines(SERVERS, [
      blurToEditor,
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender(true);
      },
    ]);
  });

  it('selects the server under the pointer and toggles it on a click, where the lines did not react', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const picked: string[] = [];
        const panel = selector(SERVERS, (selection) => picked.push(selection));
        if (asElements) Object.assign(panel, { handleMouse: () => undefined });
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 72 });
        try {
          pointer(35, 'example.test/mcp/search')(screen);
          await screen.vt.waitForRender();
          const hovered = screen.vt.getViewport().filter((row) => row.includes('❯')).map((row) => row.trim());
          pastClickGuard(screen);
          click('search')(screen);
          await screen.vt.waitForRender();
          click('Back to installed plugins')(screen);
          await screen.vt.waitForRender();
          return { hovered, picked };
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown[0]).toEqual({ hovered: ['❯ data  enabled'], picked: [] });
    expect(shown[1]).toEqual({ hovered: ['❯ search  disabled'], picked: ['search true', 'back'] });
  });

  it('keeps its last blank row and bottom rule on the screen when a long command wraps', async () => {
    const command = `/opt/${'very-long-segment/'.repeat(7)}mcp-server-binary`;
    const screen = await showOnDomHost(selector(info([server('data', { command })]), vi.fn()), { width: 60 });
    try {
      const rows = screen.vt.getViewport().map((row) => row.trimEnd());
      const last = rows.findIndex((row) => row.includes('Return to the local plugin manager.'));
      expect(rows.filter((row) => row.includes('very-long-segment')).length).toBeGreaterThan(1);
      expect(rows.slice(last + 1, last + 3)).toEqual(['', ` ${'─'.repeat(58)}`]);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies the servers and their descriptions without the keys, the pointer or the indentation', async () => {
    const screen = await showOnDomHost(selector(SERVERS, vi.fn()), { width: 72 });
    try {
      for (const start of ['Enter/Space disable', 'Enter/Space enable']) {
        expect(await dragRows(screen, copies, start, 'Back to installed plugins'), start).toEqual({ copied: undefined, highlighted: [] });
      }
      expect(await copyRows(screen, copies, 'MCP servers ·', 'Back to installed plugins')).toBe(
        [
          'MCP servers · Datasource',
          '',
          'MCP servers (2/3 enabled)',
          'data  enabled',
          'stdio · node ./bin/data.mjs · cwd /plugins/datasource',
          'search  disabled',
          'HTTP · https://example.test/mcp/search',
          'files  enabled',
          'stdio · node --root /plugins/datasource/files --watch --log-level debug · cwd /plugins/datasource',
          '',
          'Actions',
          'Back to installed plugins',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });
});
