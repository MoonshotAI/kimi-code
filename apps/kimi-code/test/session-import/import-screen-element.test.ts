import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ImportCandidate, ImportProgress, ImportReport, ImportScan } from '#/session-import/run-import';
import { ImportSessionsScreenComponent, type ImportSessionsScreenOptions } from '#/session-import/screen';
import { setLocale } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent, setEditorSlot, type TUIState } from '#/tui/tui-state';

import {
  asLines,
  click,
  copyRows,
  expectElementsSameAsLines,
  key,
  pastClickGuard,
  pointer,
  showOnDomHost,
  type Shown,
  type Step,
} from '../helpers/element-parity';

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
const ENTER = '\r';
const ESC = '\u001B';
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-06-03T12:00:00.000Z').getTime();

function candidate(sessionId: string, source: 'claude-code' | 'codex', ageDays: number): ImportCandidate {
  return {
    source,
    path: `/sources/${sessionId}.jsonl`,
    sourceId: sessionId,
    cwd: '/projects/app',
    modifiedAt: NOW - ageDays * DAY,
    sessionId,
  } as ImportCandidate;
}

const SCAN: ImportScan = {
  candidates: [candidate('a', 'claude-code', 1), candidate('b', 'codex', 3), candidate('c', 'claude-code', 20)],
  alreadyImported: 2,
  missingFolder: 1,
};

const EMPTY_SCAN: ImportScan = { candidates: [], alreadyImported: 4, missingFolder: 0 };

function report(overrides: Partial<ImportReport> = {}): ImportReport {
  return {
    imported: [],
    alreadyImported: 0,
    missingFolder: 0,
    inUse: 0,
    empty: 0,
    unsupported: 0,
    failed: [],
    stopped: false,
    ...overrides,
  };
}

const FULL_REPORT = report({
  imported: ['a', 'b'],
  missingFolder: 1,
  inUse: 2,
  unsupported: 1,
  empty: 1,
  alreadyImported: 3,
  failed: [1, 2, 3, 4].map((n) => ({ path: `/sources/broken-${String(n)}.jsonl`, message: `Broken record ${String(n)}` })),
});

interface Running {
  readonly progress: (progress: ImportProgress) => void;
  readonly finish: (result: ImportReport | Error) => void;
}

interface Made {
  readonly screen: ImportSessionsScreenComponent;
  running?: Running;
}

const shownOn = new Map<TUIState, Made>();
let lastMade: Made | undefined;

function importScreen(record: (picked: string) => void, options: Partial<ImportSessionsScreenOptions> = {}) {
  const made: { screen?: ImportSessionsScreenComponent; running?: Running } = {};
  made.screen = new ImportSessionsScreenComponent({
    now: NOW,
    scan: async () => SCAN,
    run: (candidates, hooks) => {
      record(`run ${String(candidates.length)}`);
      return new Promise<ImportReport>((resolve, reject) => {
        made.running = {
          progress: hooks.onProgress,
          finish: (result) => {
            if (result instanceof Error) reject(result);
            else resolve({ ...result, stopped: result.stopped || hooks.shouldStop() });
          },
        };
      });
    },
    onClose: (result) => record(`close ${result === undefined ? 'without a report' : result.imported.join(',')}`),
    requestRender: () => {
      for (const [state, shown] of shownOn) if (shown === made) state.ui.requestRender();
    },
    ...options,
  });
  lastMade = made as Made;
  return made.screen;
}

const mount = (state: TUIState, shown: Shown): void => {
  shownOn.set(state, lastMade!);
  setEditorSlot(state, shown);
};

const onRun =
  (change: (running: Running) => void): Step =>
  (screen) =>
    change(shownOn.get(screen.state)!.running!);

const settled: Step = () => {};

const nextSpinnerFrame: Step = () => {
  vi.advanceTimersByTime(80);
};

const switchTheme: Step = (screen) => {
  currentTheme.setPalette(lightColors);
  invalidateThemedContent(screen.state);
  screen.state.ui.requestRender(true);
};

function expectSameAsLines(
  steps: readonly Step[],
  options: Partial<ImportSessionsScreenOptions> = {},
): Promise<readonly string[]> {
  return expectElementsSameAsLines<string>((record) => importScreen(record, options), steps, {
    width: 120,
    height: 40,
    mount,
  });
}

