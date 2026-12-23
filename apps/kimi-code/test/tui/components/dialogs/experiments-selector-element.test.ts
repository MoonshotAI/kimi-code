import type { ExperimentalFeatureState } from '@moonshot-ai/kimi-code-sdk';
import { DOM_ELEMENT, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ExperimentsSelectorComponent,
  type ExperimentalFeatureDraftChange,
} from '#/tui/components/dialogs/experiments-selector';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  asLines,
  blurToEditor,
  click,
  expectSameBothWays,
  key,
  pastClickGuard,
  pointer,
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

const DOWN = '\u001B[B';
const PAGE_DOWN = '\u001B[6~';
const BACKSPACE = '\u007F';
const ESC = '\u001B';
const DEFAULT_BACKGROUND = '0:-1';
const APPLY = '[ Apply changes and reload ]';

function feature(overrides: Partial<ExperimentalFeatureState>): ExperimentalFeatureState {
  return {
    id: 'prompt_prediction',
    title: 'Prompt prediction',
    description: 'Predict the next prompt after a completed main-agent turn.',
    stage: 'experimental',
    effectTiming: 'immediate',
    env: 'KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION',
    enabled: false,
    active: false,
    source: 'default',
    ...overrides,
  };
}

const FEATURES: readonly ExperimentalFeatureState[] = [
  feature({}),
  feature({
    id: 'tower',
    title: 'Tower mode',
    description: 'Coordinate multiple agents on a shared objective.',
    effectTiming: 'restart',
    env: 'KIMI_CODE_EXPERIMENTAL_TOWER',
    enabled: true,
    source: 'config',
    configValue: true,
  }),
  feature({
    id: 'context_preview',
    title: 'Context preview',
    description: 'Show what the next request sends before it goes out.',
    stage: 'beta',
    effectTiming: 'next-session',
    env: 'KIMI_CODE_EXPERIMENTAL_CONTEXT_PREVIEW',
  }),
  feature({ id: 'locked', title: 'Locked feature', source: 'env', enabled: true }),
  feature({ id: 'ga_thing', title: 'GA thing', stage: 'ga', enabled: true }),
];

const MANY: readonly ExperimentalFeatureState[] = [
  ...FEATURES,
  ...Array.from({ length: 9 }, (_, index) =>
    feature({ id: `extra_${String(index)}`, title: `Extra feature ${String(index)}`, description: `Extra number ${String(index)}.` }),
  ),
];

function lab(features: readonly ExperimentalFeatureState[], onApply = vi.fn()): ExperimentsSelectorComponent {
  return new ExperimentsSelectorComponent({ features, onApply, onCancel: vi.fn() });
}

function drawnByElements(component: object): Step {
  return () => {
    expect(DOM_ELEMENT in component).toBe(true);
    expect((component as DomComponent)[DOM_ELEMENT]().isConnected).toBe(true);
  };
}

function expectLabSameAsLines(
  features: readonly ExperimentalFeatureState[],
  steps: readonly Step[],
  options: { width?: number; height?: number } = {},
): Promise<readonly ExperimentalFeatureDraftChange[][]> {
  let shown: ExperimentsSelectorComponent | undefined;
  return expectSameBothWays<ExperimentalFeatureDraftChange[]>(
    (onApply, linesOnly) => {
      const selector = new ExperimentsSelectorComponent({
        features,
        onApply: (changes) => onApply([...changes]),
        onCancel: vi.fn(),
      });
      if (linesOnly) return asLines(selector);
      shown = selector;
      return selector;
    },
    [(screen) => drawnByElements(shown!)(screen), ...steps],
    { width: options.width ?? 100, height: options.height ?? 40 },
  );
}

function find(screen: Screen, text: string): { x: number; y: number } {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return { x: rows[y]!.indexOf(text), y };
}

function rowOf(screen: Screen, text: string): string {
  return screen.vt.getViewport()[find(screen, text).y]!;
}

