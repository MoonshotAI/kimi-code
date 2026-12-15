import { Spacer, Text, TuiAltScreen, TuiDomScreen, type Terminal } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it, vi } from 'vitest';

import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { BtwPanelComponent } from '#/tui/components/panes/btw-panel';
import { DOCK_APPROVAL_ROWS } from '#/tui/constant/rendering';
import { createTUIState } from '#/tui/kimi-tui';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { mountFooter, setEditorSlot } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'native'),
}));

const WIDTH = 80;
const HEIGHT = 16;

type State = ReturnType<typeof createTUIState>;
type Cell = readonly [x: number, y: number];

function appState(): AppState {
  return {
    model: 'test-model',
    workDir: '/tmp/kimi-test',
    additionalDirs: [],
    sessionId: 'sess-1',
    permissionMode: 'manual',
    planMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    isCompacting: false,
    isReplaying: false,
    streamingPhase: 'idle',
    streamingStartTime: 0,
    stepRetry: null,
    theme: 'dark',
    version: '0.0.0-test',
    editorCommand: null,
    notifications: { enabled: true, condition: 'unfocused' },
    upgrade: { autoInstall: true },
    transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
    availableModels: {},
    availableProviders: {},
    sessionTitle: null,
    mcpServersSummary: null,
    tuiMode: 'fullscreen',
  };
}

function addUser(state: State, id: string, text: string): void {
  const message = new UserMessageComponent(text);
  markTranscriptComponent(message, { id, kind: 'user', content: text, renderMode: 'plain' });
  state.transcriptContainer.addChild(message);
}

function addAssistant(state: State, text: string): void {
  const message = new AssistantMessageComponent();
  message.updateContent(text);
  state.transcriptContainer.addChild(message);
}

async function start(tuiDom: boolean): Promise<{ state: State; vt: VirtualTerminal }> {
  const state = createTUIState({
    initialAppState: appState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom,
  });
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

async function mount(tuiDom: boolean): Promise<{ state: State; vt: VirtualTerminal }> {
  const { state, vt } = await start(tuiDom);
  addUser(state, 'u1', 'earlier question 1');
  addAssistant(state, 'earlier answer 1');
  addUser(state, 'u2', 'earlier question 2');
  addAssistant(state, 'earlier answer 2');
  addUser(state, 'u3', 'the question');
  const answer = Array.from({ length: 40 }, (_, i) => `answer line ${String(i)}`);
  addAssistant(state, answer.join('\n\n'));
  const host = state.ui as TuiAltScreen;
  host.renderNow();
  await vt.flush();
  host.scrollToTop();
  host.scrollBy(36);
  host.renderNow();
  await vt.flush();
  host.renderNow();
  await vt.flush();
  return { state, vt };
}

async function mountDom(): Promise<{ state: State; vt: VirtualTerminal; host: TuiDomScreen }> {
  const { state, vt } = await mount(true);
  if (!(state.ui instanceof TuiDomScreen)) throw new Error('expected the DOM host');
  return { state, vt, host: state.ui };
}

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

function screenRows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row).trimEnd());
}

function rowOf(vt: VirtualTerminal, text: string): number {
  const row = screenRows(vt).findIndex((line) => line.includes(text));
  if (row < 0) throw new Error(`expected row containing ${JSON.stringify(text)}`);
  return row;
}

function highlighted(vt: VirtualTerminal, row: number): string {
  let text = '';
  for (let x = 0; x < WIDTH; x++) {
    const cell = vt.getCell(x, row);
    if (cell.inverse) text += cell.chars;
  }
  return text.replace(/ Copied! $/, '').trimEnd();
}

function highlightedRows(vt: VirtualTerminal): string[] {
  const rows = Array.from({ length: HEIGHT }, (_, row) => highlighted(vt, row));
  const first = rows.findIndex((row) => row !== '');
  const last = rows.findLastIndex((row) => row !== '');
  return first < 0 ? [] : rows.slice(first, last + 1);
}

function mouse(button: number, [x, y]: Cell, end = 'M'): string {
  return `\u001B[<${String(button)};${String(x + 1)};${String(y + 1)}${end}`;
}

async function select(vt: VirtualTerminal, from: Cell, to: Cell): Promise<string | undefined> {
  vi.mocked(copyTextToClipboard).mockClear();
  vt.sendInput(mouse(0, from));
  vt.sendInput(mouse(32, to));
  vt.sendInput(mouse(0, to, 'm'));
  await vt.waitForRender();
  return vi.mocked(copyTextToClipboard).mock.calls.at(-1)?.[0];
}

