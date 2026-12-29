import { Text, TuiDomScreen } from '@moonshot-ai/pi-tui';
import { ScrollView, TextControl, type Element } from '@moonshot-ai/pi-tui/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiKeyInputDialogComponent } from '#/tui/components/dialogs/api-key-input-dialog';
import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import { CustomRegistryImportDialogComponent } from '#/tui/components/dialogs/custom-registry-import';
import { FeedbackInputDialogComponent } from '#/tui/components/dialogs/feedback-input-dialog';
import { GoalQueueEditDialogComponent } from '#/tui/components/dialogs/goal-queue-manager';
import { PluginsPanelComponent } from '#/tui/components/dialogs/plugins-selector';
import { QuestionDialogComponent } from '#/tui/components/dialogs/question-dialog';
import { WorktreeFormComponent } from '#/tui/components/dialogs/worktree-form';
import { setEditorSlot, type TUIState } from '#/tui/tui-state';

import { renderFrameNow, showOnDomHost, type Screen, type Shown } from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const TAB = '\t';
const SHIFT_TAB = '\u001B[Z';
const ESC = '\u001B';
const CTRL_C = '\u0003';
const ALT_Z = '\u001Bz';
const ALT_SHIFT_Z = '\u001BZ';
const SELECT_ALL = '\u001B[97;9u';
const CJK = '你好';

const CARET_KEYS: readonly (readonly [key: string, from: number, to: number])[] = [
  ['\u001B[D', 5, 5],
  ['\u001B[C', 7, 7],
  ['\u001B[H', 0, 0],
  ['\u001B[F', 11, 11],
  ['\u001B[1;2D', 6, 5],
  ['\u001B[1;2C', 6, 7],
  ['\u001B[1;2H', 6, 0],
  ['\u001B[1;2F', 6, 11],
  ['\u001B[1;5D', 3, 3],
  ['\u001B[1;5C', 8, 8],
  ['\u001B[1;3D', 3, 3],
  ['\u001B[1;3C', 8, 8],
  ['\u001B[1;6D', 6, 3],
  ['\u001B[1;6C', 6, 8],
  ['\u001B[1;4D', 6, 3],
  ['\u001B[1;4C', 6, 8],
];

type Done = (result?: unknown) => void;

interface FieldCase {
  readonly field: string;
  readonly make: (done: Done, state: TUIState) => Shown;
  readonly open?: string;
  readonly ascii: string;
  readonly afterUndo: string;
}

const approval = (done: Done): Shown =>
  new ApprovalPanelComponent(
    {
      data: {
        id: 'approval',
        tool_call_id: 'call-approval',
        tool_name: 'Bash',
        action: 'run',
        description: '',
        display: [{ type: 'shell', language: 'bash', command: 'rm -rf ./dist' }],
        choices: [
          { label: 'Approve once', response: 'approved', description: 'Run it one time.' },
          { label: 'Approve session', response: 'approved_for_session' },
          { label: 'Reject', response: 'rejected' },
          { label: 'Reject with feedback', response: 'rejected', requires_feedback: true },
        ],
      },
    },
    done,
    undefined,
    undefined,
    { layout: { maxBodyRows: 8 } },
  );

const question = (done: Done): Shown =>
  new QuestionDialogComponent(
    {
      data: {
        id: 'question',
        tool_call_id: 'call-question',
        questions: [
          {
            question: 'Which runtime?',
            multi_select: false,
            options: ['Node', 'Bun', 'Deno'].map((name) => ({ label: name, description: `Run on ${name}` })),
          },
        ],
      },
    },
    done,
    6,
    undefined,
    { layout: { maxBodyRows: 12 } },
  );

const plugins = (done: Done): Shown =>
  new PluginsPanelComponent({ installed: [], onSelect: done, onCancel: done });

const feedback = (done: Done, state: TUIState): Shown => new FeedbackInputDialogComponent(state.ui, done);

const goalEdit = (done: Done): Shown =>
  new GoalQueueEditDialogComponent({
    goal: { id: 'goal', objective: '', createdAt: '', updatedAt: '' },
    onDone: done,
  });

const registry = (done: Done): Shown => new CustomRegistryImportDialogComponent(done);

const apiKey = (done: Done): Shown => new ApiKeyInputDialogComponent('Moonshot', [], done);

const label = (done: Done): Shown =>
  new ApiKeyInputDialogComponent('Local', [], done, { mask: false, title: 'Custom Label' });

