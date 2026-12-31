import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QuestionDialogComponent } from '#/tui/components/dialogs/question-dialog';
import { DOCK_QUESTION_ROWS } from '#/tui/constant/rendering';
import { setLocale } from '#/tui/i18n';
import type { PendingQuestion, QuestionPanelResponse } from '#/tui/reverse-rpc/types';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';

import {
  blurToEditor,
  click,
  drag,
  dragRows,
  key,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  wheel,
  type Screen,
} from '../../../helpers/element-parity';

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const RIGHT = '\u001B[C';
const ESC = '\u001B';
const NOTHING = { copied: undefined, highlighted: [] };

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountQuestion(dialog: QuestionDialogComponent, width = 92, height = 30): Promise<Screen> {
  const screen = await showOnDomHost(dialog, { width, height });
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
  setLocale('en');
});

async function openTwoQuestions() {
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
  const dialog = new QuestionDialogComponent(request, (res) => answers.push(res), 6, undefined, {
    layout: { maxBodyRows: 12 },
  });
  expect(DOM_ELEMENT in dialog).toBe(true);
  const screen = await mountQuestion(dialog);
  pastClickGuard(screen);
  return { screen, document: (screen.state.ui as TuiDomScreen).document, dialog, answers };
}

describe('QuestionDialogComponent on TuiDomScreen', () => {
  it('copies the question and its options without how many of them are shown, and selects nothing from a drag that starts on that count', async () => {
    const request: PendingQuestion = {
      data: {
        id: 'q-range',
        tool_call_id: 'tc-range',
        questions: [
          {
            question: 'Pick one item',
            multi_select: false,
            options: Array.from({ length: 10 }, (_, index) => ({ label: `Item ${String(index + 1)}` })),
          },
        ],
      },
    };
    const screen = await mountQuestion(new QuestionDialogComponent(request, vi.fn(), 4));
    pastClickGuard(screen);
    const rows = screen.vt.getViewport();
    const range = rows.findIndex((row) => row.includes('showing 1-4 of 11'));
    const question = rows.findIndex((row) => row.includes('Pick one item'));
    expect(
      await drag(screen, copies, { x: rows[range]!.indexOf('showing'), y: range }, { x: 0, y: question }),
    ).toEqual(NOTHING);
    expect(await dragRows(screen, copies, 'Pick one item', 'showing 1-4 of 11')).toEqual({
      copied: ['Pick one item', '', 'Item 1', 'Item 2', 'Item 3', 'Item 4'].join('\n'),
      highlighted: ['Pick one item', 'Item 1', 'Item 2', 'Item 3', 'Item 4'],
    });
  });

  it('copies the review without its Submit and Cancel buttons, and selects nothing from a drag that starts on them', async () => {
    const { screen } = await openTwoQuestions();
    screen.vt.sendInput(RIGHT);
    screen.vt.sendInput(RIGHT);
    await settle(screen);
    const rows = screen.vt.getViewport();
    const prompt = rows.findIndex((row) => row.includes('Ready to submit'));
    for (const start of ['[1] Submit', '[2] Cancel']) {
      const y = rows.findIndex((row) => row.includes(start));
      expect(await drag(screen, copies, { x: rows[y]!.indexOf(start), y }, { x: 0, y: prompt }), start).toEqual(NOTHING);
    }
    expect(await dragRows(screen, copies, 'Ready to submit', '[2] Cancel')).toEqual({
      copied: 'Ready to submit your answers?',
      highlighted: ['Ready to submit your answers?'],
    });
  });

  it('copies the questions and answers of the review without its title or "Not answered", and selects nothing from a drag that starts on them', async () => {
    const { screen } = await openTwoQuestions();
    screen.vt.sendInput('1');
    screen.vt.sendInput(RIGHT);
    await settle(screen);
    const rows = screen.vt.getViewport();
    const title = rows.findIndex((row) => row.includes('Review your answer before submit'));
    const below = rows.findIndex((row) => row.includes('[2] Cancel')) + 1;
    for (const start of ['Review your answer before submit', 'Not answered']) {
      const y = rows.findIndex((row) => row.includes(start));
      expect(await drag(screen, copies, { x: rows[y]!.indexOf(start), y }, { x: 0, y: below }), start).toEqual(NOTHING);
    }
    expect(await drag(screen, copies, { x: 0, y: title - 1 }, { x: 0, y: below })).toEqual({
      copied: [
        'Some questions are still unanswered.',
        '',
        'Which runtime?',
        'Node',
        'Which features?',
        '',
        'Ready to submit your answers?',
      ].join('\n'),
      highlighted: ['Some questions are still unanswered.', 'Which runtime?', 'Node', 'Which features?', 'Ready to submit your answers?'],
    });
  });

  it('is dismissed by the first Esc while text of the question is selected', async () => {
    const { screen, answers } = await openTwoQuestions();
    const text = 'Which runtime?';
    pointer(0, text)(screen);
    pointer(32, text, 'M', text.length - 1)(screen);
    pointer(0, text, 'm', text.length - 1)(screen);
    await settle(screen);
    expect(copies).toEqual([text]);

    screen.vt.sendInput(ESC);
    await settle(screen);
    expect(answers).toEqual([{ answers: [] }]);
  });

  it('highlights the tab under the pointer, and selects the option under it', async () => {
    const { screen } = await openTwoQuestions();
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
  });

  it('keeps the blank line between two paragraphs under the question', async () => {
    const request: PendingQuestion = {
      data: {
        id: 'q-body',
        tool_call_id: 'tc-body',
        questions: [
          {
            question: 'Which runtime?',
            body: 'First paragraph\n\nSecond paragraph',
            multi_select: false,
            options: [{ label: 'Node' }, { label: 'Bun' }],
          },
        ],
      },
    };
    const screen = await mountQuestion(
      new QuestionDialogComponent(request, vi.fn(), 6, undefined, { layout: { maxBodyRows: 12 } }),
    );
    const rows = screen.vt.getViewport();
    const first = rows.findIndex((row) => row.includes('First paragraph'));
    expect(rows[first + 1]!.trim()).toBe('');
    expect(rows[first + 2]).toContain('Second paragraph');
  });

  it('switches questions with the wheel and a click on a tab, and checks an option with a click', async () => {
    const { screen } = await openTwoQuestions();
    wheel('Runtime', true)(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Which features?');
    click('SSR')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('[✓] SSR');
    click('Runtime')(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('Which runtime?');
  });

  it.each([
    { way: 'Tab', leave: key('\t'), shown: 'Which features?', back: click('Runtime') },
    { way: '↑', leave: key(UP), shown: '→ [2] Bun', back: () => {} },
    { way: 'a click on another tab', leave: click('Features'), shown: 'Which features?', back: click('Runtime') },
    { way: 'a click on another option', leave: click('[1] Node'), shown: '→ [1] Node', back: () => {} },
  ])('keeps the answer being typed when $way leaves its field', async ({ leave, shown, back }) => {
    const { screen, document } = await openTwoQuestions();
    click('Custom runtime')(screen);
    await settle(screen);
    const input = document.activeElement as Input;
    expect(input).toBeInstanceOf(Input);
    expect(screen.vt.getViewport().join('\n')).toContain('Type your answer, then press Enter to save.');
    screen.vt.sendInput('deno 你好');
    await settle(screen);

    leave(screen);
    await settle(screen);
    expect(document.activeElement).toBeNull();
    expect(screen.vt.getViewport().join('\n')).toContain(shown);

    back(screen);
    await settle(screen);
    click('Custom runtime: deno 你好')(screen);
    await settle(screen);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('deno 你好');
  });

  it('keeps the answer beside its Chinese label when it leaves the field', async () => {
    setLocale('zh');
    const { screen } = await openTwoQuestions();
    for (const data of ['3', 'deno']) screen.vt.sendInput(data);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('→ [3] Custom runtime：deno');
    screen.vt.sendInput(UP);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('  [3] Custom runtime：deno');
  });

  it('shows the typed answer in the review, fades it without the focus, and submits it', async () => {
    const { screen, dialog, answers } = await openTwoQuestions();
    wheel('Runtime', true)(screen);
    await settle(screen);
    click('SSR')(screen);
    await settle(screen);
    click('Runtime')(screen);
    await settle(screen);
    click('Custom runtime')(screen);
    await settle(screen);
    screen.vt.sendInput('deno 你好');
    screen.vt.sendInput('\r');
    await settle(screen);
    const review = screen.vt.getViewport().join('\n');
    expect(review).toContain('Review your answer before submit');
    expect(review).toContain('deno 你好');
    expect(review).toContain('SSR');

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

  it('chooses the pressed option when the press scrolls the list of options', async () => {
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
    const screen = await mountQuestion(new QuestionDialogComponent(request, vi.fn(), 6), 52);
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

  });

  it('keeps the cursor inside the field when a wide answer is longer than it, and submits all of it', async () => {
    const answers: QuestionPanelResponse[] = [];
    const request: PendingQuestion = {
      data: {
        id: 'q-wide',
        tool_call_id: 'tc-wide',
        questions: [
          {
            question: 'Pick an item or write your own',
            multi_select: false,
            other_label: 'Custom CJK',
            options: [{ label: 'Option 1' }],
          },
        ],
      },
    };
    const screen = await mountQuestion(
      new QuestionDialogComponent(request, (res) => answers.push(res), 6),
      52,
    );
    pastClickGuard(screen);
    click('Custom CJK')(screen);
    await settle(screen);
    const input = (screen.state.ui as TuiDomScreen).document.activeElement as Input;
    const rect = input.getBoundingClientRect();
    const answer = '你好世界测试输入满宽双宽中文光标推进验证一二三四五';
    screen.vt.sendInput(answer);
    await settle(screen);
    const cursor = screen.vt.getCursorPosition()!;
    expect(cursor.y).toBe(rect.y);
    expect(cursor.x).toBeGreaterThanOrEqual(rect.x);
    expect(cursor.x).toBeLessThan(rect.x + rect.width);
    for (let col = 0; col < screen.vt.columns; col++) {
      expect(screen.vt.getCell(col, cursor.y).inverse).toBe(false);
    }

    screen.vt.sendInput('\r');
    await settle(screen);
    click('[1] Submit')(screen);
    await settle(screen);
    expect(answers).toEqual([{ answers: [answer], method: 'enter' }]);
  });

  it.each([
    { way: 'its number', keys: ['5'] },
    { way: 'the arrows and Enter', keys: [DOWN, DOWN, DOWN, DOWN, '\r'] },
  ])('shows the answer being typed, its caret and the option after it in a short terminal, opened with $way', async ({ keys }) => {
    const request: PendingQuestion = {
      data: {
        id: 'q-short',
        tool_call_id: 'tc-short',
        questions: [
          {
            header: 'Runtime',
            question: 'Which runtime should the service use?',
            multi_select: false,
            options: Array.from({ length: 4 }, (_, index) => ({
              label: `Runtime ${String(index + 1)}`,
              description: 'What this runtime is good at',
            })),
          },
        ],
      },
    };
    const dialog = new QuestionDialogComponent(request, vi.fn(), 6, undefined, {
      layout: { maxBodyRows: DOCK_QUESTION_ROWS },
    });
    const screen = await mountQuestion(dialog, 100, 18);
    for (const data of keys) screen.vt.sendInput(data);
    await settle(screen);
    for (const data of 'deno') screen.vt.sendInput(data);
    await settle(screen);
    const rows = screen.vt.getViewport();
    const answerY = rows.findIndex((row) => row.includes('[5] Other: deno'));
    expect(answerY, rows.join('\n')).toBeGreaterThan(0);
    expect(screen.vt.getCursorPosition()).toEqual({
      x: rows[answerY]!.indexOf('deno') + 'deno'.length,
      y: answerY,
    });

    screen.vt.sendInput(DOWN);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('→ [1] Runtime 1');
  });
});
