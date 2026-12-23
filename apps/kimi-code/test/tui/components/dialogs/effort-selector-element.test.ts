import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EffortSelectorComponent, type EffortSelectorOptions } from '#/tui/components/dialogs/effort-selector';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  asLines,
  blurToEditor,
  copyRows,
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

const LEFT = '\u001B[D';
const RIGHT = '\u001B[C';

type Options = Omit<EffortSelectorOptions, 'onSelect' | 'onCancel' | 'onSessionOnlySelect'>;

const PLAIN: Options = { efforts: ['off', 'low', 'high', 'max'], currentValue: 'high' };

const FULL: Options = {
  title: 'Select thinking effort for kimi-k3',
  efforts: ['off', 'low', 'medium', 'high', 'max'],
  currentValue: 'low',
  warning: 'Note: Switching effort invalidates the existing prompt cache. Use /new to avoid extra token costs.',
  descriptions: { low: 'Light reasoning.', high: 'Deeper reasoning.', max: '' },
};

function selector(options: Options, record: (effort: string) => void): EffortSelectorComponent {
  return new EffortSelectorComponent({
    ...options,
    onSelect: record,
    onSessionOnlySelect: options === FULL ? (effort) => record(`session:${effort}`) : undefined,
    onCancel: vi.fn(),
  });
}

function expectSameAsLines(options: Options, steps: readonly Step[] = [], width = 80): Promise<readonly string[]> {
  return expectElementsSameAsLines<string>((record) => selector(options, record), steps, { width });
}

const altClick =
  (text: string): Step =>
  (screen) => {
    pointer(8, text)(screen);
    pointer(8, text, 'm')(screen);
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

describe('EffortSelectorComponent on the new host', () => {
  it('draws the efforts and moves the bracketed one as the lines did', async () => {
    await expectSameAsLines(PLAIN, [key(LEFT), key(RIGHT), key(RIGHT), key(RIGHT)]);
  });

  it('draws the title, the wrapped warning and the description of each effort as the lines did', async () => {
    await expectSameAsLines(FULL, [key(RIGHT), key(RIGHT), key(RIGHT), key(RIGHT), key(LEFT), key(LEFT)]);
    await expectSameAsLines(FULL, [key(RIGHT)], 64);
  });

  it('selects the effort under the pointer and picks it on a click, as the lines did', async () => {
    const picked = await expectSameAsLines(FULL, [
      pointer(35, 'Max'),
      pointer(35, 'Off'),
      pastClickGuard,
      pointer(0, 'High'),
      pointer(0, 'High', 'm'),
      altClick('Medium'),
    ]);
    expect(picked).toEqual(['high', 'session:medium']);

    const directPicked: string[] = [];
    const direct = Object.assign(selector(FULL, (effort) => directPicked.push(effort)), {
      handleMouse: () => undefined,
    });
    const screen = await showOnDomHost(direct, { width: 80 });
    try {
      pastClickGuard(screen);
      pointer(35, 'Max')(screen);
      await screen.vt.waitForRender();
      expect(screen.vt.getViewport().join('\n')).toContain('[ Max ]');
      altClick('High')(screen);
      await screen.vt.waitForRender();
      expect(directPicked).toEqual(['session:high']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('fades without the focus, as the lines did', async () => {
    await expectSameAsLines(FULL, [blurToEditor]);
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines(FULL, [
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender(true);
      },
    ]);
  });

  it('moves the efforts and the key hints that do not fit to further rows, where the lines cut them', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const panel = selector(FULL, vi.fn());
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 30 });
        try {
          return screen.vt.getViewport().map((row) => row.trimEnd());
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    const [before, after] = shown;
    expect(before!.filter((row) => row.includes('Off'))).toEqual(['     Off    [ Low ]    Med...']);
    const from = after!.findIndex((row) => row.includes('Select thinking effort'));
    const efforts = after!.findIndex((row) => row.includes('Off'));
    expect(after!.slice(efforts, efforts + 4)).toEqual([
      '     Off    [ Low ]',
      '     Medium      High',
      '     Max',
      '  Light reasoning.',
    ]);
    const hints = after!.slice(from + 1, after!.findIndex((row) => row.includes('Note:')));
    expect(hints.map((row) => row.trim())).toEqual(['←→ switch · Enter select ·', 'Alt+S session-only ·', 'Esc cancel']);
  });

  it('picks an effort on a further row with the pointer, and passes from row to row with ←/→', async () => {
    const picked: string[] = [];
    const screen = await showOnDomHost(selector(FULL, (effort) => picked.push(effort)), { width: 30 });
    const shows = async (label: string): Promise<void> => {
      await screen.vt.waitForRender();
      expect(screen.vt.getViewport().join('\n')).toContain(`[ ${label} ]`);
    };
    try {
      pastClickGuard(screen);
      for (const label of ['Off', 'Medium', 'Max', 'High', 'Low']) {
        pointer(35, label)(screen);
        await shows(label);
      }
      for (const label of ['Medium', 'High', 'Max']) {
        key(RIGHT)(screen);
        await shows(label);
      }
      for (const label of ['High', 'Medium', 'Low']) {
        key(LEFT)(screen);
        await shows(label);
      }
      for (const label of ['Off', 'High', 'Max']) {
        pointer(0, label)(screen);
        pointer(0, label, 'm')(screen);
      }
      expect(picked).toEqual(['off', 'high', 'max']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies the efforts without the brackets or the indentation', async () => {
    const screen = await showOnDomHost(selector(FULL, vi.fn()));
    try {
      expect(await copyRows(screen, copies, 'Select thinking effort', 'Light reasoning.')).toBe(
        [
          'Select thinking effort for kimi-k3',
          '←→ switch · Enter select · Alt+S session-only · Esc cancel',
          'Note: Switching effort invalidates the existing prompt cache. Use /new to avoid extra token costs.',
          '',
          'Off  Low  Medium  High  Max',
          'Light reasoning.',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });
});
