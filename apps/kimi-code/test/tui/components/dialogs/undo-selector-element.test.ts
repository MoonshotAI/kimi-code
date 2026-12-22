import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DockPart } from '#/tui/components/chrome/dock-section';
import {
  UndoSelectorComponent,
  type UndoChoice,
  type UndoSelectorOptions,
} from '#/tui/components/dialogs/undo-selector';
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

class LineUndoSelector extends UndoSelectorComponent {
  protected override partElement(_part: DockPart): undefined {
    return undefined;
  }
}

function choices(count: number): UndoChoice[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `turn-${String(i + 1)}`,
    count: count - i,
    input: `prompt ${String(i + 1)}`,
    label: `Message ${String(i + 1)}`,
  }));
}

function options(onSelect: (choice: UndoChoice) => void = vi.fn()): UndoSelectorOptions {
  return { choices: choices(8), layout: { maxBodyRows: 5, follow: 'end' }, onSelect, onCancel: vi.fn() };
}

async function expectSameAsLines(steps: readonly Step[] = []): Promise<readonly string[]> {
  await expectDrawnByElements(new UndoSelectorComponent(options()), [
    'Select messages to undo',
    '↑↓ navigate · Enter select · Esc cancel',
    'Message 4',
    'Message 8',
  ]);
  return expectSameBothWays<string>((record, linesOnly) => {
    const all = options((choice) => record(choice.id));
    return linesOnly ? new LineUndoSelector(all) : new UndoSelectorComponent(all);
  }, steps);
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

describe('UndoSelectorComponent on the new host', () => {
  it('draws its head and foot as elements, as the lines did while the choice moves', async () => {
    const picked = await expectSameAsLines([key(UP), key(UP), key(UP), key(DOWN), key('\r')]);
    expect(picked).toEqual(['turn-6']);
  });

  it('selects the turn under the pointer and undoes it on a click, as the lines did', async () => {
    const picked = await expectSameAsLines([
      wheel('Select messages to undo', false),
      pointer(35, 'Message 6'),
      pointer(35, 'Message 5'),
      pastClickGuard,
      click('Message 7'),
    ]);
    expect(picked).toEqual(['turn-7']);
  });

  it('fades without the focus, as the lines did', async () => {
    await expectSameAsLines([blurToEditor]);
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines([
      (screen) => {
        currentTheme.setPalette(lightColors);
        screen.state.ui.requestRender();
      },
    ]);
  });

  it('copies its title, hint and message choices without the pointer or the indentation, and drags the scrollbar', async () => {
    const onSelect = vi.fn();
    const screen = await showOnDomHost(new UndoSelectorComponent(options(onSelect)));
    try {
      pastClickGuard(screen);
      const rows = screen.vt.getViewport();
      const top = rows.findIndex((row) => row.includes('Select messages to undo'));
      const hint = rows.findIndex((row) => row.includes('↑↓ navigate'));
      const from = rows[top]!.indexOf('Select') + 1;
      const end = rows[hint]!.indexOf('cancel') + 'cancel'.length;
      screen.vt.sendInput(`\u001B[<0;${String(from)};${String(top + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;${String(end)};${String(hint + 1)}M`);
      screen.vt.sendInput(`\u001B[<0;${String(end)};${String(hint + 1)}m`);
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();

      const firstChoice = rows.findIndex((row) => row.includes('Message 4'));
      const lastChoice = rows.findIndex((row) => row.includes('Message 8'));
      const choiceStart = rows[firstChoice]!.indexOf('Message 4') + 1;
      const choiceEnd = rows[lastChoice]!.indexOf('Message 8') + 'Message 8'.length;
      screen.vt.sendInput(`\u001B[<0;${String(choiceStart)};${String(firstChoice + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;${String(choiceEnd)};${String(lastChoice + 1)}M`);
      screen.vt.sendInput(`\u001B[<0;${String(choiceEnd)};${String(lastChoice + 1)}m`);
      for (let frame = 0; frame < 20 && copies.length < 2; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual([
        'Select messages to undo\n↑↓ navigate · Enter select · Esc cancel',
        'Message 4\nMessage 5\nMessage 6\nMessage 7\nMessage 8',
      ]);
      expect(onSelect).not.toHaveBeenCalled();

      const thumbRow = rows.findIndex((row, index) => index >= firstChoice && index <= lastChoice && row.includes('┃'));
      expect(thumbRow).toBeGreaterThanOrEqual(firstChoice);
      const barColumn = rows[thumbRow]!.indexOf('┃') + 1;
      screen.vt.sendInput(`\u001B[<0;${String(barColumn)};${String(thumbRow + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;${String(barColumn)};${String(firstChoice + 1)}M`);
      screen.vt.sendInput(`\u001B[<0;${String(barColumn)};${String(firstChoice + 1)}m`);
      await screen.vt.waitForRender();
      expect(screen.vt.getViewport().join('\n')).toContain('Message 1');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('updates the selected turn under a stationary pointer on wheel scroll without hijacking keyboard navigation', async () => {
    const onSelect = vi.fn();
    const selector = new UndoSelectorComponent({
      choices: choices(12),
      layout: { maxBodyRows: 5, follow: 'end' },
      onSelect,
      onCancel: vi.fn(),
    });
    const screen = await showOnDomHost(selector);
    try {
      const initialRows = screen.vt.getViewport();
      const targetY = initialRows.findIndex((row) => row.includes('Message 10'));
      expect(targetY).toBeGreaterThan(0);
      const targetX = initialRows[targetY]!.indexOf('Message 10') + 1;
      const sgrRow = targetY + 1;

      screen.vt.sendInput(`\u001B[<35;${String(targetX)};${String(sgrRow)}M`);
      await settle(screen);
      expect(screen.vt.getViewport()[targetY]).toContain('❯ Message 10');

      screen.vt.sendInput(`\u001B[<64;${String(targetX)};${String(sgrRow)}M`);
      await settle(screen);
      expect(screen.vt.getViewport()[targetY]).toContain('❯ Message 9');

      screen.vt.sendInput(`\u001B[<65;${String(targetX)};${String(sgrRow)}M`);
      await settle(screen);
      expect(screen.vt.getViewport()[targetY]).toContain('❯ Message 10');

      for (let step = 0; step < 8; step++) key(UP)(screen);
      await settle(screen);
      expect(screen.vt.getViewport().some((row) => row.includes('❯ Message 2'))).toBe(true);

      key('\r')(screen);
      await settle(screen);
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'turn-2' }));
    } finally {
      screen.state.ui.stop();
    }
  });
});