async function selectNow(host: TuiDomScreen, vt: VirtualTerminal, from: Cell, to: Cell): Promise<string | undefined> {
  vi.mocked(copyTextToClipboard).mockClear();
  vt.sendInput(mouse(0, from));
  vt.sendInput(mouse(32, to));
  vt.sendInput(mouse(0, to, 'm'));
  host.renderNow();
  await vt.flush();
  return vi.mocked(copyTextToClipboard).mock.calls.at(-1)?.[0];
}

describe('selection boundaries on the DOM host', () => {
  it('copies a drag that stays in the transcript as the rows show it', async () => {
    const { state, vt } = await mountDom();
    try {
      const top = rowOf(vt, 'answer line 13');
      expect(screenRows(vt)[0]).toContain('❯ the question');
      const expected = 'answer line 13\n\nanswer line 14\n\nanswer';
      expect(await select(vt, [3, top], [8, top + 4])).toBe(expected);
      expect(highlightedRows(vt)).toEqual(expected.split('\n'));
    } finally {
      state.ui.stop();
    }
  });

  it('keeps a drag from the pinned question in the question', async () => {
    const { state, vt } = await mountDom();
    try {
      expect(await select(vt, [5, 0], [9, 2])).toBe('e que');
      expect(highlightedRows(vt)).toEqual(['e que']);
    } finally {
      state.ui.stop();
    }
  });

  it('stops a drag that leaves the transcript at its top row, then scrolls to take more rows', async () => {
    const { state, vt, host } = await mountDom();
    try {
      const anchor = rowOf(vt, 'answer line 14');
      expect(await select(vt, [5, anchor], [5, 0])).toBe('answer line 13\n\nans');
      expect(highlightedRows(vt)).toEqual(['answer line 13', '', 'ans']);

      const top = host.viewportTop;
      vt.sendInput(mouse(0, [5, anchor]));
      vt.sendInput(mouse(32, [5, 0]));
      for (let frame = 0; frame < 50 && host.viewportTop > top - 2; frame++) {
        await vt.waitForRender();
      }
      vi.mocked(copyTextToClipboard).mockClear();
      vt.sendInput(mouse(0, [5, 0], 'm'));
      await vt.waitForRender();
      const copied = vi.mocked(copyTextToClipboard).mock.calls.at(-1)?.[0];
      expect(host.viewportTop).toBeLessThanOrEqual(top - 2);
      expect(copied).toMatch(/^answer line 1[0-2]\n/);
      expect(copied).not.toContain('question');
      expect(highlightedRows(vt).join('\n')).toBe(copied);
    } finally {
      state.ui.stop();
    }
  });

  it('stops a drag that leaves the transcript at its bottom row, over the editor or the footer', async () => {
    const { state, vt, host } = await mountDom();
    try {
      const anchor = rowOf(vt, 'answer line 14');
      const editor = rowOf(vt, '│ >');
      const expected = 'swer line 14\n\nanswer line 15\n\nanswer line 16\n\nans';
      expect(await select(vt, [5, anchor], [5, editor])).toBe(expected);
      expect(highlightedRows(vt)).toEqual(expected.split('\n'));
      expect(await select(vt, [5, anchor], [5, HEIGHT - 1])).toBe(expected);

      const top = host.viewportTop;
      vt.sendInput(mouse(0, [5, anchor]));
      vt.sendInput(mouse(32, [5, editor]));
      for (let frame = 0; frame < 50 && host.viewportTop < top + 2; frame++) {
        await vt.waitForRender();
      }
      vi.mocked(copyTextToClipboard).mockClear();
      vt.sendInput(mouse(0, [5, editor], 'm'));
      await vt.waitForRender();
      const copied = vi.mocked(copyTextToClipboard).mock.calls.at(-1)?.[0];
      expect(host.viewportTop).toBeGreaterThanOrEqual(top + 2);
      expect(copied).toMatch(/^swer line 14\n/);
      expect(highlightedRows(vt).join('\n')).toBe(copied);
    } finally {
      state.ui.stop();
    }
  });

  it('keeps a drag from the editor in the editor', async () => {
    const { state, vt } = await mountDom();
    try {
      state.editor.setText('first draft line');
      state.ui.requestRender();
      await vt.waitForRender();
      const row = rowOf(vt, 'first draft line');
      const column = screenRows(vt)[row]!.indexOf('draft');
      const copied = await select(vt, [column + 2, row], [5, 2]);
      expect(copied).toMatch(/^─+╮\n│ > first dra$/);
      expect(copied).not.toContain('answer');
      expect(highlightedRows(vt).join('\n')).toBe(copied);
    } finally {
      state.ui.stop();
    }
  });

  it('keeps a drag from the queue or notify slot inside that slot, never taking the transcript', async () => {
    const { state, vt } = await mountDom();
    try {
      state.queueContainer.addChild(new Text('queued note text', 0, 0));
      state.notifyPanelContainer.addChild(new Text('update available', 0, 0));
      state.ui.requestRender();
      await vt.waitForRender();
      expect(screenRows(vt)[0]).toContain('❯ the question');

      const note = rowOf(vt, 'queued note text');
      const column = screenRows(vt)[note]!.indexOf('queued');
      expect(await select(vt, [column + 3, note], [0, 0])).toBe('queu');
      expect(highlightedRows(vt)).toEqual(['queu']);
      expect(await select(vt, [column + 3, note], [79, rowOf(vt, '│ >')])).toBe('ued note text');
      expect(highlightedRows(vt)).toEqual(['ued note text']);

      const notify = rowOf(vt, 'update available');
      const notifyCol = screenRows(vt)[notify]!.indexOf('update');
      expect(await select(vt, [notifyCol + 6, notify], [0, 0])).toBe('update');
      expect(highlightedRows(vt)).toEqual(['update']);

      state.btwPanelContainer.addChild(new Spacer(1));
      state.btwPanelContainer.addChild(new Text('side note', 0, 0));
      state.ui.requestRender();
      await vt.waitForRender();
      const side = rowOf(vt, 'side note');
      expect(await select(vt, [4, side - 1], [0, 0])).toBeUndefined();
      expect(highlightedRows(vt)).toEqual([]);
      expect(await select(vt, [4, side - 1], [4, side])).toBe('side');
      expect(highlightedRows(vt)).toEqual(['side']);
    } finally {
      state.ui.stop();
    }
  });

  it('starts a drag beside the /btw panel at its nearest text, and keeps a sweep across one row on that row', async () => {
    const { state, vt, host } = await mountDom();
    try {
      const panel = new BtwPanelComponent({
        fullscreen: true,
        terminalRows: () => HEIGHT,
        markdownTheme: createMarkdownTheme(),
        canUseScrollKeys: () => true,
        onPrompt: () => {},
      });
      panel.submit('side question');
      panel.appendAnswer(Array.from({ length: 20 }, (_, i) => `side answer ${String(i + 1)}`).join('\n'));
      panel.markDone();
      state.btwPanelContainer.addChild(new Spacer(1));
      state.btwPanelContainer.addChild(panel);
      host.renderNow();
      await vt.flush();

      const row = screenRows(vt).findLastIndex((line) => line.includes('side answer'));
      const text = screenRows(vt)[row]!.match(/side answer \d+/)![0];
      const column = screenRows(vt)[row]!.indexOf(text);
      expect(await selectNow(host, vt, [0, row], [column + 3, row])).toBe('side');
      expect(highlightedRows(vt)).toEqual(['side']);
      expect(await selectNow(host, vt, [0, row], [WIDTH - 1, row])).toBe(text);
      expect(highlightedRows(vt)).toEqual([text]);
    } finally {
      state.ui.stop();
    }
  });

  it('starts nothing from a press on the activity line and keeps the selection there is', async () => {
    const { state, vt } = await mountDom();
    try {
      const top = rowOf(vt, 'answer line 13');
      expect(await select(vt, [3, top], [8, top])).toBe('answer');
      state.activityContainer.addChild(new Text('Worked for 1s · done', 1, 0));
      state.ui.requestRender();
      await vt.waitForRender();
      const activity = rowOf(vt, 'Worked for 1s');
      expect(activity).toBeGreaterThan(0);
      expect(screenRows(vt)[0]).toContain('❯ the question');
      expect(await select(vt, [5, activity], [5, 0])).toBeUndefined();
      expect(highlightedRows(vt)).toEqual(['answer']);
    } finally {
      state.ui.stop();
    }
  });

  it('selects by dragging in a panel or a confirm box that takes the place of the editor, without taking the transcript', async () => {
    const { state, vt } = await mountDom();
    try {
      const approval = new ApprovalPanelComponent(
        {
          data: {
            id: 'approval_1',
            tool_call_id: 'tool_1',
            tool_name: 'WriteFile',
            action: 'write a file',
            description: 'Update README.md',
            display: [],
            choices: [
              { label: 'Approve once', response: 'approved' },
              { label: 'Reject', response: 'rejected' },
            ],
          },
        },
        () => {},
        () => {},
        () => {},
        { layout: { maxBodyRows: DOCK_APPROVAL_ROWS } },
      );
      setEditorSlot(state, approval);
      state.ui.setFocus(approval);
      state.ui.requestRender();
      await vt.waitForRender();
      expect(screenRows(vt)[0]).toContain('❯ the question');
      const description = rowOf(vt, 'Update README.md');
      const column = screenRows(vt)[description]!.indexOf('Update');
      expect(await select(vt, [column, description], [column + 5, description])).toBe('Update');
      expect(highlightedRows(vt)).toEqual(['Update']);

      const head = rowOf(vt, 'WriteFile');
      const headCol = screenRows(vt)[head]!.indexOf('WriteFile');
      const fromHead = await select(vt, [headCol + 5, head], [0, 0]);
      expect(fromHead).toBeDefined();
      expect(fromHead).not.toContain('answer line');
      expect(fromHead).not.toContain('earlier');
      expect(highlightedRows(vt).join('\n')).toBe(fromHead);

      const picker = new ChoicePickerComponent({
        title: 'Switch the model?',
        options: [
          { value: 'yes', label: 'Yes, switch' },
          { value: 'no', label: 'No' },
        ],
        onSelect: () => {},
        onCancel: () => {},
      });
      setEditorSlot(state, picker);
      state.ui.setFocus(picker);
      state.ui.requestRender();
      await vt.waitForRender();
      const title = rowOf(vt, 'Switch the model?');
      const left = screenRows(vt)[title]!.indexOf('Switch');
      expect(await select(vt, [left + 7, title], [left + 15, title])).toBe('the model');
      expect(highlightedRows(vt)).toEqual(['the model']);
    } finally {
      state.ui.stop();
    }
  });

  it('starts a drag on a message marker, a code fence or a table border from the nearest text', async () => {
    const { state, vt } = await start(true);
    try {
      addAssistant(state, 'Some text here.\n\n```ts\nconst x = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |');
      state.ui.requestRender();
      await vt.waitForRender();
      const rows = screenRows(vt);
      const at = (text: string, offset = 0): Cell => {
        const row = rowOf(vt, text);
        return [rows[row]!.indexOf(text) + offset, row];
      };
      expect(await select(vt, at('●'), at('const x', 6))).toBe('Some text here.\n\nconst x');
      expect(highlightedRows(vt)).toEqual(['Some text here.', '', '', 'const x']);
      expect(await select(vt, at('```ts', 2), at('│ 1 │ 2', 6))).toBe('const x = 1;\n\na\tb\n1\t2');
      expect(await select(vt, at('┌'), at('│ a │ b', 6))).toBe('a\tb');
    } finally {
      state.ui.stop();
    }
  });

  it('starts nothing from a press on the footer and keeps the selection', async () => {
    const { state, vt } = await mountDom();
    try {
      const top = rowOf(vt, 'answer line 13');
      expect(await select(vt, [3, top], [8, top])).toBe('answer');
      const footer = rowOf(vt, '/tmp/kimi-test');
      expect(await select(vt, [3, footer], [8, top])).toBeUndefined();
      expect(highlightedRows(vt)).toEqual(['answer']);
    } finally {
      state.ui.stop();
    }
  });

  it('takes no transcript text into a drag that starts anywhere below the transcript', async () => {
    const { state, vt, host } = await mountDom();
    try {
      state.activityContainer.addChild(new Text('Worked for 1s · done', 1, 0));
      state.notifyPanelContainer.addChild(new Text('update available', 0, 0));
      state.queueContainer.addChild(new Text('queued note text', 0, 0));
      state.btwPanelContainer.addChild(new Text('side note', 0, 0));
      state.surveyContainer.addChild(new Text('survey choice', 0, 0));
      state.ui.requestRender();
      await vt.waitForRender();
      expect(screenRows(vt)[0]).toContain('❯ the question');
      const dockTop = rowOf(vt, 'Worked for 1s');
      const middle = rowOf(vt, 'answer line 13');
      expect(middle).toBeLessThan(dockTop);

      const pinnedQuestion = 0;
      const leaks: string[] = [];
      for (let y = dockTop; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
          for (const end of [[x, middle], [x, pinnedQuestion]] as const) {
            const copied = await selectNow(host, vt, [x, y], end);
            if (copied !== undefined && /answer|earlier|the question/.test(copied)) {
              leaks.push(`${String(x)},${String(y)} to ${end.join(',')}: ${JSON.stringify(copied)}`);
            }
          }
        }
      }
      expect(leaks).toEqual([]);
    } finally {
      state.ui.stop();
    }
  }, 30_000);
});

describe('selection on the legacy host', () => {
  it.skipIf(TuiAltScreen.prototype instanceof TuiDomScreen)(
    'still copies the screen rows a drag from the pinned question covers',
    async () => {
      const { state, vt } = await mount(false);
      try {
        const rows = screenRows(vt);
        expect(rows[0]).toContain('❯ the question');
        expect(await select(vt, [5, 0], [9, 2])).toBe(
          [rows[0]!.slice(5), rows[1]!, rows[2]!.slice(0, 10).trimEnd()].join('\n'),
        );
      } finally {
        state.ui.stop();
      }
    },
  );
});