function send(screen: Screen, code: number, final: 'M' | 'm', { x, y }: { x: number; y: number }): void {
  screen.vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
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
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('ExperimentsSelectorComponent on the new host', () => {
  it('draws the tiers, the rows and the apply button as the lines did, through toggles, a search and paging', async () => {
    const applied = await expectLabSameAsLines(FEATURES, [
      key(' '),
      key(DOWN),
      key(DOWN),
      key(' '),
      key(DOWN),
      key(' '),
      key('t'),
      key('o'),
      key('w'),
      key('z'),
      key(BACKSPACE),
      key(ESC),
      key('\r'),
    ]);
    expect(applied).toEqual([
      [
        { id: 'beta', enabled: true },
        { id: 'prompt_prediction', enabled: true },
        { id: 'tower', enabled: false },
      ],
    ]);
    await expectLabSameAsLines(MANY, [key(PAGE_DOWN), key(DOWN), key(PAGE_DOWN), key('x'), key('t')], { height: 60 });
  });

  it('draws as the lines did without the focus and after a theme switch', async () => {
    await expectLabSameAsLines(FEATURES, [
      key(' '),
      blurToEditor,
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender();
      },
    ]);
  });

  it.each([80, 60, 44])('shows the end of every row beside the scroll bar of a list that does not fit in %i columns', async (width) => {
    const screen = await showOnDomHost(lab(FEATURES), { width, height: 20 });
    try {
      const barColumn = width - 2;
      const rows = screen.vt.getViewport();
      expect(rows.some((row) => row[barColumn] === '┃')).toBe(true);
      const shown = rows.map((row) => row.slice(0, barColumn).trim());
      expect(shown.join(' ')).toContain('Turn on all Beta features at once without overwriting individual settings.');
      const ids = shown.filter((row) => row.startsWith('id '));
      expect(ids.length).toBeGreaterThan(1);
      const variables = ['KIMI_CODE_EXPERIMENTAL_FLAG', ...FEATURES.map(({ env }) => env)];
      for (const id of ids) {
        expect(id.endsWith('…') || variables.some((name) => id.includes(name)), id).toBe(true);
      }
    } finally {
      screen.state.ui.stop();
    }
  });

  it('wraps a heading and breaks a word too long for a row, where the lines cut both', async () => {
    const features = [feature({ description: `See ${'p'.repeat(70)}` })];
    const shown = await Promise.all(
      [true, false].map((linesOnly) => {
        const selector = lab(features);
        return showOnDomHost(linesOnly ? asLines(selector) : selector);
      }),
    );
    try {
      const [before, after] = shown.map((screen) =>
        screen.vt.getViewport().filter((row) => /Experimental|and enable as needed|See|pppp/.test(row)),
      );
      expect(before).toEqual([
        '  Experimental  Agent explorations — still evolving, rev...',
        '     See',
        `     ${'p'.repeat(53)}…`,
      ]);
      expect(after).toEqual([
        '  Experimental  Agent explorations — still evolving, review',
        '  and enable as needed',
        '     See',
        `     ${'p'.repeat(54)}`,
        `     ${'p'.repeat(16)}`,
      ]);
    } finally {
      for (const screen of shown) screen.state.ui.stop();
    }
  });

  it('moves the pointer to the row under the mouse, toggles it on a click and pages on the wheel', async () => {
    const selector = Object.assign(lab(MANY), { handleMouse: () => undefined });
    const screen = await showOnDomHost(selector, { width: 100, height: 60 });
    try {
      expect(rowOf(screen, 'Enable all Beta features')).toContain('❯ Enable all Beta features');
      pointer(35, 'Coordinate multiple agents')(screen);
      await settle(screen);
      expect(rowOf(screen, 'Tower mode')).toContain('❯ Tower mode');
      expect(rowOf(screen, 'Enable all Beta features')).not.toContain('❯');
      click('Tower mode')(screen);
      await settle(screen);
      expect(rowOf(screen, 'Tower mode')).toContain('Tower mode  enabled');
      pastClickGuard(screen);
      click('Tower mode')(screen);
      await settle(screen);
      expect(rowOf(screen, 'Tower mode')).toContain('Tower mode  disabled');
      expect(rowOf(screen, 'id tower')).toContain('· modified');
      expect(rowOf(screen, APPLY)).toContain('1 change');
      pointer(65, 'Tower mode')(screen);
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('Extra feature 4');
      expect(screen.vt.getViewport().join('\n')).not.toContain('Tower mode');
      pointer(64, 'Extra feature 4')(screen);
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('Tower mode');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('applies from the button on a release inside it, shows hover and press, and cancels on a drag out', async () => {
    const onApply = vi.fn();
    const selector = lab(FEATURES, onApply);
    const screen = await showOnDomHost(selector, { width: 100, height: 40 });
    try {
      await knowBackground(screen);
      const button = find(screen, APPLY);
      const on = { x: button.x + 2, y: button.y };
      const off = { x: button.x + APPLY.length + 20, y: button.y };
      send(screen, 35, 'M', on);
      await settle(screen);
      expect(background(screen, on)).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', on);
      send(screen, 0, 'm', on);
      await settle(screen);
      expect(onApply).not.toHaveBeenCalled();

      key(' ')(screen);
      await settle(screen);
      expect(rowOf(screen, APPLY)).toContain('1 change');
      send(screen, 35, 'M', off);
      send(screen, 35, 'M', on);
      await settle(screen);
      const hovered = background(screen, on);
      expect(hovered).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', on);
      await settle(screen);
      const pressed = background(screen, on);
      expect(pressed).not.toBe(DEFAULT_BACKGROUND);
      expect(pressed).not.toBe(hovered);
      send(screen, 32, 'M', off);
      await settle(screen);
      expect(background(screen, on)).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'm', off);
      await settle(screen);
      expect(onApply).not.toHaveBeenCalled();

      send(screen, 35, 'M', on);
      send(screen, 0, 'M', on);
      send(screen, 0, 'm', on);
      await settle(screen);
      expect(background(screen, on)).toBe(hovered);
      expect(onApply).toHaveBeenCalledOnce();
      expect(onApply).toHaveBeenCalledWith([{ id: 'beta', enabled: true }]);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('takes the focus on the first click while it is elsewhere, and acts on the next', async () => {
    const selector = lab(FEATURES);
    const screen = await showOnDomHost(selector, { width: 100, height: 40 });
    try {
      pastClickGuard(screen);
      blurToEditor(screen);
      await settle(screen);
      click('Tower mode')(screen);
      await settle(screen);
      expect(screen.state.ui.getFocusedComponent()).toBe(selector);
      expect(rowOf(screen, 'Tower mode')).toContain('Tower mode  enabled');
      click('Tower mode')(screen);
      await settle(screen);
      expect(rowOf(screen, 'Tower mode')).toContain('Tower mode  disabled');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies its rows without the pointer, the indentation or the button', async () => {
    const selector = lab(FEATURES.slice(0, 2));
    const screen = await showOnDomHost(selector, { width: 100, height: 40 });
    try {
      const title = find(screen, 'Lab');
      const below = find(screen, APPLY).y + 1;
      send(screen, 0, 'M', { x: title.x, y: title.y });
      send(screen, 32, 'M', { x: 0, y: below });
      send(screen, 0, 'm', { x: 0, y: below });
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual([
        [
          'Lab  (type to search)',
          '↑↓ navigate · Space toggle · Enter apply · Esc cancel',
          '',
          'Beta  Coming soon — try them early',
          'Enable all Beta features  disabled',
          'id beta · default · KIMI_CODE_EXPERIMENTAL_FLAG',
          'Turn on all Beta features at once without overwriting individual settings.',
          '',
          'Experimental  Agent explorations — still evolving, review and enable as needed',
          'Prompt prediction  disabled',
          'id prompt_prediction · default · KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION',
          'Predict the next prompt after a completed main-agent turn.',
          'Tower mode  enabled',
          'id tower · config · KIMI_CODE_EXPERIMENTAL_TOWER · restart required',
          'Coordinate multiple agents on a shared objective.',
          '',
          'no changes',
        ].join('\n'),
      ]);
    } finally {
      screen.state.ui.stop();
    }
  });
});
