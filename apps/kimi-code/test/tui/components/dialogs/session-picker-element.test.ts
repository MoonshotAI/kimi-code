import { visibleWidth } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DockPart } from '#/tui/components/chrome/dock-section';
import {
  SessionPickerComponent,
  type SessionRow,
  type SessionsScope,
} from '#/tui/components/dialogs/session-picker';
import { BRAILLE_SPINNER_INTERVAL_MS } from '#/tui/constant/rendering';
import { setLocale } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  blurToEditor,
  click,
  drag,
  elementTexts,
  expectSameBothWays,
  key,
  pastClickGuard,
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

const NOW = Date.parse('2026-05-11T12:00:00.000Z');
const UP = '\u001B[A';
const DOWN = '\u001B[B';
const BACKSPACE = '\u007F';
const CTRL_X = '\u0018';
const DEFAULT_BACKGROUND = '0:-1';

type PickerOptions = ConstructorParameters<typeof SessionPickerComponent>[0];

class LineSessionPicker extends SessionPickerComponent {
  protected override partElement(_part: DockPart): undefined {
    return undefined;
  }
}

function sessions(count: number): SessionRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `ses_${String(index)}`,
    title: index === 0 ? 'Refactor the session list' : `Session ${String(index)}`,
    last_prompt: index % 2 === 0 ? `prompt ${String(index)}` : null,
    work_dir: `/tmp/project-${String(index)}`,
    updated_at: NOW - index * 3_600_000,
  }));
}

function options(overrides: Partial<PickerOptions> = {}): PickerOptions {
  return {
    sessions: sessions(3),
    loading: false,
    currentSessionId: 'ses_1',
    showTabs: true,
    layout: { maxBodyRows: 8 },
    onSelect: vi.fn(),
    onCancel: vi.fn(),
    onSelectScope: vi.fn(),
    ...overrides,
  };
}

function expectPickerSameAsLines(
  overrides: Partial<PickerOptions>,
  steps: readonly Step[] = [],
  width = 120,
): Promise<readonly string[]> {
  let shown: SessionPickerComponent | undefined;
  return expectSameBothWays<string>(
    (record, linesOnly) => {
      const all = options({
        ...overrides,
        onSelectScope: (scope, selected) => {
          record(`${scope} ${selected}`);
        },
      });
      if (linesOnly) return new LineSessionPicker(all);
      shown = new SessionPickerComponent(all);
      return shown;
    },
    [
      () => {
        expect(shown?.['elements']?.head.isConnected).toBe(true);
        expect(shown?.['elements']?.body.isConnected).toBe(true);
      },
      ...steps,
    ],
    { width, height: 40 },
  );
}

function find(screen: Screen, text: string): { x: number; y: number } {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return { x: visibleWidth(rows[y]!.slice(0, rows[y]!.indexOf(text))), y };
}

function send(screen: Screen, code: number, final: 'M' | 'm', { x, y }: { x: number; y: number }): void {
  screen.vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
}

function belowHints(rows: readonly string[]): readonly string[] {
  return rows.slice(rows.indexOf('', rows.findIndex((row) => row.includes('↑↓ navigate'))));
}

function background(screen: Screen, { x, y }: { x: number; y: number }): string {
  const cell = screen.vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

async function knowBackground(screen: Screen): Promise<void> {
  screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  screen.vt.sendInput('\u001B[?1;2c');
  await settle(screen);
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
  setLocale('en');
});

