import type { KimiWorktree } from '@moonshot-ai/kimi-code-sdk';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DockPart } from '#/tui/components/chrome/dock-section';
import {
  WorktreePanelComponent,
  type WorktreePanelOptions,
  type WorktreePanelRow,
} from '#/tui/components/dialogs/worktree-panel';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';

import {
  blurToEditor,
  click,
  expectDrawnByElements,
  expectSameBothWays,
  key,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  wheel,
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

const DOWN = '\u001B[B';
const ENTER = '\r';
const ESC = '\u001B';
const BACKSPACE = '\u007F';
const CTRL_X = '\u0018';
const WIDE = { width: 100 };
const ROOT = '/srv/repo/.kimi-code/worktrees/wd_repo';

class LineWorktreePanel extends WorktreePanelComponent {
  protected override partElement(_part: DockPart): undefined {
    return undefined;
  }
}

function worktree(name: string, overrides: Partial<KimiWorktree> = {}): KimiWorktree {
  return { path: `${ROOT}/${name}`, name, head: 'abc1234567890', branch: undefined, missing: false, managed: true, ...overrides };
}

function rows(): WorktreePanelRow[] {
  return [
    { kind: 'source', path: '/srv/repo', branch: 'main', head: '11111112222222', current: false },
    { kind: 'worktree', worktree: worktree('fix-login'), current: true },
    { kind: 'worktree', worktree: worktree('feat-ui', { branch: 'feat/ui' }), current: false },
    { kind: 'worktree', worktree: worktree('gone', { missing: true }), current: false },
  ];
}

function manyRows(): WorktreePanelRow[] {
  return [
    { kind: 'source', path: '/srv/repo', current: true },
    ...Array.from({ length: 12 }, (_, i) => ({ kind: 'worktree' as const, worktree: worktree(`wt-${String(i)}`), current: false })),
  ];
}

interface PanelSetup {
  readonly rows?: readonly WorktreePanelRow[];
}

function options(setup: PanelSetup, record: (action: string) => void = vi.fn()): WorktreePanelOptions {
  return {
    repoName: 'repo',
    rows: setup.rows ?? rows(),
    layout: { maxBodyRows: 3 },
    onOpen: (row) => record(`open ${row.kind === 'source' ? 'source' : row.worktree.name}`),
    onNew: (name) => record(`new ${String(name)}`),
    onDelete: (row) => record(`delete ${row.worktree.name}`),
    onCancel: () => record('cancel'),
  };
}

async function expectSameAsLines(setup: PanelSetup, steps: readonly Step[] = []): Promise<readonly string[]> {
  const expectedTexts =
    setup.rows === undefined
      ? ['Worktrees', '↑↓ navigate · Enter open', 'fix-login']
      : ['Worktrees', '↑↓ navigate · Enter open'];
  await expectDrawnByElements(new WorktreePanelComponent(options(setup)), expectedTexts, WIDE);
  return expectSameBothWays<string>(
    (record, linesOnly) => {
      const all = options(setup, record);
      return linesOnly ? new LineWorktreePanel(all) : new WorktreePanelComponent(all);
    },
    steps,
    WIDE,
  );
}

const notice =
  (text: string): Step =>
  (screen) => {
    const panel = screen.state.ui.getFocusedComponent();
    if (!(panel instanceof WorktreePanelComponent)) throw new Error('the worktree panel has no focus');
    panel.setNotice({ text, tone: 'warning' });
    screen.state.ui.requestRender();
  };

async function copyRows(screen: Screen, from: string, to: string): Promise<void> {
  const rows = screen.vt.getViewport();
  const top = rows.findIndex((row) => row.includes(from));
  const bottom = rows.findIndex((row) => row.includes(to));
  const start = rows[top]!.indexOf(from) + 1;
  const end = rows[bottom]!.indexOf(to) + to.length;
  screen.vt.sendInput(`\u001B[<0;${String(start)};${String(top + 1)}M`);
  screen.vt.sendInput(`\u001B[<32;${String(end)};${String(bottom + 1)}M`);
  screen.vt.sendInput(`\u001B[<0;${String(end)};${String(bottom + 1)}m`);
  for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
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

describe('WorktreePanelComponent on the new host', () => {
  it('draws its head and foot as elements, as the lines did while the choice moves and the search changes', async () => {
    await expectSameAsLines({}, [key(DOWN), key(DOWN), key('f'), key('e'), key('z'), key(BACKSPACE), key(ESC)]);
    await expectSameAsLines({ rows: manyRows() }, [key(DOWN), key(DOWN), key(DOWN), key(DOWN)]);
  });

  it('shows a notice under the hint and drops it on the next key, as the lines did', async () => {
    const picked = await expectSameAsLines({}, [
      key(CTRL_X),
      key(DOWN),
      key(DOWN),
      key(DOWN),
      key(ENTER),
      key(DOWN),
      notice('Removing gone…\n\nStill running in the background'),
      notice('Removed gone.'),
    ]);
    expect(picked).toEqual([]);
  });

  it('draws no rows, no matches and the create row as the lines did', async () => {
    await expectSameAsLines({ rows: [] }, [key('N'), key('e'), key('w')]);
    await expectSameAsLines({}, [key('z'), key('z'), key('z')]);
  });

  it('selects the checkout under the pointer and opens it on a click, as the lines did', async () => {
    const picked = await expectSameAsLines({ rows: manyRows() }, [
      wheel('Worktrees', true),
      wheel('Worktrees', true),
      pointer(35, 'wt-2'),
      pointer(35, 'wt-3'),
      pastClickGuard,
      click('wt-3'),
    ]);
    expect(picked).toEqual(['open wt-3']);
  });

  it('creates a worktree from the create row on a click, as the lines did', async () => {
    const picked = await expectSameAsLines({}, [key('z'), key('z'), pointer(35, '+ Create'), pastClickGuard, click('+ Create')]);
    expect(picked).toEqual(['new zz']);
  });

  it('fades without the focus, as the lines did', async () => {
    await expectSameAsLines({}, [blurToEditor]);
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines({}, [
      (screen) => {
        currentTheme.setPalette(lightColors);
        screen.state.ui.requestRender();
      },
    ]);
  });

  it('ends a cut hint with one …, where the lines end it with ..., and keeps the end of a long path', async () => {
    const shown = await Promise.all(
      [true, false].map((linesOnly) => {
        const all = options({});
        return showOnDomHost(linesOnly ? new LineWorktreePanel(all) : new WorktreePanelComponent(all), { width: 50 });
      }),
    );
    try {
      const [before, after] = shown.map((screen) =>
        screen.vt
          .getViewport()
          .filter((row) => row.includes('navigate') || row.includes('fix-login'))
          .map((row) => row.trimEnd()),
      );
      expect(before).toEqual([
        '  ↑↓ navigate · Enter open · Ctrl+N new · Ctrl...',
        '   ❯ fix-login  detached abc1234 ← current       ┃',
        '  ….kimi-code/worktrees/wd_repo/fix-login  2 / 4',
      ]);
      expect(after).toEqual([
        '  ↑↓ navigate · Enter open · Ctrl+N new · Ctrl+X…',
        '   ❯ fix-login  detached abc1234 ← current       ┃',
        '  ….kimi-code/worktrees/wd_repo/fix-login  2 / 4',
      ]);
    } finally {
      for (const screen of shown) screen.state.ui.stop();
    }
  });

  it('copies its title, hint, search, rows, path and count without the pointer, current mark or indentation', async () => {
    const screen = await showOnDomHost(new WorktreePanelComponent(options({})), WIDE);
    try {
      for (const char of 'login') screen.vt.sendInput(char);
      await screen.vt.waitForRender();
      await copyRows(screen, 'Worktrees', '1 / 4');
      expect(copies).toEqual([
        [
          'Worktrees  repo',
          'Backspace clear · ↑↓ navigate · Enter open · Ctrl+N new · Ctrl+X delete · Esc cancel',
          '',
          'Search: login',
          'fix-login\tdetached abc1234',
          '',
          `${ROOT}/fix-login\t1 / 4`,
        ].join('\n'),
      ]);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('updates the selected worktree under a stationary pointer on wheel scroll without hijacking keyboard navigation', async () => {
    const picked: string[] = [];
    const panel = new WorktreePanelComponent({
      ...options({ rows: manyRows() }, (action) => picked.push(action)),
      layout: { maxBodyRows: 5 },
    });
    const screen = await showOnDomHost(panel, WIDE);
    try {
      const initialRows = screen.vt.getViewport();
      const targetY = initialRows.findIndex((row) => row.includes('wt-1'));
      expect(targetY).toBeGreaterThan(0);
      const targetX = initialRows[targetY]!.indexOf('wt-1') + 1;
      const sgrRow = targetY + 1;

      screen.vt.sendInput(`\u001B[<35;${String(targetX)};${String(sgrRow)}M`);
      await settle(screen);
      expect(screen.vt.getViewport()[targetY]).toContain('❯ wt-1');

      screen.vt.sendInput(`\u001B[<65;${String(targetX)};${String(sgrRow)}M`);
      await settle(screen);
      expect(screen.vt.getViewport()[targetY]).toContain('❯ wt-2');

      for (let step = 0; step < 6; step++) key(DOWN)(screen);
      await settle(screen);
      expect(screen.vt.getViewport().some((row) => row.includes('❯ wt-8'))).toBe(true);

      key(ENTER)(screen);
      await settle(screen);
      expect(picked).toEqual(['open wt-8']);
    } finally {
      screen.state.ui.stop();
    }
  });
});
