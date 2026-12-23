import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CacheHintDialogComponent, type CacheHintAction } from '#/tui/components/dialogs/cache-hint-dialog';
import {
  ModelSwitchConfirmDialogComponent,
  type ModelSwitchConfirmDialogOptions,
} from '#/tui/components/dialogs/model-switch-confirm-dialog';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';
import type { ModelSwitchAction } from '#/utils/model-switch-confirm-config';

import {
  asLines,
  blurToEditor,
  click,
  expectSameBothWays,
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

const WIDE = { width: 100 };

function cacheHint(onSelect: (action: CacheHintAction) => void = vi.fn()): CacheHintDialogComponent {
  return new CacheHintDialogComponent({ idleSeconds: 3900, totalTokens: 182_000, onSelect, onCancel: vi.fn() });
}

function expectCacheHintSameAsLines(steps: readonly Step[] = []): Promise<readonly CacheHintAction[]> {
  return expectSameBothWays<CacheHintAction>(
    (onSelect, linesOnly) => (linesOnly ? asLines(cacheHint(onSelect)) : cacheHint(onSelect)),
    steps,
    WIDE,
  );
}

function expectModelSwitchSameAsLines(
  options: Omit<ModelSwitchConfirmDialogOptions, 'onSelect' | 'onCancel'>,
  steps: readonly Step[] = [],
): Promise<readonly ModelSwitchAction[]> {
  return expectSameBothWays<ModelSwitchAction>(
    (onSelect, linesOnly) => {
      const dialog = new ModelSwitchConfirmDialogComponent({ ...options, onSelect, onCancel: vi.fn() });
      return linesOnly ? asLines(dialog) : dialog;
    },
    steps,
    WIDE,
  );
}

const switchToLight: Step = (screen) => {
  currentTheme.setPalette(lightColors);
  invalidateThemedContent(screen.state);
  screen.state.ui.requestRender(true);
};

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

describe('aligned choice dialogs on the new host', () => {
  it('draws the cache hint and moves its choice as the lines did', async () => {
    const picked = await expectCacheHintSameAsLines([key('\u001B[B'), key('\u001B[B'), key('\u001B[A'), key('\r')]);
    expect(picked).toEqual(['new']);
  });

  it('draws each model switch confirmation as the lines did', async () => {
    await expectModelSwitchSameAsLines({ fromModel: 'kimi-k2', toModel: 'kimi-k3', sessionType: 'old' });
    await expectModelSwitchSameAsLines({
      fromModel: 'kimi-k2',
      toModel: 'kimi-k3',
      sessionType: 'new',
      hint: 'The new model reads images.',
      warning: 'The new model costs more per token.',
    });
    await expectModelSwitchSameAsLines({ fromModel: 'high', toModel: 'low', sessionType: 'old', kind: 'effort' });
  });

  it('selects the row under the pointer and picks it on a click, as the lines did', async () => {
    const picked = await expectCacheHintSameAsLines([
      pointer(35, 'Start a new session'),
      pointer(35, 'Compact and continue'),
      pastClickGuard,
      click('Start a new session'),
    ]);
    expect(picked).toEqual(['new']);

    const onSelect = vi.fn();
    const dialog = Object.assign(cacheHint(onSelect), { handleMouse: () => undefined });
    const screen = await showOnDomHost(dialog, WIDE);
    try {
      pastClickGuard(screen);
      pointer(35, 'Continue as-is')(screen);
      await screen.vt.waitForRender();
      expect(screen.vt.getViewport().find((row) => row.includes('Continue as-is'))).toContain('❯ Continue as-is');
      click('Start a new session')(screen);
      await screen.vt.waitForRender();
      expect(onSelect).toHaveBeenCalledExactlyOnceWith('new');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('wraps a note and a description that do not fit, where the lines cut them', async () => {
    const shown = await Promise.all([true, false].map((linesOnly) => showOnDomHost(linesOnly ? asLines(cacheHint()) : cacheHint())));
    try {
      const [before, after] = shown.map((screen) => screen.vt.getViewport().map((row) => row.trimEnd()));
      expect(before!.filter((row) => row.endsWith('...'))).toHaveLength(4);
      expect(after!.filter((row) => row.endsWith('...') || row.endsWith('…'))).toEqual([]);
      const text = after!.map((row) => row.trim()).join(' ');
      expect(text).toContain('Cache expired — the next message re-sends the entire history at full price.');
      expect(text).toContain('one-time compact cost · cheapest way to keep this topic');
    } finally {
      for (const screen of shown) screen.state.ui.stop();
    }
  });

  it('fades without the focus, as the lines did', async () => {
    await expectCacheHintSameAsLines([blurToEditor]);
  });

  it('follows a theme switch as the lines did', async () => {
    await expectCacheHintSameAsLines([switchToLight]);
  });

  it('copies its rows without the pointer or the indentation', async () => {
    const screen = await showOnDomHost(cacheHint(), WIDE);
    try {
      const rows = screen.vt.getViewport();
      const top = rows.findIndex((row) => row.includes('This session'));
      const below = rows.findIndex((row) => row.includes("Don't ask me again")) + 1;
      const from = rows[top]!.indexOf('This session') + 1;
      screen.vt.sendInput(`\u001B[<0;${String(from)};${String(top + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;1;${String(below + 1)}M`);
      screen.vt.sendInput(`\u001B[<0;1;${String(below + 1)}m`);
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual([
        [
          'This session has been idle for 1h 5m and is ~178k tokens.',
          '↑↓ navigate · Enter select · Esc cancel',
          '',
          'Cache expired — the next message re-sends the entire history at full price.',
          'Compact and continue\tone-time compact cost · cheapest way to keep this topic',
          'Start a new session\tzero context cost · best for a new task',
          'Continue as-is\tfull history kept · highest cost per turn',
          "Don't ask me again",
        ].join('\n'),
      ]);
    } finally {
      screen.state.ui.stop();
    }
  });
});