describe('SessionPickerComponent head and foot on the new host', () => {
  it('draws the tabs, hints, search line, counts and delete prompt as the lines did', async () => {
    await expectPickerSameAsLines({ onDeleteRequest: () => new Promise(() => {}) }, [
      key(DOWN),
      key('s'),
      key('e'),
      key('s'),
      key('z'),
      key(BACKSPACE),
      key(CTRL_X),
      key('n'),
      key(CTRL_X),
      key('y'),
    ]);
    await expectPickerSameAsLines({ scope: 'project', hasMore: true, sessions: sessions(12) }, [key('s'), key('1')]);
    await expectPickerSameAsLines({ scope: 'all', loadingMore: true, hasMore: true });
    await expectPickerSameAsLines({ showTabs: false, onSelectScope: undefined, onToggleScope: vi.fn() });
  });

  it('draws the loading, empty and resuming heads as the lines did', async () => {
    await expectPickerSameAsLines({ loading: true, sessions: [] });
    await expectPickerSameAsLines({ sessions: [] });
    await expectPickerSameAsLines({ sessions: [], showTabs: false, onSelectScope: undefined });
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
    await expectPickerSameAsLines({ onSelect: () => new Promise(() => {}) }, [
      key('\r'),
      (screen) => {
        vi.advanceTimersByTime(BRAILLE_SPINNER_INTERVAL_MS);
        screen.state.ui.requestRender();
      },
    ]);
  });

  it('draws as the lines did without the focus and after a theme switch', async () => {
    await expectPickerSameAsLines({}, [
      blurToEditor,
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender();
      },
    ]);
  });

  it('shows only the tabs around the active one on a narrow screen, as the lines did', async () => {
    for (const width of [14, 16, 18, 20, 22, 23, 24, 26]) {
      for (const scope of ['cwd', 'project', 'all'] as const) {
        const picker = new SessionPickerComponent(options({ scope }));
        const shown = await Promise.all(
          [true, false].map((linesOnly) =>
            showOnDomHost(linesOnly ? new LineSessionPicker(options({ scope })) : picker, { width, height: 30 }),
          ),
        );
        try {
          await Promise.all(shown.map((screen) => settle(screen)));
          expect(picker['elements']?.head.isConnected).toBe(true);
          const [before, after] = shown.map((screen) => {
            const y = screen.vt.getViewport().findIndex((row) => row.trim().startsWith('───')) + 2;
            return { text: screen.vt.getViewport()[y], cells: screenCells(screen.vt)[y] };
          });
          expect(after, `${scope} at ${String(width)} columns`).toEqual(before);
        } finally {
          for (const screen of shown) screen.state.ui.stop();
        }
      }
    }
  });

  it('switches the scope from a tab on a release inside it, with the hover and pressed backgrounds', async () => {
    const onSelectScope = vi.fn<(scope: SessionsScope, selected: string) => void>();
    const picker = new SessionPickerComponent(options({ onSelectScope }));
    const screen = await showOnDomHost(picker, { width: 100, height: 40 });
    try {
      await knowBackground(screen);
      pastClickGuard(screen);
      const project = find(screen, ' Project ');
      const on = { x: project.x + 2, y: project.y };
      const off = { x: project.x + 2, y: project.y + 1 };
      send(screen, 35, 'M', on);
      await settle(screen);
      const hovered = background(screen, on);
      expect(hovered).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', on);
      await settle(screen);
      const pressed = background(screen, on);
      expect(pressed).not.toBe(hovered);
      expect(pressed).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 32, 'M', off);
      await settle(screen);
      expect(background(screen, on)).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'm', off);
      await settle(screen);
      expect(onSelectScope).not.toHaveBeenCalled();

      const cwd = find(screen, ' Cwd ');
      const cwdCell = { x: cwd.x + 1, y: cwd.y };
      const fill = background(screen, cwdCell);
      send(screen, 35, 'M', cwdCell);
      send(screen, 0, 'M', cwdCell);
      await settle(screen);
      expect(background(screen, cwdCell)).toBe(fill);
      send(screen, 0, 'm', cwdCell);
      await settle(screen);
      expect(onSelectScope).not.toHaveBeenCalled();

      click(' All ', 2)(screen);
      await settle(screen);
      expect(onSelectScope).toHaveBeenCalledExactlyOnceWith('all', 'ses_0');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('draws the Chinese tabs whole, as the lines did, and switches to the one that is clicked', async () => {
    setLocale('zh');
    const picked = await expectPickerSameAsLines({}, [
      (screen) => {
        expect(screen.vt.getViewport().join('\n')).toContain(' 当前工作目录   当前工作区   全部 ');
      },
      pastClickGuard,
      (screen) => {
        const { x, y } = find(screen, ' 全部 ');
        send(screen, 0, 'M', { x: x + 1, y });
        send(screen, 0, 'm', { x: x + 1, y });
      },
    ]);
    expect(picked).toEqual(['all ses_0']);
  });

  it('switches to the next tab from the > marker of a narrow strip', async () => {
    const onSelectScope = vi.fn<(scope: SessionsScope, selected: string) => void>();
    const picker = new SessionPickerComponent(options({ onSelectScope }));
    const screen = await showOnDomHost(picker, { width: 20, height: 30 });
    try {
      await knowBackground(screen);
      pastClickGuard(screen);
      const marker = find(screen, ' >');
      const on = { x: marker.x + 1, y: marker.y };
      send(screen, 35, 'M', on);
      await settle(screen);
      expect(background(screen, on)).not.toBe(DEFAULT_BACKGROUND);
      click(' >', 1)(screen);
      await settle(screen);
      expect(onSelectScope).toHaveBeenCalledExactlyOnceWith('all', 'ses_0');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('ignores a tab click while the list settles, and takes the focus on the first click elsewhere', async () => {
    const onSelectScope = vi.fn<(scope: SessionsScope, selected: string) => void>();
    const picker = new SessionPickerComponent(options({ onSelectScope }));
    const screen = await showOnDomHost(picker, { width: 100, height: 40 });
    try {
      await knowBackground(screen);
      const project = find(screen, ' Project ');
      const on = { x: project.x + 2, y: project.y };
      send(screen, 0, 'M', on);
      await settle(screen);
      expect(background(screen, on)).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'm', on);
      await settle(screen);
      expect(onSelectScope).not.toHaveBeenCalled();
      pastClickGuard(screen);
      blurToEditor(screen);
      await settle(screen);
      click(' Project ', 2)(screen);
      await settle(screen);
      expect(onSelectScope).not.toHaveBeenCalled();
      expect(screen.state.ui.getFocusedComponent()).toBe(picker);
      click(' Project ', 2)(screen);
      await settle(screen);
      expect(onSelectScope).toHaveBeenCalledExactlyOnceWith('project', 'ses_0');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies the title of the head without the search hint, the tabs, the rules or the keys, and selects nothing of the count at the foot', async () => {
    const picker = new SessionPickerComponent(options({ hasMore: true }));
    const screen = await showOnDomHost(picker, { width: 100, height: 40 });
    try {
      const hint = find(screen, 'Esc cancel');
      expect(await drag(screen, copies, find(screen, 'Sessions'), { x: hint.x + 'Esc cancel'.length, y: hint.y })).toEqual({
        copied: 'Sessions',
        highlighted: ['Sessions'],
      });
      const count = find(screen, '3 loaded');
      expect(await drag(screen, copies, count, { x: 99, y: count.y + 1 })).toEqual({ copied: undefined, highlighted: [] });
    } finally {
      screen.state.ui.stop();
    }
  });

  it('selects a session card under the pointer, scrolls with the wheel, and copies cards without pointers, current marks, prompt markers or indentation', async () => {
    const onSelect = vi.fn();
    const picker = new SessionPickerComponent(options({ sessions: sessions(5), onSelect }));
    const screen = await showOnDomHost(picker, { width: 100, height: 40 });
    try {
      pastClickGuard(screen);
      const firstTitle = find(screen, 'Refactor the session list');
      const secondDir = find(screen, '/tmp/project-1');
      const endX = secondDir.x + '/tmp/project-1'.length;
      send(screen, 0, 'M', firstTitle);
      send(screen, 32, 'M', { x: endX, y: secondDir.y });
      send(screen, 0, 'm', { x: endX, y: secondDir.y });
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual([
        [
          'Refactor the session list  just now',
          'ses_0   /tmp/project-0',
          'prompt 0',
          '',
          'Session 1  1h ago',
          'ses_1   /tmp/project-1',
        ].join('\n'),
      ]);
      expect(onSelect).not.toHaveBeenCalled();

      const secondTitle = find(screen, 'Session 1');
      send(screen, 35, 'M', secondTitle);
      await settle(screen);
      expect(screen.vt.getViewport()[secondTitle.y]).toContain('❯ Session 1');

      send(screen, 65, 'M', secondTitle);
      send(screen, 65, 'M', secondTitle);
      send(screen, 65, 'M', secondTitle);
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('› prompt 2');

      const scrolledRows = screen.vt.getViewport();
      const thumbY = scrolledRows.findIndex((row, index) => index >= firstTitle.y && row.includes('┃'));
      const barX = scrolledRows[thumbY]!.indexOf('┃');
      send(screen, 0, 'M', { x: barX, y: thumbY });
      send(screen, 32, 'M', { x: barX, y: firstTitle.y + 7 });
      send(screen, 0, 'm', { x: barX, y: firstTitle.y + 7 });
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('Session 4');

      click('Session 4')(screen);
      await settle(screen);
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'ses_4' }));
    } finally {
      screen.state.ui.stop();
    }
  });

  it('cuts a long title before the time and the current mark, and a long prompt at the end, as the lines did', async () => {
    const title = '请列出所有接口的名称、参数和返回值，并说明每个接口在什么情况下会返回错误，以及调用方应该如何处理';
    const prompt = 'Now compare the list with the documentation page by page, and write down every difference that you find on the way';
    const long: SessionRow[] = [
      { id: 'ses_zh', title, last_prompt: prompt, work_dir: '/tmp/project', updated_at: NOW },
      { id: 'ses_en', title: prompt, last_prompt: title, work_dir: '/tmp/project', updated_at: NOW - 3_600_000 },
    ];
    for (const width of [100, 80, 60, 44, 36]) {
      const [lines, elements] = await Promise.all(
        [LineSessionPicker, SessionPickerComponent].map(async (Picker) => {
          const screen = await showOnDomHost(new Picker(options({ sessions: long, currentSessionId: 'ses_zh' })), { width, height: 40 });
          try {
            await settle(screen);
            return screen.vt.getViewport().map((row) => row.replaceAll(/… {3}(?=\S)/g, '…  ').trimEnd());
          } finally {
            screen.state.ui.stop();
          }
        }),
      );
      expect(elements!.find((row) => row.includes('请列出')), String(width)).toMatch(/… {2}just now {2}← current$/);
      expect(belowHints(elements!), String(width)).toEqual(belowHints(lines!));
    }

    const screen = await showOnDomHost(new SessionPickerComponent(options({ sessions: long })), { width: 60, height: 40 });
    try {
      await settle(screen);
      const from = find(screen, '请列出');
      const to = find(screen, 'Now compare the list with');
      send(screen, 0, 'M', from);
      send(screen, 32, 'M', { x: 59, y: from.y + 2 });
      send(screen, 0, 'm', { x: 59, y: from.y + 2 });
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(to.y).toBe(from.y + 2);
      expect(copies).toEqual([[`${title}  just now`, 'ses_zh   /tmp/project', prompt].join('\n')]);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies the title of a session without a time as it is, also of the current one', async () => {
    const untimed = sessions(2).map((session) => ({ ...session, updated_at: 0 }));
    const screen = await showOnDomHost(new SessionPickerComponent(options({ sessions: untimed })), { width: 60, height: 40 });
    try {
      await settle(screen);
      const from = find(screen, 'Refactor the session list');
      const to = find(screen, 'Session 1');
      send(screen, 0, 'M', from);
      send(screen, 32, 'M', { x: 59, y: to.y });
      send(screen, 0, 'm', { x: 59, y: to.y });
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual([
        ['Refactor the session list', 'ses_0   /tmp/project-0', 'prompt 0', '', 'Session 1'].join('\n'),
      ]);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('updates the selected session under a stationary pointer on wheel scroll, loads sessions past 50 on scroll, and preserves keyboard navigation', async () => {
    const onSelect = vi.fn();
    const picker = new SessionPickerComponent(
      options({ sessions: sessions(60), layout: { maxBodyRows: 8 }, onSelect }),
    );
    const screen = await showOnDomHost(picker, { width: 100, height: 40 });
    try {
      expect(elementTexts(screen).some((text) => text.includes('Session 50'))).toBe(false);

      const hover = find(screen, 'Session 1');
      send(screen, 35, 'M', hover);
      await settle(screen);
      expect(screen.vt.getViewport()[hover.y]).toContain('❯ Session 1');

      for (let turn = 0; turn < 3; turn++) send(screen, 65, 'M', hover);
      await settle(screen);
      expect(screen.vt.getViewport()[hover.y]).toContain('❯ Session 2');

      for (
        let batch = 0;
        batch < 45 && !screen.vt.getViewport().some((row) => row.includes('Session 59'));
        batch++
      ) {
        for (let turn = 0; turn < 5; turn++) send(screen, 65, 'M', hover);
        await settle(screen);
      }
      expect(elementTexts(screen).some((text) => text.includes('Session 59'))).toBe(true);
      expect(screen.vt.getViewport().join('\n')).toContain('Session 59');
      expect(screen.vt.getViewport().some((row) => row.includes('❯ Session 58'))).toBe(true);

      for (let step = 0; step < 6; step++) key(UP)(screen);
      await settle(screen);
      expect(screen.vt.getViewport().some((row) => row.includes('❯ Session 52'))).toBe(true);

      key('\r')(screen);
      await settle(screen);
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'ses_52' }));
    } finally {
      screen.state.ui.stop();
    }
  });
});