const worktree = (done: Done): Shown =>
  new WorktreeFormComponent({ canMoveSession: true, onSubmit: done, onCancel: done });

const FIELDS: readonly FieldCase[] = [
  { field: 'approval feedback', make: approval, open: '4', ascii: 'no ', afterUndo: 'no' },
  { field: 'question answer', make: question, open: '4', ascii: 'deno ', afterUndo: 'deno' },
  { field: 'plugin URL', make: plugins, open: SHIFT_TAB, ascii: '/tmp/', afterUndo: '' },
  { field: 'feedback text', make: feedback, ascii: 'ok ', afterUndo: 'ok' },
  { field: 'feedback contact', make: feedback, open: TAB, ascii: 'hi@example.com ', afterUndo: 'hi@example.com' },
  { field: 'goal', make: goalEdit, ascii: 'fix ', afterUndo: 'fix' },
  { field: 'registry URL', make: registry, ascii: 'http://x/', afterUndo: '' },
  { field: 'unmasked key', make: label, ascii: 'ab', afterUndo: '' },
  { field: 'worktree name', make: worktree, ascii: 'wt-', afterUndo: '' },
  { field: 'worktree base', make: worktree, open: TAB, ascii: 'main ', afterUndo: 'main' },
];

const MASKED_FIELDS: readonly Omit<FieldCase, 'afterUndo'>[] = [
  { field: 'API key', make: apiKey, ascii: 'sk-123' },
  { field: 'registry token', make: registry, open: TAB, ascii: 'tok-99' },
];

const SMALL_SIZES = [
  { width: 80, height: 16 },
  { width: 60, height: 16 },
  { width: 40, height: 12 },
  { width: 40, height: 8 },
];

const activeScreens: Screen[] = [];

async function openField(
  { make, open }: Pick<FieldCase, 'make' | 'open'>,
  typedAtOnce?: string,
  size = { width: 92, height: 32 },
) {
  const done = vi.fn();
  const placeholder: Shown = { focused: false, render: () => [], invalidate: () => {} };
  const screen = await showOnDomHost(placeholder, size);
  activeScreens.push(screen);
  const send = async (...keys: readonly string[]): Promise<void> => {
    for (const data of keys) screen.vt.sendInput(data);
    await renderFrameNow(screen);
  };
  const panel = make(done, screen.state);
  setEditorSlot(screen.state, panel);
  screen.state.ui.setFocus(panel);
  screen.state.ui.setShowHardwareCursor(true);
  screen.state.ui.requestRender(true);
  await send(...[open, typedAtOnce].filter((data) => data !== undefined));
  const { document } = screen.state.ui as TuiDomScreen;
  const control = document.activeElement;
  if (!(control instanceof TextControl)) throw new Error('the panel did not focus a field');
  return { screen, document, control, done, send };
}

function panelWords(screen: Screen): string[] {
  return screen.vt
    .getViewport()
    .filter((row) => !/transcript line|test-model|context: 0/u.test(row))
    .flatMap((row) => row.replaceAll(/[│╭╮╰╯─┃]/gu, ' ').split(' '))
    .filter((word) => word !== '');
}

function rowAtCursor(screen: Screen): string {
  return screen.vt.getViewport()[screen.vt.getCursorPosition()?.y ?? -1] ?? '';
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  while (activeScreens.length > 0) activeScreens.pop()?.state.ui.stop();
  copies.length = 0;
  vi.useRealTimers();
});

