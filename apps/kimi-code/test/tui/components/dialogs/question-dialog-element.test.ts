import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QuestionDialogComponent } from '#/tui/components/dialogs/question-dialog';
import type { PendingQuestion, QuestionPanelResponse } from '#/tui/reverse-rpc/types';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';

import {
  blurToEditor,
  click,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  wheel,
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

const UP = '\u001B[A';
const ESC = '\u001B';
const ALT_Z = '\u001Bz';
const ALT_SHIFT_Z = '\u001BZ';
const SELECT_ALL = '\u001B[97;9u';
const CTRL_C = '\u0003';

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountQuestion(dialog: QuestionDialogComponent, width = 92): Promise<Screen> {
  const screen = await showOnDomHost(dialog, { width, height: 30 });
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

describe('QuestionDialogComponent on TuiDomScreen', () => {
  it('supports hover/click/wheel on question tabs and options, activates native DOM Input on Other with IME cursor progression across empty, ASCII, and CJK, preserves drafts across Tab/↑/↓, and fades when unfocused', async () => {
    const answers: QuestionPanelResponse[] = [];
    const request: PendingQuestion = {
      data: {
        id: 'q-dom',
        tool_call_id: 'tc-dom',
        questions: [
          {
            header: 'Runtime',
            question: 'Which runtime?',
            multi_select: false,
            other_label: 'Custom runtime',
            options: [
              { label: 'Node', description: 'Standard Node.js runtime' },
              { label: 'Bun', description: 'Fast JS runtime' },
            ],
          },
          {
            header: 'Features',
            question: 'Which features?',
            multi_select: true,
            options: [{ label: 'SSR' }, { label: 'Edge' }],
          },
        ],
      },
    };
    const dialog = new QuestionDialogComponent(
      request,
      (res) => answers.push(res),
      6,
      undefined,
      { layout: { maxBodyRows: 12 } },
    );
    expect(DOM_ELEMENT in dialog).toBe(true);

    const screen = await mountQuestion(dialog);
    const dom = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);

    const rows = screen.vt.getViewport();
    const tabRowY = rows.findIndex((r) => r.includes('Runtime') && r.includes('Features'));
    const featuresX = rows[tabRowY]!.indexOf('Features');
    const idleTabBg = screen.vt.getCell(featuresX, tabRowY).bg;

    pointer(35, 'Features')(screen);
    await settle(screen);
    expect(screen.vt.getCell(featuresX, tabRowY).bg).not.toBe(idleTabBg);

    const bunRowY = rows.findIndex((r) => r.includes('[2] Bun'));
    const idleBunBg = screen.vt.getCell(8, bunRowY).bg;
    pointer(35, '[2] Bun')(screen);
    await settle(screen);
    expect(screen.vt.getCell(8, bunRowY).bg).not.toBe(idleBunBg);
    expect(screen.vt.getViewport().join('\n')).toContain('→ [2] Bun');

    wheel('Runtime', true)(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Which features?');
    click('SSR')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('[✓] SSR');

    click('Runtime')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Which runtime?');

    click('Custom runtime')(screen);
    await settle(screen);
    const otherInput = dom.document.activeElement as Input;
    expect(otherInput).toBeInstanceOf(Input);
    expect(screen.vt.getViewport().join('\n')).toContain(
      'Type your answer, then press Enter to save.',
    );

    const cursor0 = screen.vt.getCursorPosition()!;
    screen.vt.sendInput('deno ');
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
    expect(otherInput.value).toBe('deno ');
    screen.vt.sendInput(ALT_SHIFT_Z);
    await settle(screen);
    expect(otherInput.value).toBe('deno 你好');

    screen.vt.sendInput(SELECT_ALL);
    await settle(screen);
    screen.vt.sendInput(CTRL_C);
    await settle(screen);
    expect(copies).toEqual(['deno 你好']);
    expect(answers).toEqual([]);
    screen.vt.sendInput(ESC);
    await settle(screen);

    screen.vt.sendInput('\t');
    await settle(screen);
    expect(dom.document.activeElement).toBeNull();
    expect(screen.vt.getViewport().join('\n')).toContain('Which features?');

    click('Runtime')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Custom runtime: deno 你好');

    click('Custom runtime: deno 你好')(screen);
    await settle(screen);
    expect(dom.document.activeElement).toBe(otherInput);
    screen.vt.sendInput(UP);
    await settle(screen);
    expect(dom.document.activeElement).toBeNull();
    expect(screen.vt.getViewport().join('\n')).toContain('→ [2] Bun');

    click('Custom runtime: deno 你好')(screen);
    await settle(screen);
    expect(dom.document.activeElement).toBe(otherInput);
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Review your answer before submit');
    expect(screen.vt.getViewport().join('\n')).toContain('deno 你好');
    expect(screen.vt.getViewport().join('\n')).toContain('SSR');

    const titleY = screen.vt.getViewport().findIndex((r) => r.trim() === 'question');
    const focusedTitleCell = screen.vt.getCell(3, titleY);
    blurToEditor(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('esc back to question');
    const fadedTitleCell = screen.vt.getCell(3, titleY);
    expect(fadedTitleCell.dim || fadedTitleCell.fg !== focusedTitleCell.fg).toBe(true);

    screen.state.ui.setFocus(dialog);
    await settle(screen);
    click('[1] Submit')(screen);
    await settle(screen);
    expect(answers).toEqual([{ answers: ['deno 你好', 'SSR'], method: 'enter' }]);
  });

  it('commits a sliding-window option click in a single gesture without layout and tracks hardware cursor when double-width CJK overflows Input clientWidth', async () => {
    const answers: QuestionPanelResponse[] = [];
    const tenOptions = Array.from({ length: 10 }, (_, idx) => ({
      label: `Option ${String(idx + 1)}`,
    }));
    const request: PendingQuestion = {
      data: {
        id: 'q-sliding',
        tool_call_id: 'tc-sliding',
        questions: [
          {
            header: 'Q1',
            question: 'Pick first item',
            multi_select: false,
            options: tenOptions,
          },
          {
            header: 'Q2',
            question: 'Pick second item or custom',
            multi_select: false,
            other_label: 'Custom CJK',
            options: tenOptions,
          },
        ],
      },
    };
    const dialog = new QuestionDialogComponent(request, (res) => answers.push(res), 6);
    const screen = await mountQuestion(dialog, 52);
    const dom = screen.state.ui as TuiDomScreen;
    pastClickGuard(screen);

    expect(screen.vt.getViewport().join('\n')).toContain('showing 1-6 of 11');

    click('[6] Option 6')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Pick second item or custom');
    expect(screen.vt.getViewport().join('\n')).toContain('showing 1-6 of 11');

    const rowsBeforePress = screen.vt.getViewport();
    const opt6Y = rowsBeforePress.findIndex((r) => r.includes('[6] Option 6'));
    const opt6X = rowsBeforePress[opt6Y]!.indexOf('Option 6') + 2;
    screen.vt.sendInput(`\u001B[<0;${String(opt6X + 1)};${String(opt6Y + 1)}M`);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('showing 3-8 of 11');
    screen.vt.sendInput(`\u001B[<0;${String(opt6X + 1)};${String(opt6Y + 1)}m`);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Review your answer before submit');
    expect(screen.vt.getViewport().join('\n')).toContain('Option 6');

    click('Q2')(screen);
    await settle(screen);
    for (let step = 0; step < 5; step++) {
      screen.vt.sendInput('\u001B[B');
    }
    await settle(screen);
    click('Custom CJK')(screen);
    await settle(screen);

    const otherInput = dom.document.activeElement as Input;
    expect(otherInput).toBeInstanceOf(Input);
    const inputRect = otherInput.getBoundingClientRect();
    const longCjk = '你好世界测试输入满宽双宽中文光标推进验证一二三四五';
    screen.vt.sendInput(longCjk);
    await settle(screen);

    const cursorAfterOverflow = screen.vt.getCursorPosition()!;
    expect(cursorAfterOverflow.y).toBe(inputRect.y);
    expect(cursorAfterOverflow.x).toBeGreaterThanOrEqual(inputRect.x);
    expect(cursorAfterOverflow.x).toBeLessThan(inputRect.x + inputRect.width);
    for (let col = 0; col < screen.vt.columns; col++) {
      expect(screen.vt.getCell(col, cursorAfterOverflow.y).inverse).toBe(false);
    }

    screen.vt.sendInput('\r');
    await settle(screen);
    click('[1] Submit')(screen);
    await settle(screen);
    expect(answers).toEqual([{ answers: ['Option 6', longCjk], method: 'enter' }]);
  });
});
