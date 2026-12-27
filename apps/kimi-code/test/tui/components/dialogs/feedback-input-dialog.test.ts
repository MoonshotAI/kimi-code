import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import {
  TuiAltScreen,
  TuiDomScreen,
  visibleWidth,
  type Component,
  type Focusable,
  type TUI,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { VirtualTerminal } from '../../../../../../packages/pi-tui/test/virtual-terminal';

import { promptFeedbackAttachment } from '#/tui/commands/prompts';
import {
  FeedbackInputDialogComponent,
  type FeedbackInputDialogResult,
} from '#/tui/components/dialogs/feedback-input-dialog';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';
import { documentTheme } from '#/tui/theme/dom-color';

const ESC = String.fromCodePoint(27);
const CTRL_C = String.fromCodePoint(3);
const ANSI_RE = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
const APC_RE = new RegExp(`${ESC}_[^\\u0007]*\\u0007`, 'g');

function strip(text: string): string {
  return stripVTControlCharacters(text.replaceAll(APC_RE, '')).replaceAll(ANSI_RE, '');
}

function mouse(
  overrides: Partial<TuiMouseEvent> & Pick<TuiMouseEvent, 'type' | 'x' | 'y'>,
): TuiMouseEvent {
  return {
    button: 'left',
    shift: false,
    alt: false,
    ctrl: false,
    screenX: overrides.x,
    screenY: overrides.y,
    width: 60,
    height: 15,
    ...overrides,
  };
}

function sendSgrClick(vt: VirtualTerminal, col: number, row: number): void {
  vt.sendInput(`${ESC}[<0;${String(col + 1)};${String(row + 1)}M`);
  vt.sendInput(`${ESC}[<0;${String(col + 1)};${String(row + 1)}m`);
}

beforeAll(() => {
  chalk.level = 3;
});

afterEach(() => {
  vi.useRealTimers();
});

function submit(dialog: FeedbackInputDialogComponent): void {
  vi.useFakeTimers();
  vi.advanceTimersByTime(150);
  dialog.handleInput('\r');
  vi.useRealTimers();
}

function makeDialog(): {
  dialog: FeedbackInputDialogComponent;
  collected: FeedbackInputDialogResult[];
} {
  const collected: FeedbackInputDialogResult[] = [];
  const tui = {
    requestRender: vi.fn(),
    render: vi.fn(() => []),
    terminal: { rows: 40, cols: 120 },
  } as unknown as TUI;
  const dialog = new FeedbackInputDialogComponent(tui, (result) => {
    collected.push(result);
  });
  dialog.focused = true;
  return { dialog, collected };
}

describe('FeedbackInputDialogComponent', () => {
  it('renders the settings frame with a rounded input box', () => {
    const { dialog } = makeDialog();
    const rendered = dialog.render(60);
    const plain = rendered.map((line) => strip(line));

    expect(plain[0]).toBe('─'.repeat(60));
    expect(plain.at(-1)).toBe('─'.repeat(60));
    expect(plain.some((line) => line.startsWith('╭'))).toBe(false);
    expect(plain.join('\n')).toContain('Send feedback to Kimi Code');
    expect(plain.join('\n')).toContain("Tell us what's working or what's not.");
    expect(plain.join('\n')).toContain('Enter next');
    expect(plain.join('\n')).toContain('Shift-Enter/Ctrl-J newline');
    expect(plain.join('\n')).toContain('Esc cancel');
  });

  it('uses the primary color for the rules and the input box', () => {
    const { dialog } = makeDialog();
    const rendered = dialog.render(60);
    const sample = chalk.hex(darkColors.primary)('x');
    const ansiOpen = sample.split('x')[0]!;
    expect(rendered[0]).toContain(`${ansiOpen}─`);
    expect(rendered.find((line) => strip(line).includes('╭'))).toContain(`${ansiOpen}╭`);
    expect(rendered.find((line) => strip(line).includes('╰'))).toContain(`${ansiOpen}╰`);
  });

  it('keeps every line within narrow widths', () => {
    const { dialog } = makeDialog();

    for (const width of [39, 20, 10, 4]) {
      for (const line of dialog.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it('advances from feedback to contact on Enter and submits from contact', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'hello world ') {
      dialog.handleInput(ch);
    }
    submit(dialog);
    expect(collected).toEqual([]);
    const contactRender = strip(dialog.render(80).join('\n'));
    expect(contactRender).toContain('hello world');
    expect(contactRender).toContain('Enter submit');
    expect(contactRender).not.toContain('Enter next');

    submit(dialog);
    expect(collected).toEqual([{ kind: 'ok', value: 'hello world' }]);
  });

  it('insets a three-line input box under the subtitle', () => {
    const { dialog } = makeDialog();
    const plain = dialog.render(60).map((line) => strip(line));
    const top = plain.findIndex((line) => line.includes('╭'));
    const bottom = plain.findIndex((line) => line.includes('╰'));

    expect(plain[top]).toBe(` ╭${'─'.repeat(56)}╮`);
    expect(bottom - top).toBe(4);
    expect(plain[top - 1]).toContain("Tell us what's working or what's not.");
    expect(plain.slice(top + 1, bottom).some((line) => line.includes('>'))).toBe(false);
  });

  it('renders and submits multiple lines', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'First line') dialog.handleInput(ch);
    dialog.handleInput('\n');
    for (const ch of 'Second line') dialog.handleInput(ch);

    const text = strip(dialog.render(60).join('\n'));
    expect(text).toContain('First line');
    expect(text).toContain('Second line');
    expect(text).not.toContain('> First line');

    submit(dialog);
    submit(dialog);
    expect(collected).toEqual([{ kind: 'ok', value: 'First line\nSecond line' }]);
  });

  it('inserts a newline for Caps Lock Ctrl-J and ignores its release', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'first') dialog.handleInput(ch);
    dialog.handleInput(`${ESC}[74;69u`);
    dialog.handleInput(`${ESC}[74;69:3u`);
    for (const ch of 'second') dialog.handleInput(ch);
    submit(dialog);
    submit(dialog);
    expect(collected).toEqual([{ kind: 'ok', value: 'first\nsecond' }]);
  });

  it('cancels on Caps Lock Ctrl-C', () => {
    const { dialog, collected } = makeDialog();
    dialog.handleInput(`${ESC}[67;69u`);
    expect(collected).toEqual([{ kind: 'cancel' }]);
  });

  it('supports Shift-Enter and editing an earlier line', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'first') dialog.handleInput(ch);
    dialog.handleInput(`${ESC}[13;2~`);
    for (const ch of 'second') dialog.handleInput(ch);
    dialog.handleInput(`${ESC}[A`);
    dialog.handleInput(`${ESC}[F`);
    dialog.handleInput('!');

    submit(dialog);
    submit(dialog);
    expect(collected).toEqual([{ kind: 'ok', value: 'first!\nsecond' }]);
  });

  it('preserves newlines in bracketed paste', () => {
    const { dialog, collected } = makeDialog();
    dialog.handleInput(`${ESC}[200~First\r\nSecond\nThird${ESC}[201~`);
    submit(dialog);
    submit(dialog);

    expect(collected).toEqual([{ kind: 'ok', value: 'First\nSecond\nThird' }]);
  });

  it('keeps undo and word deletion shortcuts', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'hello world') dialog.handleInput(ch);
    dialog.handleInput(String.fromCodePoint(23));
    dialog.handleInput('there');
    dialog.handleInput(String.fromCodePoint(31));
    submit(dialog);
    submit(dialog);

    expect(collected).toEqual([{ kind: 'ok', value: 'hello' }]);
  });

  it('collapses a long paste and submits its expanded multiline content', () => {
    const { dialog, collected } = makeDialog();
    dialog.handleInput(`${ESC}[200~${Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n')}${ESC}[201~`);

    const text = strip(dialog.render(60).join('\n'));
    expect(text).toContain('[paste #1 +15 lines]');

    submit(dialog);
    submit(dialog);
    expect(collected).toEqual([
      { kind: 'ok', value: Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n') },
    ]);
  });

  it('Enter on an empty input does not submit and shows an inline empty hint', () => {
    const { dialog, collected } = makeDialog();
    submit(dialog);
    expect(collected).toEqual([]);
    const text = strip(dialog.render(60).join('\n'));
    expect(text).toContain('Feedback cannot be empty.');
    expect(text).not.toContain("Tell us what's working or what's not.");
  });

  it('typing again after the empty hint clears the hint', () => {
    const { dialog, collected } = makeDialog();
    submit(dialog);
    expect(strip(dialog.render(60).join('\n'))).toContain('Feedback cannot be empty.');
    dialog.handleInput('a');
    const text = strip(dialog.render(60).join('\n'));
    expect(text).toContain("Tell us what's working or what's not.");
    expect(text).not.toContain('Feedback cannot be empty.');
    expect(collected).toEqual([]);
  });

  it('Esc cancels the dialog', () => {
    const { dialog, collected } = makeDialog();
    dialog.handleInput(ESC);
    expect(collected).toEqual([{ kind: 'cancel' }]);
  });

  it('Ctrl-C cancels the dialog', () => {
    const { dialog, collected } = makeDialog();
    dialog.handleInput(CTRL_C);
    expect(collected).toEqual([{ kind: 'cancel' }]);
  });

  it('does not fire onDone twice', () => {
    const { dialog, collected } = makeDialog();
    dialog.handleInput('h');
    dialog.handleInput('i');
    submit(dialog);
    submit(dialog);
    dialog.handleInput(ESC);
    expect(collected).toEqual([{ kind: 'ok', value: 'hi' }]);
  });

  it('switches to optional contact with Tab and submits the trimmed email', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'Great tool') dialog.handleInput(ch);
    dialog.handleInput('\t');
    for (const ch of '  user+cli@example.com  ') dialog.handleInput(ch);
    dialog.handleInput('\r');

    expect(collected).toEqual([{ kind: 'ok', value: 'Great tool', contact: 'user+cli@example.com' }]);
  });

  it('switches fields with Up/Down arrows while preserving multiline cursor navigation', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'First line') dialog.handleInput(ch);
    dialog.handleInput('\n');
    for (const ch of 'Second line') dialog.handleInput(ch);

    dialog.handleInput(`${ESC}[B`);
    const contactView = dialog.render(80);
    expect(strip(contactView.join('\n'))).toContain('Enter submit');
    const cursorRows = contactView.filter((line) => line.includes('\x1b_pi:fc\x07'));
    expect(cursorRows).toHaveLength(1);
    expect(contactView.indexOf(cursorRows[0]!)).toBeGreaterThan(
      contactView.findIndex((line) => strip(line).includes('Contact (optional)')),
    );
    for (const ch of 'user@example.com') dialog.handleInput(ch);

    dialog.handleInput(`${ESC}[A`);
    expect(strip(dialog.render(80).join('\n'))).toContain('Enter next');
    dialog.handleInput(`${ESC}[A`);
    expect(strip(dialog.render(80).join('\n'))).toContain('Enter next');
    dialog.handleInput(`${ESC}[F`);
    dialog.handleInput('!');

    dialog.handleInput(`${ESC}[B`);
    expect(strip(dialog.render(80).join('\n'))).toContain('Enter next');
    dialog.handleInput(`${ESC}[B`);
    expect(strip(dialog.render(80).join('\n'))).toContain('Enter submit');

    submit(dialog);
    expect(collected).toEqual([
      { kind: 'ok', value: 'First line!\nSecond line', contact: 'user@example.com' },
    ]);
  });

  it('keeps Down arrow inside soft-wrapped feedback until the last visual line', () => {
    const { dialog } = makeDialog();
    dialog.render(40);
    const longLine =
      'This is a long single paragraph of feedback that wraps across several visual lines.';
    for (const ch of longLine) dialog.handleInput(ch);
    dialog.handleInput(`${ESC}[H`);
    dialog.render(40);

    dialog.handleInput(`${ESC}[B`);
    expect(strip(dialog.render(40).join('\n'))).toContain('Enter next');

    for (let i = 0; i < 5; i++) dialog.handleInput(`${ESC}[B`);
    expect(strip(dialog.render(40).join('\n'))).toContain('Enter submit');
  });

  it('blocks submit on an invalid email, preserves content, and clears the error on edit', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'Broken flow') dialog.handleInput(ch);
    dialog.handleInput('\t');
    for (const ch of 'not-an-email') dialog.handleInput(ch);
    dialog.handleInput(`${ESC}[Z`);
    submit(dialog);

    expect(collected).toEqual([]);
    const errorRender = strip(dialog.render(60).join('\n'));
    expect(errorRender).toContain('Please enter a valid email address.');
    expect(errorRender).toContain('Broken flow');

    for (let i = 0; i < 'not-an-email'.length; i++) dialog.handleInput('\x7f');
    for (const ch of 'fixed@example.com') dialog.handleInput(ch);
    expect(strip(dialog.render(60).join('\n'))).not.toContain('Please enter a valid email address.');

    dialog.handleInput('\r');
    expect(collected).toEqual([{ kind: 'ok', value: 'Broken flow', contact: 'fixed@example.com' }]);
  });

  it('rejects emails over 254 characters and keeps empty contact omitted', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'Too long email') dialog.handleInput(ch);
    dialog.handleInput('\t');
    for (const ch of `${'a'.repeat(243)}@example.com`) dialog.handleInput(ch);
    dialog.handleInput('\r');

    expect(collected).toEqual([]);
    expect(strip(dialog.render(60).join('\n'))).toContain('Please enter a valid email address.');

    for (let i = 0; i < 255; i++) dialog.handleInput('\x7f');
    dialog.handleInput('\r');
    expect(collected).toEqual([{ kind: 'ok', value: 'Too long email' }]);
  });

  it('switches fields and positions cursors when clicking feedback and contact inputs', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'First line') dialog.handleInput(ch);
    dialog.handleInput('\n');
    for (const ch of 'Second line') dialog.handleInput(ch);

    const lines = dialog.render(60).map((line) => strip(line));
    const contactLabelRow = lines.findIndex((line) => line.includes('Contact (optional)'));
    const contactInputRow = contactLabelRow + 2;
    const firstLineRow = lines.findIndex((line) => line.includes('First line'));
    const secondLineRow = lines.findIndex((line) => line.includes('Second line'));
    expect(contactLabelRow).toBeGreaterThan(0);
    expect(firstLineRow).toBeGreaterThan(0);
    expect(secondLineRow).toBe(firstLineRow + 1);

    expect(
      dialog.handleMouse(mouse({ type: 'press', x: 5, y: contactInputRow, height: lines.length })),
    ).toEqual({ handled: true, focus: true, render: true });
    for (const ch of 'user@example.com') dialog.handleInput(ch);

    const updated = dialog.render(60).map((line) => strip(line));
    const atCol = updated[contactInputRow]!.indexOf('@');
    expect(
      dialog.handleMouse(
        mouse({ type: 'press', x: atCol, y: contactInputRow, height: updated.length }),
      ),
    ).toEqual({ handled: true, focus: true, render: true });
    for (const ch of '+cli') dialog.handleInput(ch);

    const firstSpaceCol = updated[firstLineRow]!.indexOf(' line');
    expect(
      dialog.handleMouse(
        mouse({ type: 'press', x: firstSpaceCol, y: firstLineRow, height: updated.length }),
      ),
    ).toEqual({ handled: true, focus: true, render: true });
    dialog.handleInput('!');

    expect(
      dialog.handleMouse(
        mouse({ type: 'press', x: firstSpaceCol, y: secondLineRow, height: updated.length }),
      ),
    ).toBeUndefined();
    const secondSpaceCol = updated[secondLineRow]!.indexOf(' line');
    expect(
      dialog.handleMouse(
        mouse({ type: 'click', x: secondSpaceCol, y: secondLineRow, height: updated.length }),
      ),
    ).toEqual({ handled: true, focus: true, render: true });
    dialog.handleInput('?');

    submit(dialog);
    submit(dialog);
    expect(collected).toEqual([
      {
        kind: 'ok',
        value: 'First! line\nSecond? line',
        contact: 'user+cli@example.com',
      },
    ]);
  });

  it('supports clicking fields, labels, and refocusing via SGR mouse events in fullscreen mode', async () => {
    const collected: FeedbackInputDialogResult[] = [];
    const vt = new VirtualTerminal(80, 20);
    const ui = new TuiAltScreen(vt);
    if (ui instanceof TuiDomScreen) ui.document.theme = documentTheme(currentTheme.palette);
    const dialog = new FeedbackInputDialogComponent(ui, (result) => {
      collected.push(result);
    });
    ui.setLayoutRoot(dialog);
    ui.setFocus(dialog);
    ui.start();
    await vt.waitForRender();
    try {
      for (const ch of 'Alpha') vt.sendInput(ch);
      vt.sendInput('\n');
      for (const ch of 'Beta') vt.sendInput(ch);
      await vt.waitForRender();

      let screen = vt.getViewport().map((line) => strip(line));
      const contactLabelRow = screen.findIndex((line) => line.includes('Contact (optional)'));
      const contactInputRow = contactLabelRow + 2;
      const alphaRow = screen.findIndex((line) => line.includes('Alpha'));
      const betaRow = screen.findIndex((line) => line.includes('Beta'));
      const titleRow = screen.findIndex((line) => line.includes('Send feedback to Kimi Code'));
      expect(contactLabelRow).toBeGreaterThan(0);
      expect(alphaRow).toBeGreaterThan(0);
      expect(betaRow).toBe(alphaRow + 1);

      sendSgrClick(vt, 4, contactLabelRow);
      await vt.waitForRender();
      for (const ch of 'dev@example.com') vt.sendInput(ch);
      await vt.waitForRender();

      screen = vt.getViewport().map((line) => strip(line));
      const atCol = screen[contactInputRow]!.indexOf('@');
      expect(atCol).toBeGreaterThan(0);
      sendSgrClick(vt, atCol, contactInputRow);
      await vt.waitForRender();
      for (const ch of '+tui') vt.sendInput(ch);
      await vt.waitForRender();

      const alphaStart = screen[alphaRow]!.indexOf('Alpha');
      sendSgrClick(vt, alphaStart + 2, alphaRow);
      await vt.waitForRender();
      vt.sendInput('-');
      await vt.waitForRender();

      const betaStart = screen[betaRow]!.indexOf('Beta');
      sendSgrClick(vt, betaStart + 4, betaRow);
      await vt.waitForRender();
      vt.sendInput('!');
      await vt.waitForRender();

      ui.setFocus(null);
      await vt.waitForRender();
      expect(dialog.focused).toBe(false);
      sendSgrClick(vt, 4, titleRow);
      await vt.waitForRender();
      expect(dialog.focused).toBe(true);
      vt.sendInput('?');
      await vt.waitForRender();

      ui.setFocus(null);
      await vt.waitForRender();
      sendSgrClick(vt, atCol + 4, contactInputRow);
      await vt.waitForRender();
      expect(dialog.focused).toBe(true);

      vt.sendInput('\r');
      await vt.waitForRender();
      expect(collected).toEqual([
        {
          kind: 'ok',
          value: 'Al-pha\nBeta!?',
          contact: 'dev+tui@example.com',
        },
      ]);
    } finally {
      ui.stop();
    }
  });

  it('ignores right-clicks and mouse events after submission, and focuses contact when clicking the error line', () => {
    const { dialog, collected } = makeDialog();
    for (const ch of 'Need fix') dialog.handleInput(ch);
    dialog.handleInput('\t');
    for (const ch of 'bad-email') dialog.handleInput(ch);
    dialog.handleInput('\t');
    submit(dialog);
    expect(collected).toEqual([]);

    const lines = dialog.render(60).map((line) => strip(line));
    const errorRow = lines.findIndex((line) => line.includes('Please enter a valid email address.'));
    const contentRow = lines.findIndex((line) => line.includes('Need fix'));
    expect(errorRow).toBeGreaterThan(0);

    dialog.handleMouse(mouse({ type: 'press', x: 5, y: contentRow, height: lines.length }));
    expect(
      dialog.handleMouse(mouse({ type: 'press', button: 'right', x: 5, y: errorRow, height: lines.length })),
    ).toBeUndefined();
    expect(
      dialog.handleMouse(mouse({ type: 'press', x: 5, y: errorRow, height: lines.length })),
    ).toEqual({ handled: true, focus: true, render: true });

    for (let i = 0; i < 'bad-email'.length; i++) dialog.handleInput('\x7f');
    for (const ch of 'ok@example.com') dialog.handleInput(ch);
    dialog.handleInput('\r');
    expect(collected).toEqual([{ kind: 'ok', value: 'Need fix', contact: 'ok@example.com' }]);

    expect(
      dialog.handleMouse(mouse({ type: 'press', x: 5, y: contentRow, height: lines.length })),
    ).toBeUndefined();
  });
});

