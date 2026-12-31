import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DockPart } from '#/tui/components/chrome/dock-section';
import { NotifyPanelComponent, type NotifyEntry } from '#/tui/components/chrome/notify-panel';
import { DOCK_UPDATES_ROWS } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent, type TUIState } from '#/tui/tui-state';

import {
  blurToEditor,
  expectSameBothWays,
  screenCells,
  settle,
  showOnDomHost,
  type Screen,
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

const DEFAULT_BACKGROUND = '0:-1';

class LineNotifyPanel extends NotifyPanelComponent {
  protected override partElement(_part: DockPart): undefined {
    return undefined;
  }
}

function entry(id: string, text: string, agentId = 'main', agentName?: string, title?: string): NotifyEntry {
  return { id, agentId, agentName, time: 0, text, title };
}

function mountPanel(panel: NotifyPanelComponent): (state: TUIState) => void {
  return (state) => {
    state.notifyPanel = panel;
    panel.setLayout({ maxBodyRows: DOCK_UPDATES_ROWS, screenRows: () => state.ui.terminal.rows });
    const record = panel.onReturnFocus;
    panel.onReturnFocus = (data) => {
      record?.(data);
      state.ui.setFocus(state.editor);
      state.ui.requestRender();
    };
    state.notifyPanelContainer.addChild(panel);
  };
}

function panelOf(screen: Screen): NotifyPanelComponent {
  return screen.state.notifyPanel;
}

const change =
  (apply: (panel: NotifyPanelComponent) => unknown): Step =>
  (screen) => {
    apply(panelOf(screen));
    screen.state.ui.requestRender();
  };

const focusPanel: Step = (screen) => {
  screen.state.ui.setFocus(panelOf(screen));
  screen.state.ui.requestRender();
};

function seeded(panel: NotifyPanelComponent): NotifyPanelComponent {
  panel.upsert(entry('tc-1', 'Login module is clean; the bug is in **session expiry**.'));
  panel.upsert(entry('tc-2', 'Second main update with a list:\n\n- one\n- two\n- three\n- four\n- five\n- six'));
  panel.upsert(entry('a0:c1', 'explore found:\n\n- the cache\n- the clock\n- the token\n- the retry', 'a0', 'explore', 'Checking the auth tests'));
  return panel;
}

function expectPanelSameAsLines(
  steps: readonly Step[],
  { width = 100, height = 40, start = seeded }: { width?: number; height?: number; start?: (panel: NotifyPanelComponent) => NotifyPanelComponent } = {},
): Promise<readonly string[]> {
  let shown: NotifyPanelComponent | undefined;
  return expectSameBothWays<string>(
    (record, linesOnly) => {
      const panel = linesOnly ? new LineNotifyPanel() : new NotifyPanelComponent();
      if (!linesOnly) shown = panel;
      panel.onReturnFocus = (data) => record(data ?? 'none');
      return start(panel);
    },
    [
      () => {
        expect(shown?.['head']?.box.isConnected).toBe(true);
        expect(shown?.['body']?.box.isConnected).toBe(true);
      },
      ...steps,
    ],
    { width, height, mount: (state, panel) => mountPanel(panel as NotifyPanelComponent)(state) },
  );
}

async function showPanel(panel: NotifyPanelComponent, width = 100, height = 40): Promise<Screen> {
  const screen = await showOnDomHost(panel, { width, height, mount: (state) => mountPanel(panel)(state) });
  screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  screen.vt.sendInput('\u001B[?1;2c');
  await settle(screen);
  return screen;
}

function find(screen: Screen, text: string): { x: number; y: number } {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return { x: rows[y]!.indexOf(text), y };
}

function send(screen: Screen, code: number, final: 'M' | 'm', { x, y }: { x: number; y: number }): void {
  screen.vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
}

function background(screen: Screen, { x, y }: { x: number; y: number }): string {
  const cell = screen.vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

function bodyText(screen: Screen): string {
  return screen.vt.getViewport().join('\n');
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

describe('NotifyPanelComponent head on the new host', () => {
  it('draws the channel tabs, pager, hints and leave button as the lines did, focused and not', async () => {
    await expectPanelSameAsLines([
      change((panel) => panel.prevChannel()),
      change((panel) => panel.prevPage()),
      change((panel) => panel.upsert(entry('a1:c1', 'review is on it', 'a1', 'review'))),
      change((panel) => panel.scrollBody(1)),
      blurToEditor,
      change((panel) => panel.upsert(entry('a1:c2', 'review found more', 'a1', 'review'))),
      focusPanel,
      change((panel) => panel.handleInput('\u001B')),
    ]);
  });

  it('drops the hints and the other tabs on narrow screens as the lines did', async () => {
    for (const width of [14, 22, 30, 38, 46, 60]) {
      await expectPanelSameAsLines([blurToEditor, focusPanel, change((panel) => panel.nextPage())], { width });
    }
  });

  it('folds to the stub bar as the lines did, with and without a preview and on narrow screens', async () => {
    for (const width of [34, 48, 64, 100]) {
      await expectPanelSameAsLines(
        [
          blurToEditor,
          change((panel) => panel.setEnded(true)),
          change((panel) => panel.upsert(entry('a0:c2', `${'A long preview title '.repeat(4)}\n\nbody`, 'a0', 'explore'))),
          change((panel) => panel.upsert(entry('a2:c1', '', 'a2', 'plan'))),
          focusPanel,
          blurToEditor,
        ],
        { width },
      );
    }
  });

  it('folds for a prompt on a short screen and draws as the lines did after a theme switch', async () => {
    await expectPanelSameAsLines(
      [
        change((panel) => panel.setPrompt(true)),
        blurToEditor,
        (screen) => {
          currentTheme.setPalette(lightColors);
          invalidateThemedContent(screen.state);
          screen.state.ui.requestRender();
        },
        focusPanel,
      ],
      { height: 30 },
    );
  });

  it('ends a cut stub bar with one …, where the lines end it with ...', async () => {
    const shown = await Promise.all(
      [seeded(new LineNotifyPanel()), seeded(new NotifyPanelComponent())].map((panel) => showPanel(panel, 14)),
    );
    try {
      const [before, after] = shown.map((screen) => {
        blurToEditor(screen);
        screen.state.notifyPanel.setEnded(true);
        return screen;
      });
      await Promise.all(shown.map((screen) => settle(screen)));
      const row = (screen: Screen): string | undefined => screen.vt.getViewport().find((line) => line.includes('▸'));
      expect(row(before!)?.trimEnd()).toBe('  ▸ 3 upda...');
      expect(row(after!)?.trimEnd()).toBe('  ▸ 3 update…');
    } finally {
      for (const screen of shown) screen.state.ui.stop();
    }
  });

  it('switches the channel from a tab on a release inside it, with the hover and pressed backgrounds', async () => {
    const panel = seeded(new NotifyPanelComponent());
    const screen = await showPanel(panel);
    try {
      await settle(screen);
      blurToEditor(screen);
      await settle(screen);
      const tab = find(screen, 'main · explore');
      const on = { x: tab.x + 1, y: tab.y };
      expect(background(screen, on)).toBe(DEFAULT_BACKGROUND);
      send(screen, 35, 'M', on);
      await settle(screen);
      const hovered = background(screen, on);
      expect(hovered).not.toBe(DEFAULT_BACKGROUND);
      expect(background(screen, { x: tab.x + 'main'.length + 1, y: tab.y })).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', on);
      await settle(screen);
      const pressed = background(screen, on);
      expect(pressed).not.toBe(hovered);
      expect(pressed).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'm', on);
      await settle(screen);
      expect(background(screen, on)).toBe(hovered);
      expect(panel.focused).toBe(true);
      expect(bodyText(screen)).toContain('Second main update');
      expect(find(screen, 'main < 2/2 >')).toBeDefined();
    } finally {
      screen.state.ui.stop();
    }
  });

  it('cancels a page turn dragged off the < button, and turns the page on a release inside', async () => {
    const panel = seeded(new NotifyPanelComponent());
    const screen = await showPanel(panel);
    try {
      panel.prevChannel();
      screen.state.ui.requestRender();
      await settle(screen);
      const pager = find(screen, '< 2/2 >');
      send(screen, 0, 'M', pager);
      await settle(screen);
      expect(background(screen, pager)).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 32, 'M', { x: pager.x + 3, y: pager.y });
      send(screen, 0, 'm', { x: pager.x + 3, y: pager.y });
      await settle(screen);
      expect(background(screen, pager)).toBe(DEFAULT_BACKGROUND);
      expect(bodyText(screen)).toContain('Second main update');
      send(screen, 0, 'M', pager);
      send(screen, 0, 'm', pager);
      await settle(screen);
      expect(bodyText(screen)).toContain('Login module is clean');
      expect(find(screen, '< 1/2 >')).toBeDefined();
    } finally {
      screen.state.ui.stop();
    }
  });

  it('leaves from the esc button without taking the focus, and takes it on a click on the rule', async () => {
    const left: (string | undefined)[] = [];
    const panel = seeded(new NotifyPanelComponent());
    panel.onReturnFocus = (data) => left.push(data);
    const screen = await showPanel(panel);
    try {
      await settle(screen);
      const leave = find(screen, 'esc back');
      send(screen, 35, 'M', leave);
      await settle(screen);
      expect(background(screen, leave)).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', leave);
      send(screen, 0, 'm', leave);
      await settle(screen);
      expect(left).toEqual([undefined]);
      expect(panel.focused).toBe(false);
      const rule = { x: screen.vt.columns - 3, y: leave.y };
      send(screen, 35, 'M', rule);
      await settle(screen);
      expect(background(screen, rule)).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', rule);
      send(screen, 0, 'm', rule);
      await settle(screen);
      expect(panel.focused).toBe(true);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('lights the whole stub bar, opens it on a click, and opens a tab clicked in it', async () => {
    const panel = seeded(new NotifyPanelComponent());
    const screen = await showPanel(panel);
    try {
      blurToEditor(screen);
      panel.setEnded(true);
      screen.state.ui.requestRender();
      await settle(screen);
      const expand = find(screen, 'ctrl+n to expand');
      const end = { x: screen.vt.columns - 3, y: expand.y };
      send(screen, 35, 'M', end);
      await settle(screen);
      const hovered = background(screen, expand);
      expect(hovered).not.toBe(DEFAULT_BACKGROUND);
      expect(background(screen, end)).toBe(hovered);
      const main = find(screen, 'main · explore');
      send(screen, 0, 'M', main);
      await settle(screen);
      expect(background(screen, expand)).not.toBe(hovered);
      send(screen, 0, 'm', main);
      await settle(screen);
      expect(panel.focused).toBe(true);
      expect(bodyText(screen)).toContain('Second main update');
      blurToEditor(screen);
      panel.handleInput('\u001B');
      panel.setEnded(true);
      screen.state.ui.requestRender();
      await settle(screen);
      send(screen, 0, 'M', end);
      send(screen, 0, 'm', end);
      await settle(screen);
      expect(panel.focused).toBe(true);
      expect(bodyText(screen)).toContain('Second main update');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies the update without the head row or indentation, and scrolls long updates with the wheel', async () => {
    const panel = new NotifyPanelComponent();
    panel.upsert(entry('tc-1', 'Login module is clean; the bug is in **session expiry**.', 'main', undefined, 'Auth check'));
    const screen = await showPanel(panel);
    try {
      await settle(screen);
      const head = find(screen, '─ main');
      const body = find(screen, 'session expiry.');
      send(screen, 0, 'M', { x: 0, y: head.y });
      send(screen, 32, 'M', { x: body.x + 'session expiry.'.length, y: body.y });
      send(screen, 0, 'm', { x: body.x + 'session expiry.'.length, y: body.y });
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual(['Auth check\nLogin module is clean; the bug is in session expiry.']);

      panel.upsert(entry('tc-2', 'List:\n\n- one\n- two\n- three\n- four\n- five\n- six\n- seven'));
      panel.nextPage();
      screen.state.ui.requestRender();
      await settle(screen);
      const listRow = find(screen, 'List:');
      send(screen, 65, 'M', listRow);
      send(screen, 65, 'M', listRow);
      send(screen, 65, 'M', listRow);
      await settle(screen);
      expect(bodyText(screen)).toContain('seven');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('keeps the head cells after its width changes', async () => {
    const panel = seeded(new NotifyPanelComponent());
    const lines = seeded(new LineNotifyPanel());
    const shown = await Promise.all([showPanel(lines, 70), showPanel(panel, 70)]);
    try {
      expect(panel['head']?.box.isConnected).toBe(true);
      for (const screen of shown) {
        screen.vt.resize(52, 40);
        screen.state.ui.requestRender();
        await settle(screen);
      }
      const [before, after] = shown.map((screen) => screenCells(screen.vt));
      expect(after).toEqual(before);
    } finally {
      for (const screen of shown) screen.state.ui.stop();
    }
  });
});