describe('the fields of the panels on TuiDomScreen', () => {
  it.each(FIELDS)('$field: the terminal cursor follows the text and is the only one', async ({ ascii, ...field }) => {
    const { screen, send } = await openField(field);
    const start = screen.vt.getCursorPosition()!;
    await send(ascii);
    expect(screen.vt.getCursorPosition()).toEqual({ x: start.x + ascii.length, y: start.y });
    await send(CJK);
    expect(screen.vt.getCursorPosition()).toEqual({ x: start.x + ascii.length + 4, y: start.y });
    expect(screen.vt.getViewport()[start.y]).toContain(`${ascii}${CJK}`);
    for (let x = 0; x < screen.vt.columns; x++) {
      expect(screen.vt.getCell(x, start.y).inverse).toBe(false);
    }
  });

  it.each(FIELDS)('$field: has the text typed before the panel is drawn, and takes more after it', async ({ ascii, ...field }) => {
    const { control, send } = await openField(field, ascii);
    expect(control.value).toBe(ascii);
    await send(CJK);
    expect(control.value).toBe(`${ascii}${CJK}`);
  });

  it.each(FIELDS)('$field: undoes and redoes the last word', async ({ ascii, afterUndo, ...field }) => {
    const { control, send } = await openField(field);
    await send(ascii);
    await send(CJK);
    await send(ALT_Z);
    expect(control.value).toBe(afterUndo);
    await send(ALT_SHIFT_Z);
    expect(control.value).toBe(`${ascii}${CJK}`);
  });

  it.each([...FIELDS, ...MASKED_FIELDS])('$field: the caret keys move the caret and select, and leave the panel and the transcript as they are', async (field) => {
    const { screen, control, done, send } = await openField(field, undefined, { width: 92, height: 24 });
    const { vt } = screen;
    const cells = Array.from({ length: 11 }, (_, column) => column);
    for (let line = 0; line < 30; line++) {
      screen.state.transcriptContainer.addChild(new Text(`more transcript line ${String(line)}`, 0, 0));
    }
    await send('ab cd ef gh');
    const start = vt.getCursorPosition()!.x - cells.length;
    const text = vt.getViewport();
    for (const [key, from, to] of CARET_KEYS) {
      control.setSelectionRange(6, 6);
      vt.sendInput(key);
      await renderFrameNow(screen);
      const shown = `${JSON.stringify(key)}\n${vt.getViewport().join('\n')}`;
      expect(vt.getViewport(), shown).toEqual(text);
      expect(vt.getCursorPosition()?.x, shown).toBe(start + to);
      const y = vt.getCursorPosition()!.y;
      const look = (column: number): string => {
        const { bg, inverse } = vt.getCell(start + column, y);
        return `${String(bg)} ${String(inverse)}`;
      };
      const plain = look(cells.length + 1);
      const selected = cells.filter((column) => look(column) !== plain);
      expect(selected, shown).toEqual(cells.filter((column) => column >= Math.min(from, to) && column < Math.max(from, to)));
    }
    await send('\u001B[F');
    await send('X');
    expect(control.value).toBe('ab cd ef ghX');
    expect(done).not.toHaveBeenCalled();
  });

  it.each(FIELDS)('$field: Ctrl+C copies the selection and the panel stays, and one Esc closes it', async ({ ascii, ...field }) => {
    const { document, control, done, send } = await openField(field);
    await send(ascii, CJK, SELECT_ALL);
    await send(CTRL_C);
    expect(copies).toEqual([`${ascii}${CJK}`]);
    expect(document.activeElement).toBe(control);
    expect(done).not.toHaveBeenCalled();
    await send(ESC);
    expect(done).toHaveBeenCalledOnce();
  });

  it.each(FIELDS)('$field: a drag from the gap before the text selects from its first letter', async ({ ascii, ...field }) => {
    const { screen, send } = await openField(field);
    const start = screen.vt.getCursorPosition()!;
    await send(ascii);
    const row = String(start.y + 1);
    await send(`\u001B[<0;${String(start.x)};${row}M`);
    await send(`\u001B[<32;${String(start.x + ascii.length)};${row}M`);
    await send(`\u001B[<0;${String(start.x + ascii.length)};${row}m`);
    expect(copies).toEqual([ascii]);
  });

  it.each(MASKED_FIELDS)('$field: shows dots, and does not copy the text', async ({ ascii, ...field }) => {
    const { screen, done, send } = await openField(field);
    const start = screen.vt.getCursorPosition()!;
    await send(ascii);
    expect(screen.vt.getCursorPosition()).toEqual({ x: start.x + ascii.length, y: start.y });
    const shown = screen.vt.getViewport().join('\n');
    expect(shown).toContain(`> ${'•'.repeat(ascii.length)}`);
    expect(shown).not.toContain(ascii);
    for (let x = 0; x < screen.vt.columns; x++) {
      expect(screen.vt.getCell(x, start.y).inverse).toBe(false);
    }

    await send(SELECT_ALL);
    await send(CTRL_C);
    expect(copies).toEqual([]);
    expect(done).not.toHaveBeenCalled();
  });

  it.each([
    { panel: 'feedback', make: feedback, keys: ['ok', '\r', 'hi@example.com', '\r'] },
    { panel: 'registry', make: registry, keys: ['http://x/', '\r', 'tok-99', '\r'] },
    { panel: 'API key', make: apiKey, keys: ['sk-123', '\r'] },
  ])('$panel: takes no more text once it is sent', async ({ make, keys }) => {
    const { screen, document, done, send } = await openField({ make });
    for (const key of keys) await send(key);
    expect(done).toHaveBeenCalledOnce();
    const sent = screen.vt.getViewport();
    await send('z');
    expect(screen.vt.getViewport()).toEqual(sent);
    expect(document.activeElement).toBeNull();
  });

  it.each([
    { panel: 'feedback', make: feedback },
    { panel: 'goal', make: goalEdit },
    { panel: 'registry', make: registry },
    { panel: 'API key', make: apiKey },
  ])('$panel: takes no more text once Esc cancels it', async ({ make }) => {
    const { screen, document, done, send } = await openField({ make });
    await send('ab');
    const cancelled = screen.vt.getViewport();
    await send(ESC);
    expect(done).toHaveBeenCalledOnce();
    expect(document.activeElement).toBeNull();
    await send('z');
    expect(screen.vt.getViewport()).toEqual(cancelled);
  });

  describe.each(SMALL_SIZES)('in a terminal of $width x $height', (size) => {
    it.each([...FIELDS, ...MASKED_FIELDS])('$field: shows the text being typed, opened there or typed on after a resize to it', async (field) => {
      const shown = MASKED_FIELDS.includes(field) ? '••' : 'zz';
      const opened = await openField(field, undefined, size);
      await opened.send('zz');
      expect(rowAtCursor(opened.screen), opened.screen.vt.getViewport().join('\n')).toContain(shown);

      const resized = await openField(field);
      await resized.send('zz');
      resized.screen.vt.resize(size.width, size.height);
      await renderFrameNow(resized.screen);
      await resized.send('z');
      expect(rowAtCursor(resized.screen), resized.screen.vt.getViewport().join('\n')).toContain(shown);
      resized.screen.vt.resize(92, 32);
      await renderFrameNow(resized.screen);
      await resized.send('z');
      expect(rowAtCursor(resized.screen)).toContain(shown);
    });
  });

  describe.each([SMALL_SIZES[1]!, SMALL_SIZES[3]!])('scrolled by the wheel in a terminal of $width x $height', (size) => {
    it.each([...FIELDS, ...MASKED_FIELDS])('$field: the wheel reaches every word of the panel', async (field) => {
      const { screen, document, control, send } = await openField(field, undefined, size);
      let tall = await openField(field, undefined, { ...size, height: 60 });
      const gutter = tall.control.getBoundingClientRect().width - control.getBoundingClientRect().width;
      if (gutter > 0) {
        tall = await openField(field, undefined, { width: size.width - gutter, height: 60 });
      }
      const scrollViews: ScrollView[] = [];
      const collectScrollViews = (node: Element): void => {
        if (node instanceof ScrollView) scrollViews.push(node);
        for (const child of node.children) collectScrollViews(child);
      };
      collectScrollViews(document.root);
      const scrollKey = (): string => scrollViews.map((view) => String(view.scrollTop)).join(',');
      const seen = new Set(panelWords(screen));
      const at = `${String(size.width / 2)};${String((screen.vt.getCursorPosition()?.y ?? 0) + 1)}M`;
      for (const wheel of [`\u001B[<64;${at}`, `\u001B[<65;${at}`]) {
        let before: string;
        let beforeScroll: string;
        do {
          before = screen.vt.getViewport().join('\n');
          beforeScroll = scrollKey();
          await send(wheel);
          for (const word of panelWords(screen)) seen.add(word);
        } while (screen.vt.getViewport().join('\n') !== before || scrollKey() !== beforeScroll);
      }
      expect(panelWords(tall.screen).filter((word) => !seen.has(word))).toEqual([]);
    });
  });

  it.each(FIELDS.filter(({ field }) => field === 'feedback text' || field === 'goal'))(
    '$field: follows the cursor through several rows of text in a small terminal',
    async (field) => {
      const { screen, send } = await openField(field, undefined, { width: 40, height: 12 });
      for (const row of ['r1', 'r2', 'r3', 'r4', 'r5']) {
        await send(row);
        await send('\n');
      }
      await send('r6');
      expect(rowAtCursor(screen)).toContain('r6');

      for (let row = 0; row < 5; row++) await send('\u001B[A');
      expect(rowAtCursor(screen)).toContain('r1');
    },
  );
});