describe('promptFeedbackAttachment', () => {
  it('omits No attachment and discloses submitted metadata, archives, and local session directory', () => {
    let mounted: Component | undefined;
    const host = {
      mountEditorReplacement: (component: Component) => {
        mounted = component;
      },
      restoreEditor: vi.fn(),
      state: { dockContainer: undefined },
    };

    void promptFeedbackAttachment(host as never, false, {
      sessionId: 'ses-42',
      sessionDir: '/tmp/sessions/ses-42',
      files: ['agents/main/wire.jsonl', 'logs/kimi-code.log', 'state.json'],
    });
    expect(mounted).toBeDefined();
    const rendered = strip(mounted!.render(100).join('\n'));

    expect(rendered).not.toContain('No attachment');
    expect(rendered).toContain('Current session logs');
    expect(rendered).toContain('Session logs + project code');
    expect(rendered).toContain('Choose what to include with your feedback');
    expect(rendered).toContain('session ID, request ID, model, CLI version, OS, and shell');
    expect(rendered).toContain('3 session files · showing 1–3');
    expect(rendered).toContain(`  ${join('/tmp/sessions/ses-42', 'agents/main/wire.jsonl')}`);
    expect(rendered).toContain(`  ${join('/tmp/sessions/ses-42', 'state.json')}`);
    expect(rendered).toContain('application log, which may mention other sessions');
    expect(rendered).not.toContain('manifest.json');
    expect(rendered).toContain('Secrets, dependencies,');
    expect(rendered).toContain('and build outputs are excluded.');
    expect(rendered).toContain('Current session · ses-42');
  });

  it('expands and pages through every current-session file', () => {
    let mounted: (Component & Focusable) | undefined;
    const host = {
      mountEditorReplacement: (component: Component & Focusable) => {
        mounted = component;
      },
      restoreEditor: vi.fn(),
      state: { dockContainer: undefined },
    };
    const files = Array.from(
      { length: 15 },
      (_, index) => `agents/main/task-${String(index)}.jsonl`,
    );
    void promptFeedbackAttachment(host as never, false, {
      sessionId: 'ses-42',
      sessionDir: '/tmp/sessions/ses-42',
      files,
    });
    expect(mounted).toBeDefined();
    const dialog = mounted as Component & Focusable & { handleInput: (data: string) => void };
    const collapsed = strip(dialog.render(100).join('\n'));
    expect(collapsed).toContain(join('/tmp/sessions/ses-42', 'agents/main/task-0.jsonl'));
    expect(collapsed).not.toContain(join('/tmp/sessions/ses-42', 'agents/main/task-12.jsonl'));
    expect(collapsed).toContain('15 session files · showing 1–5');
    expect(collapsed).toContain('10 more files · → next page');

    dialog.handleInput(`${ESC}[C`);
    const secondPage = strip(dialog.render(100).join('\n'));
    expect(secondPage).toContain('15 session files · showing 6–10');
    expect(secondPage).toContain(join('/tmp/sessions/ses-42', 'agents/main/task-5.jsonl'));
    expect(secondPage).toContain(join('/tmp/sessions/ses-42', 'agents/main/task-9.jsonl'));

    dialog.handleInput(`${ESC}[C`);
    const expanded = strip(dialog.render(100).join('\n'));
    expect(expanded).toContain(join('/tmp/sessions/ses-42', 'agents/main/task-10.jsonl'));
    expect(expanded).toContain(join('/tmp/sessions/ses-42', 'agents/main/task-14.jsonl'));
    expect(expanded).toContain('15 session files · showing 11–15');
    expect(expanded).not.toContain('0 more below');
    expect(expanded).toContain('← previous page');

    dialog.handleInput(`${ESC}[D`);
    dialog.handleInput(`${ESC}[B`);
    const collapsedAgain = strip(dialog.render(100).join('\n'));
    expect(collapsedAgain).toContain('Current session logs');
    for (const width of [100, 40, 20]) {
      expect(dialog.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }
  });

  it('offers only Logs only on remote sessions', () => {
    let mounted: Component | undefined;
    const host = {
      mountEditorReplacement: (component: Component) => {
        mounted = component;
      },
      restoreEditor: vi.fn(),
      state: { dockContainer: undefined },
    };

    void promptFeedbackAttachment(host as never, true);
    expect(mounted).toBeDefined();
    const rendered = strip(mounted!.render(100).join('\n'));

    expect(rendered).not.toContain('No attachment');
    expect(rendered).toContain('Current session logs');
    expect(rendered).not.toContain('Session logs + project code');
  });

  it('supports clicking attachment choices in fullscreen mode', async () => {
    let now = 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let mounted: (Component & Focusable) | undefined;
    const host = {
      mountEditorReplacement: (component: Component & Focusable) => {
        mounted = component;
      },
      restoreEditor: vi.fn(),
      state: { dockContainer: {} },
    };

    const resultPromise = promptFeedbackAttachment(host as never, false, {
      sessionId: 'ses-42',
      sessionDir: '/tmp/sessions/ses-42',
      files: ['state.json'],
    });
    expect(mounted).toBeDefined();

    const vt = new VirtualTerminal(100, 20);
    const ui = new TuiAltScreen(vt);
    if (ui instanceof TuiDomScreen) ui.document.theme = documentTheme(currentTheme.palette);
    ui.setLayoutRoot(mounted!);
    ui.setFocus(mounted!);
    ui.start();
    await vt.waitForRender();
    try {
      now += 500;
      const screen = vt.getViewport().map((line) => strip(line));
      const codebaseRow = screen.findIndex((line) => line.includes('Session logs + project code'));
      expect(codebaseRow).toBeGreaterThan(0);
      sendSgrClick(vt, 8, codebaseRow);
      await expect(resultPromise).resolves.toBe('logs+codebase');
    } finally {
      ui.stop();
      vi.restoreAllMocks();
    }
  });
});