async function frames(screen: { readonly vt: { waitForRender(): Promise<void> } }): Promise<void> {
  for (let frame = 0; frame < 3; frame++) await screen.vt.waitForRender();
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  setLocale('en');
  copies.length = 0;
  shownOn.clear();
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('ImportSessionsScreenComponent on the new host', () => {
  it('shows the windows, imports the chosen one and reports as the lines did', async () => {
    const picked = await expectSameAsLines([
      key(DOWN),
      key(DOWN),
      key(UP),
      key(ENTER),
      onRun((running) => running.finish(FULL_REPORT)),
      key(ENTER),
    ]);
    expect(picked).toEqual(['run 3', 'close a,b']);
  });

  it('lines the counts up behind the Chinese windows, as the lines did', async () => {
    setLocale('zh');
    await expectSameAsLines([
      key(DOWN),
      key(ENTER),
      onRun((running) => running.finish(FULL_REPORT)),
    ]);
  });

  it('offers only Close when nothing can be imported, as the lines did', async () => {
    const picked = await expectSameAsLines([key(DOWN), key(ENTER)], { scan: async () => EMPTY_SCAN });
    expect(picked).toEqual(['close without a report']);
  });

  it('spins while it scans and imports, shows the progress and stops when asked, as the lines did', async () => {
    expect(
      await expectSameAsLines([nextSpinnerFrame, key(ESC)], { scan: () => new Promise<ImportScan>(() => {}) }),
    ).toEqual(['close without a report']);
    const picked = await expectSameAsLines([
      key(ENTER),
      nextSpinnerFrame,
      onRun((running) => running.progress({ index: 0, total: 2, candidate: SCAN.candidates[1]! })),
      key(ESC),
      onRun((running) => running.finish(report({ imported: ['a'] }))),
      settled,
    ]);
    expect(picked).toEqual(['run 2']);
  });

  it('reports a failed scan and a failed import as the lines did', async () => {
    expect(
      await expectSameAsLines([key(ENTER)], { scan: async () => Promise.reject(new Error('scan broke')) }),
    ).toEqual(['close without a report']);
    await expectSameAsLines([key(ENTER), onRun((running) => running.finish(new Error('Could not read the sources')))]);
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines([switchTheme, key(ENTER), onRun((running) => running.finish(FULL_REPORT))]);
  });

  it('selects the window under the pointer and imports it on a click, where the lines did not react', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const picked: string[] = [];
        const panel = importScreen((value) => picked.push(value));
        if (asElements) Object.assign(panel, { handleMouse: () => undefined });
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 120, height: 40, mount });
        const pointed = (): string[] =>
          screen.vt.getViewport().filter((row) => row.includes('❯')).map((row) => row.trim());
        try {
          pointer(35, 'Cancel')(screen);
          await frames(screen);
          const hovered = pointed();
          pastClickGuard(screen);
          click('Last 30 days')(screen);
          await frames(screen);
          const importing = screen.vt.getViewport().some((row) => row.includes('Importing sessions'));
          return { hovered, importing, picked };
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown[0]).toEqual({ hovered: ['❯ Last 15 days  2 sessions'], importing: false, picked: [] });
    expect(shown[1]).toEqual({ hovered: ['❯ Cancel'], importing: true, picked: ['run 3'] });
  });

  it('ends a cut row with one …, where the lines ended it with ...', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const panel = importScreen(vi.fn());
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 40, mount });
        try {
          return screen.vt.getViewport().find((row) => row.includes('converted'))?.trimEnd();
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown).toEqual(['  Sessions are converted locally; so...', '  Sessions are converted locally; sour…']);
  });

  it('copies the windows and the report without the pointer, the spinner or the indentation', async () => {
    const panel = importScreen(vi.fn());
    const screen = await showOnDomHost(panel, { width: 120, height: 40, mount });
    try {
      expect(await copyRows(screen, copies, 'Import sessions from', 'esc cancel')).toBe(
        [
          'Import sessions from Claude Code and Codex',
          '',
          'Sessions are converted locally; source files are not changed.',
          '',
          'Last 15 days\t2 sessions',
          'Last 30 days\t3 sessions',
          'Cancel',
          '',
          'Claude Code 2 · Codex 1 · not counted: 2 already imported, 1 with a missing project folder',
          '↑/↓ move · enter select · esc cancel',
        ].join('\n'),
      );
      key(ENTER)(screen);
      await frames(screen);
      shownOn.get(screen.state)!.running!.progress({ index: 1, total: 2, candidate: SCAN.candidates[1]! });
      await frames(screen);
      expect(await copyRows(screen, copies, 'Importing sessions', 'esc stops')).toBe(
        ['Importing sessions', '', '2/2 · app (Codex)', '', 'esc stops after the current session; imported sessions are kept'].join(
          '\n',
        ),
      );
      shownOn.get(screen.state)!.running!.finish(FULL_REPORT);
      await frames(screen);
      expect(await copyRows(screen, copies, 'Session import', 'enter close')).toBe(
        [
          'Session import',
          '',
          'Imported 2 sessions.',
          'Skipped 8:',
          '1 with a missing project folder',
          '2 still in use (run the import again later)',
          '1 forked or restarted in Codex (not supported yet)',
          '1 without a prompt',
          '3 already imported',
          'Failed 4:',
          'broken-1.jsonl: Broken record 1',
          'broken-2.jsonl: Broken record 2',
          'broken-3.jsonl: Broken record 3',
          'and 1 more',
          '',
          'Find them with /sessions; ctrl+a shows all projects.',
          '',
          'enter close',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });
});
