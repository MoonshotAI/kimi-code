import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Input } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ApprovalPanelComponent,
  type ApprovalPanelResponse,
} from '#/tui/components/dialogs/approval-panel';
import { setLocale } from '#/tui/i18n';
import type { PendingApproval } from '#/tui/reverse-rpc/types';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { documentTheme } from '#/tui/theme/dom-color';

import {
  blurToEditor,
  click,
  copyRows,
  drag,
  dragRows,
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
const DOWN = '\u001B[B';
const ESC = '\u001B';
const SHIFT_UP = '\u001B[1;2A';
const SHIFT_DOWN = '\u001B[1;2B';
const CHOICES = ['1. Approve once', '2. Approve session', '3. Reject', '4. Reject with feedback'];
const EDIT: Pick<PendingApproval['data'], 'description' | 'display'> = {
  description: '',
  display: [{ type: 'diff', path: 'notes.txt', old_text: 'draft\nend', new_text: 'final\nend' }],
};
const COMMAND: Pick<PendingApproval['data'], 'description' | 'display'> = {
  description: '',
  display: [{ type: 'shell', language: 'bash', command: 'rm -rf ./dist' }],
};

let chalkLevel = chalk.level;
const activeScreens: Screen[] = [];

async function mountApproval(
  panel: ApprovalPanelComponent,
  size = { width: 92, height: 32 },
): Promise<Screen> {
  const screen = await showOnDomHost(panel, size);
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

async function openFeedbackPanel(size?: { width: number; height: number }) {
  const responses: ApprovalPanelResponse[] = [];
  const request: PendingApproval = {
    data: {
      id: 'app-fb',
      tool_call_id: 'tc-fb',
      tool_name: 'Bash',
      action: 'run',
      description: '',
      display: [{ type: 'shell', language: 'bash', command: 'rm -rf ./dist' }],
      choices: [
        { label: 'Approve once', response: 'approved', description: 'Run this command one time.' },
        {
          label: 'Approve session',
          response: 'approved_for_session',
          description: 'Allow matching commands in this session.',
        },
        {
          label: 'Reject with feedback',
          response: 'rejected',
          requires_feedback: true,
          description: 'Tell the agent what to do instead.',
        },
      ],
    },
  };
  const panel = new ApprovalPanelComponent(request, (res) => responses.push(res), undefined, undefined, {
    layout: { maxBodyRows: 8 },
  });
  const screen = await mountApproval(panel, size);
  pastClickGuard(screen);
  return { screen, document: (screen.state.ui as TuiDomScreen).document, panel, responses };
}

async function openCommand(
  data: Pick<PendingApproval['data'], 'description' | 'display'>,
  size: { width: number; height: number },
  onResponse: (response: ApprovalPanelResponse) => void = vi.fn(),
): Promise<Screen> {
  const request: PendingApproval = {
    data: {
      id: 'app-command',
      tool_call_id: 'tc-command',
      tool_name: 'Bash',
      action: 'run',
      choices: [
        { label: 'Approve once', response: 'approved' },
        { label: 'Approve session', response: 'approved_for_session' },
        { label: 'Reject', response: 'rejected' },
        { label: 'Reject with feedback', response: 'rejected', requires_feedback: true },
      ],
      ...data,
    },
  };
  return mountApproval(
    new ApprovalPanelComponent(request, onResponse, undefined, undefined, { layout: { maxBodyRows: 8 } }),
    size,
  );
}

function shownChoices({ vt }: Screen): string[] {
  const rows = vt.getViewport().map((row) => row.replace(/[▶┃│]/g, '').trim());
  return CHOICES.filter((choice) => rows.includes(choice));
}

describe('ApprovalPanelComponent on TuiDomScreen', () => {
  it('copies a file without its indentation, line numbers or the count of hidden lines', async () => {
    const fileRequest: PendingApproval = {
      data: {
        id: 'app-code',
        tool_call_id: 'tc-code',
        tool_name: 'Write',
        action: 'write',
        description: '',
        display: [
          {
            type: 'file_content',
            path: 'src/hello.ts',
            content: Array.from({ length: 14 }, (_, i) => `const v${String(i + 1)} = ${String(i + 1)};`).join('\n'),
          },
        ],
        choices: [{ label: 'Approve once', response: 'approved' }],
      },
    };
    const filePanel = new ApprovalPanelComponent(fileRequest, vi.fn(), undefined, undefined, {
      layout: { maxBodyRows: 16 },
    });
    expect(DOM_ELEMENT in filePanel).toBe(true);
    const fileScreen = await mountApproval(filePanel);
    const copiedCode = await copyRows(fileScreen, copies, 'const v1 = 1;', '4 more lines hidden');
    expect(copiedCode).toBe(
      Array.from({ length: 10 }, (_, i) => `const v${String(i + 1)} = ${String(i + 1)};`).join('\n'),
    );
  });

  it('copies a diff with its signs and without its line numbers', async () => {
    const diffRequest: PendingApproval = {
      data: {
        id: 'app-diff',
        tool_call_id: 'tc-diff',
        tool_name: 'Edit',
        action: 'edit',
        description: '',
        display: [
          {
            type: 'diff',
            path: 'src/math.ts',
            old_text: 'const a = 1;\nconst b = 2;',
            new_text: 'const a = 1;\nconst b = 20;',
          },
        ],
        choices: [{ label: 'Approve once', response: 'approved' }],
      },
    };
    const diffPanel = new ApprovalPanelComponent(diffRequest, vi.fn(), undefined, undefined, {
      layout: { maxBodyRows: 16 },
    });
    const diffScreen = await mountApproval(diffPanel);
    const diffRows = diffScreen.vt.getViewport();
    const diffTop = diffRows.findIndex((r) => r.includes('const a = 1;'));
    const diffBottom = diffRows.findIndex((r) => r.includes('+ const b = 20;'));
    diffScreen.vt.sendInput(`\u001B[<0;1;${String(diffTop + 1)}M`);
    diffScreen.vt.sendInput(`\u001B[<32;${String(diffScreen.vt.columns)};${String(diffBottom + 1)}M`);
    diffScreen.vt.sendInput(`\u001B[<0;${String(diffScreen.vt.columns)};${String(diffBottom + 1)}m`);
    await settle(diffScreen);
    expect(copies.at(-1)).toBe(['  const a = 1;', '- const b = 2;', '+ const b = 20;'].join('\n'));
  });

  it('copies the command, where it runs and what it does, without the choices, their numbers, the pointer or the keys', async () => {
    const screen = await openCommand(
      {
        description: '',
        display: [
          {
            type: 'shell',
            language: 'bash',
            command: 'rm -rf ./dist',
            cwd: '/srv/app',
            description: 'Clean the build output.',
          },
        ],
      },
      { width: 92, height: 32 },
    );
    expect(await dragRows(screen, copies, 'Run this command?', '↵ confirm')).toEqual({
      copied: ['Run this command?', '', 'cwd: /srv/app', 'rm -rf ./dist', 'Clean the build output.'].join('\n'),
      highlighted: ['Run this command?', 'cwd: /srv/app', 'rm -rf ./dist', 'Clean the build output.'],
    });
  });

  it.each(['▶ 1. Approve once', '1. Approve once', 'Approve once', 'Approve session', 'Reject with feedback', '↑/↓ select'])(
    'selects nothing from a drag that starts on %s',
    async (start) => {
      const screen = await openCommand(COMMAND, { width: 92, height: 32 });
      expect(await dragRows(screen, copies, start, '↵ confirm')).toEqual({ copied: undefined, highlighted: [] });
    },
  );

  it.each([
    {
      hint: 'the count of hidden lines of a file',
      locale: 'en' as const,
      start: '4 more lines hidden',
      display: [
        {
          type: 'file_content' as const,
          path: 'src/hello.ts',
          content: Array.from({ length: 14 }, (_, i) => `const v${String(i + 1)} = ${String(i + 1)};`).join('\n'),
        },
      ],
    },
    {
      hint: 'the count of hidden changes of a diff',
      locale: 'en' as const,
      start: 'more changes hidden',
      display: [
        {
          type: 'diff' as const,
          path: 'src/many.ts',
          old_text: Array.from({ length: 30 }, (_, i) => `old ${String(i)}`).join('\n'),
          new_text: Array.from({ length: 30 }, (_, i) => `new ${String(i)}`).join('\n'),
        },
      ],
    },
    {
      hint: 'the Chinese count of hidden changes of a diff',
      locale: 'zh' as const,
      start: '按 ctrl+e',
      display: [
        {
          type: 'diff' as const,
          path: 'src/many.ts',
          old_text: Array.from({ length: 30 }, (_, i) => `old ${String(i)}`).join('\n'),
          new_text: Array.from({ length: 30 }, (_, i) => `new ${String(i)}`).join('\n'),
        },
      ],
    },
  ])('selects nothing from a drag that starts on $hint and goes up into the preview', async ({ locale, start, display }) => {
    setLocale(locale);
    const request: PendingApproval = {
      data: {
        id: 'app-hidden',
        tool_call_id: 'tc-hidden',
        tool_name: 'Write',
        action: 'write',
        description: '',
        display,
        choices: [{ label: 'Approve once', response: 'approved' }],
      },
    };
    const panel = new ApprovalPanelComponent(request, vi.fn(), undefined, undefined, { layout: { maxBodyRows: 20 } });
    const screen = await mountApproval(panel, { width: 92, height: 40 });
    const rows = screen.vt.getViewport();
    const y = rows.findIndex((row) => row.includes(start));
    expect(await drag(screen, copies, { x: rows[y]!.indexOf(start), y }, { x: 0, y: y - 3 })).toEqual({
      copied: undefined,
      highlighted: [],
    });
  });

  it.each([
    [80, 'Audit files', undefined, '▶ Approve WriteFile?  sub agent · Audit files'],
    [80, 'Audit files', 'ssh:dev-box', '▶ Approve WriteFile?  ssh:dev-box  sub agent · Audit files'],
    [40, 'Audit every file under packages', undefined, '▶ Approve WriteFile?  sub agent · A…'],
  ])('names the sub agent that asks next to the title in %i columns', async (width, subagent, environment, title) => {
    const request: PendingApproval = {
      data: {
        id: 'app-sub',
        tool_call_id: 'tc-sub',
        tool_name: 'WriteFile',
        action: 'write',
        description: '',
        display: [{ type: 'brief', text: 'Write a file' }],
        choices: [{ label: 'Approve once', response: 'approved' }],
        subagent,
        environment,
      },
    };
    const panel = new ApprovalPanelComponent(request, vi.fn(), undefined, undefined, { layout: { maxBodyRows: 8 } });
    const { vt } = await mountApproval(panel, { width, height: 32 });

    expect(vt.getViewport().find((row) => row.includes('Approve WriteFile?'))?.trim()).toBe(title);
  });

  it('shows the description of the choice under the pointer without selecting it', async () => {
    const { screen } = await openFeedbackPanel();
    const row = screen.vt.getViewport().findIndex((r) => r.includes('2. Approve session'));
    const idleBg = screen.vt.getCell(10, row).bg;
    pointer(35, '2. Approve session')(screen);
    await settle(screen);
    expect(screen.vt.getCell(10, row).bg).not.toBe(idleBg);
    expect(screen.vt.getViewport().join('\n')).toContain('▶ 1. Approve once');
    expect(screen.vt.getViewport().join('\n')).toContain('Allow matching commands in this session.');
  });

  it('keeps the choices in place while the pointer is over any of them, however long its description', async () => {
    const labels = ['Rewrite the parser', 'Patch the parser', 'Reject'];
    const descriptions = ['One row.', 'A description that wraps. '.repeat(12).trim(), undefined];
    const request: PendingApproval = {
      data: {
        id: 'app-desc',
        tool_call_id: 'tc-desc',
        tool_name: 'ExitPlanMode',
        action: 'exit plan mode',
        description: '',
        display: [{ type: 'brief', text: 'The plan' }],
        choices: labels.map((label, index) => ({
          label,
          response: label === 'Reject' ? 'rejected' : 'approved',
          description: descriptions[index],
        })),
      },
    };
    const panel = new ApprovalPanelComponent(request, vi.fn(), undefined, undefined, { layout: { maxBodyRows: 8 } });
    const screen = await mountApproval(panel);
    const rowsOfChoices = () =>
      labels.map((label) => screen.vt.getViewport().findIndex((row) => row.includes(label)));
    const rows = rowsOfChoices();
    expect(rows).not.toContain(-1);

    for (const [index, label] of labels.entries()) {
      pointer(35, `${String(index + 1)}. ${label}`)(screen);
      await settle(screen);
      expect(rowsOfChoices()).toEqual(rows);
    }
    for (const key of [DOWN, DOWN, UP]) {
      screen.vt.sendInput(key);
      await settle(screen);
      expect(rowsOfChoices()).toEqual(rows);
    }
  });

  it.each([
    { width: 60, height: 12 },
    { width: 60, height: 9 },
    { width: 40, height: 8 },
  ])('shows the choice selected with the arrow keys in a terminal of $width x $height', async (size) => {
    const { screen } = await openFeedbackPanel(size);
    const selected = ['2. Approve session', '3. Reject with feedback', '1. Approve once', '3. Reject with feedback'];
    for (const [index, key] of [DOWN, DOWN, DOWN, UP].entries()) {
      screen.vt.sendInput(key);
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain(`▶ ${selected[index]!}`);
    }
  });

  it('keeps the feedback when ↑ leaves its field, and sends it with Enter', async () => {
    const { screen, document, responses } = await openFeedbackPanel();
    click('3. Reject with feedback')(screen);
    await settle(screen);
    const input = document.activeElement as Input;
    expect(input).toBeInstanceOf(Input);
    expect(screen.vt.getViewport().join('\n')).toContain('Type feedback · ↵ submit.');

    screen.vt.sendInput('no 你好');
    screen.vt.sendInput(UP);
    await settle(screen);
    expect(document.activeElement).toBeNull();
    expect(screen.vt.getViewport().join('\n')).toContain('▶ 2. Approve session');

    screen.vt.sendInput(DOWN);
    screen.vt.sendInput('\r');
    await settle(screen);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('no 你好');
    expect(responses).toEqual([]);

    screen.vt.sendInput('\r');
    await settle(screen);
    expect(responses).toEqual([
      { response: 'rejected', feedback: 'no 你好', selected_label: undefined },
    ]);
  });

  it('fades without the focus, and the feedback field has the keys again with it', async () => {
    const { screen, document, panel } = await openFeedbackPanel();
    screen.vt.sendInput('3');
    await settle(screen);
    const input = document.activeElement;
    const titleY = screen.vt.getViewport().findIndex((r) => r.includes('Run this command?'));
    const focusedCell = screen.vt.getCell(6, titleY);
    blurToEditor(screen);
    await settle(screen);
    expect(screen.vt.getViewport().join('\n')).toContain('esc back to approval');
    const fadedCell = screen.vt.getCell(6, titleY);
    expect(fadedCell.dim || fadedCell.fg !== focusedCell.fg).toBe(true);

    screen.state.ui.setFocus(panel);
    await settle(screen);
    expect(document.activeElement).toBe(input);
  });

  it.each([
    { selected: 'the command', text: 'rm -rf' },
    { selected: 'the title', text: 'Run this' },
    { selected: 'the feedback', text: 'keep it' },
  ])('rejects with the first Esc while text of $selected is selected', async ({ text }) => {
    const { screen, responses } = await openFeedbackPanel();
    for (const data of ['3', 'keep it']) screen.vt.sendInput(data);
    await settle(screen);
    pointer(0, text)(screen);
    pointer(32, text, 'M', text.length - 1)(screen);
    pointer(0, text, 'm', text.length - 1)(screen);
    await settle(screen);
    expect(copies).toEqual([text]);

    screen.vt.sendInput(ESC);
    await settle(screen);
    expect(responses).toEqual([{ response: 'rejected' }]);
  });

  describe.each([
    { kind: 'a command', data: COMMAND },
    { kind: 'an edit', data: EDIT },
  ])('for $kind in a short terminal', ({ data }) => {
    it.each([60, 100])('opens with every choice on the screen in %i columns', async (width) => {
      for (let height = 14; height >= 6; height--) {
        const screen = await openCommand(data, { width, height });
        expect(shownChoices(screen), `${String(height)} rows`).toEqual(CHOICES);
        expect(screen.vt.getViewport().join('\n')).toContain('▶ 1. Approve once');
      }
    });

    it('shows every choice again when the terminal gets shorter', async () => {
      const screen = await openCommand(data, { width: 100, height: 30 });
      for (const height of [10, 7, 12, 6]) {
        screen.vt.resize(100, height);
        await settle(screen);
        expect(shownChoices(screen), `${String(height)} rows`).toEqual(CHOICES);
      }
    });

    it('shows the title with Shift+↑ or the wheel, and stays there until the choice moves', async () => {
      for (const scrollUp of [(screen: Screen) => screen.vt.sendInput(SHIFT_UP), wheel('Approve once', false)]) {
        const screen = await openCommand(data, { width: 60, height: 8 });
        const shown = (): string => screen.vt.getViewport().join('\n');
        const title = 'Run this command?';
        expect(shown()).not.toContain(title);
        for (let row = 0; row < 12 && !shown().includes(title); row++) {
          scrollUp(screen);
          await settle(screen);
        }
        expect(shown()).toContain(title);
        screen.state.ui.requestRender(true);
        await settle(screen);
        expect(shown()).toContain(title);

        screen.vt.sendInput(DOWN);
        await settle(screen);
        expect(shownChoices(screen)).toEqual(CHOICES);
        expect(shown()).toContain('▶ 2. Approve session');
      }
    });
  });

  it('keeps the feedback being typed on the screen while the terminal gets shorter', async () => {
    const screen = await openCommand(COMMAND, { width: 60, height: 30 });
    for (const data of ['4', 'keep it']) screen.vt.sendInput(data);
    for (const height of [12, 9, 6]) {
      screen.vt.resize(60, height);
      await settle(screen);
      expect(screen.vt.getViewport().join('\n'), `${String(height)} rows`).toMatch(/▶ 4\. Reject with feedback +keep it/);
    }
  });

  it('rejects with Esc in the feedback field', async () => {
    const { screen, responses } = await openFeedbackPanel();
    screen.vt.sendInput('3');
    await settle(screen);
    screen.vt.sendInput(ESC);
    await settle(screen);
    expect(responses).toEqual([{ response: 'rejected' }]);
  });

  describe('a command that needs more rows than the short window leaves it', () => {
    const lines = Array.from({ length: 12 }, (_, index) => `echo step ${String(index + 1)}`);
    const openLongCommand = (size: { width: number; height: number }): Promise<Screen> =>
      openCommand(
        { description: '', display: [{ type: 'shell', language: 'bash', command: lines.join('\n') }] },
        size,
      );
    const barsBeside = ({ vt }: Screen, text: string): string =>
      vt.getViewport().find((row) => row.includes(text))!.slice(vt.columns - 2);

    it('has its own scroll bar beside the one of the panel, and is scrolled to its last row', async () => {
      const screen = await openLongCommand({ width: 60, height: 12 });
      expect(screen.vt.getViewport().join('\n')).not.toContain('echo step 4');
      expect(barsBeside(screen, 'echo step 1')).toBe('┃┃');
      expect(barsBeside(screen, 'echo step 3')).toBe('│┃');

      for (const _ of lines) wheel('echo step', true)(screen);
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('echo step 12');
      for (const _ of lines) screen.vt.sendInput(SHIFT_UP);
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('$ echo step 1');
    });

    it('comes back row by row with Shift+↑ after it has scrolled out of the window', async () => {
      const screen = await openLongCommand({ width: 70, height: 6 });
      const press = async (key: string, times = 1): Promise<string> => {
        for (let time = 0; time < times; time++) screen.vt.sendInput(key);
        await settle(screen);
        return screen.vt.getViewport().join('\n');
      };
      expect(await press(SHIFT_UP, 20)).toContain('$ echo step 1');
      for (const _ of lines) await press(SHIFT_DOWN);
      const seen = [await press(DOWN)];
      expect(seen[0]).not.toContain('echo step');

      while (!seen.at(-1)!.includes('Run this command?') && seen.length < 40) seen.push(await press(SHIFT_UP));
      expect(seen.at(-1)).toContain('Run this command?');
      expect(new Set(seen).size).toBe(seen.length);
    });

    it('has its scroll bar at the edge while the panel itself fits', async () => {
      const screen = await openLongCommand({ width: 60, height: 12 });
      screen.vt.resize(60, 30);
      await settle(screen);
      expect(barsBeside(screen, 'echo step 1')).toBe(' ┃');
      expect(barsBeside(screen, 'echo step 8')).toBe(' │');
      screen.vt.resize(40, 12);
      await settle(screen);
      expect(barsBeside(screen, 'echo step 1')).toBe('┃┃');
    });
  });

  it('keeps the blank line between two paragraphs of the description', async () => {
    const screen = await openCommand(
      { description: 'First paragraph\n\nSecond paragraph', display: [] },
      { width: 60, height: 30 },
    );
    const rows = screen.vt.getViewport();
    const first = rows.findIndex((row) => row.includes('First paragraph'));
    expect(rows[first + 1]!.trim()).toBe('');
    expect(rows[first + 2]).toContain('Second paragraph');
  });

  it('refreshes diff and file_content syntax colors when the active theme changes while open', async () => {
    const diffRequest: PendingApproval = {
      data: {
        id: 'app-theme-diff',
        tool_call_id: 'tc-theme-diff',
        tool_name: 'Edit',
        action: 'edit',
        description: '',
        display: [
          {
            type: 'diff',
            path: 'src/theme-check.ts',
            old_text: 'const mode = "dark";',
            new_text: 'const mode = "light";',
          },
        ],
        choices: [{ label: 'Approve once', response: 'approved' }],
      },
    };
    const panel = new ApprovalPanelComponent(diffRequest, vi.fn(), undefined, undefined, {
      layout: { maxBodyRows: 16 },
    });
    const screen = await mountApproval(panel);
    const domHost = screen.state.ui as TuiDomScreen;

    const findAddedCell = () => {
      const viewport = screen.vt.getViewport();
      const rowIdx = viewport.findIndex((r) => r.includes('+ const mode'));
      const colIdx = viewport[rowIdx]!.indexOf('+');
      return screen.vt.getCell(colIdx, rowIdx);
    };

    const darkCell = findAddedCell();

    currentTheme.setPalette(lightColors);
    currentTheme.setTerminalBackground('#FFFFFF');
    domHost.document.theme = documentTheme(lightColors);
    panel.invalidate();
    domHost.requestRender();
    await settle(screen);

    const lightCell = findAddedCell();
    expect(lightCell.fg !== darkCell.fg || lightCell.bg !== darkCell.bg).toBe(true);
  });
});
