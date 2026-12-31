import { stripVTControlCharacters } from 'node:util';

import type { ApprovalHandler, ApprovalResponse, QuestionHandler, QuestionResult } from '@moonshot-ai/kimi-code-sdk';
import { Text, type Terminal } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { mountFooter, setEditorSlot } from '#/tui/tui-state';

import { startLiveTui } from '../helpers/live-tui';

const WHEEL_UP = '\u001B[<64;10;5M';
const ENTER = '\r';
const CTRL_S = '\u0013';
const ESC = '\u001B';

function firstLine(rows: string): string {
  return /earlier line \d+/.exec(rows)?.[0] ?? '';
}

async function scrolledUp(tuiDom: boolean) {
  const steer = vi.fn(async () => ({ state: 'running', steered: true }));
  let approvals: ApprovalHandler | undefined;
  let questions: QuestionHandler | undefined;
  const live = await startLiveTui(
    {
      steer,
      startBtw: async () => 'agent-btw',
      runShellCommand: async () => ({ stdout: 'shell output', stderr: '' }),
      setApprovalHandler: (handler: ApprovalHandler | undefined) => {
        approvals = handler;
      },
      setQuestionHandler: (handler: QuestionHandler | undefined) => {
        questions = handler;
      },
    },
    undefined,
    'fullscreen',
    tuiDom,
  );
  const { state } = live;
  vi.mocked(state.ui.requestRender).mockRestore();
  const vt = new VirtualTerminal(80, 24);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  setEditorSlot(state, state.editor);
  state.ui.setFocus(state.editor);
  state.transcriptContainer.addChild(
    new Text(Array.from({ length: 60 }, (_, index) => `earlier line ${String(index + 1)}`).join('\n'), 0, 0),
  );
  state.ui.start();
  onTestFinished(() => state.ui.stop());
  await vt.waitForRender();

  const rows = (): string => vt.getViewport().map((row) => stripVTControlCharacters(row).trimEnd()).join('\n');
  const press = async (...keys: string[]): Promise<void> => {
    for (const key of keys) vt.sendInput(key);
    await vt.waitForRender();
  };
  const lookBack = async (): Promise<string> => {
    await press(...Array.from({ length: 10 }, () => WHEEL_UP));
    expect(rows()).toContain('Jump to bottom');
    return firstLine(rows());
  };
  return {
    live,
    rows,
    press,
    lookBack,
    steer,
    ask: async (): Promise<QuestionResult> => questions!({
      toolCallId: 'call-1',
      questions: [{ question: 'Where should it go?', options: [{ label: 'Staging' }, { label: 'Production' }] }],
    }),
    approve: async (): Promise<ApprovalResponse> => approvals!({
      toolCallId: 'call-1',
      toolName: 'mcp__docs__run',
      action: 'Run the docs tool',
      display: { kind: 'generic', summary: 'Run the docs tool' },
    }),
    submit: async (text: string, key = ENTER): Promise<void> => {
      state.editor.setText(text);
      await press(key);
    },
    topRow: await lookBack(),
  };
}

type Screen = Awaited<ReturnType<typeof scrolledUp>>;

async function answer({ live, press }: Screen, delta: string): Promise<void> {
  live.emit(
    { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
    { type: 'turn.step.started', turnId: 1, step: 1 },
    { type: 'assistant.delta', turnId: 1, delta },
  );
  await press();
}

async function endTurn({ live, press }: Screen): Promise<void> {
  live.emit({ type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' });
  await press();
}

function expectLatest(screen: Screen, text: string): void {
  expect(screen.rows()).toContain(text);
  expect(screen.rows()).not.toContain('Jump to bottom');
}

function expectSamePlace(screen: Screen, topRow: string): void {
  expect(firstLine(screen.rows())).toBe(topRow);
  expect(screen.rows()).toContain('Jump to bottom');
}

describe.each([
  ['the fullscreen renderer', false],
  ['the new fullscreen renderer', true],
])('looking further up on %s', (_name, tuiDom) => {
  it('shows a sent message and its answer', async () => {
    const screen = await scrolledUp(tuiDom);

    await screen.submit('what about the tests?');
    expectLatest(screen, 'what about the tests?');

    await answer(screen, 'They all pass.');
    await vi.waitFor(() => {
      expectLatest(screen, 'They all pass.');
    });
  });

  it.each([
    ['a shell command', '!ls', 'shell output'],
    ['a command that answers in the conversation', '/version', 'Kimi Code v0.0.0-test'],
  ])('shows the result of %s', async (_what, text, result) => {
    const screen = await scrolledUp(tuiDom);

    if (text.startsWith('!')) await screen.press('!');
    await screen.submit(text.replace('!', ''));

    await vi.waitFor(() => {
      expectLatest(screen, result);
    });
  });

  it('stays there while an answer arrives and a waiting message goes out', async () => {
    const screen = await scrolledUp(tuiDom);
    await screen.submit('first question');
    await answer(screen, 'The first answer.');

    await screen.lookBack();
    await screen.submit('second question');
    expectLatest(screen, 'The first answer.');

    const topRow = await screen.lookBack();
    screen.live.emit({ type: 'assistant.delta', turnId: 1, delta: '\n\nMore of the first answer.' });
    await endTurn(screen);
    await vi.waitFor(() => {
      expect(screen.live.session.prompt).toHaveBeenCalledTimes(2);
    });
    await screen.press();
    expectSamePlace(screen, topRow);
  });

  it('shows the message that Ctrl+S adds to the running turn', async () => {
    const screen = await scrolledUp(tuiDom);
    await screen.submit('first question');
    await answer(screen, 'The first answer.');
    await screen.lookBack();

    await screen.submit('one more thing', CTRL_S);

    expect(screen.steer).toHaveBeenCalledOnce();
    expectLatest(screen, 'one more thing');
  });

  it('shows what follows the answer to a question', async () => {
    const screen = await scrolledUp(tuiDom);
    const answered = screen.ask();
    await screen.press();
    expect(screen.rows()).toContain('Where should it go?');

    await screen.press('1', ENTER);

    await expect(answered).resolves.toMatchObject({ answers: { 'Where should it go?': 'Staging' } });
    await screen.press();
    expectLatest(screen, 'earlier line 60');
  });

  it('stays there when a question is dismissed and when a tool is approved', async () => {
    const screen = await scrolledUp(tuiDom);

    const dismissed = screen.ask();
    await screen.press();
    await screen.press(ESC);
    await dismissed;
    await screen.press();
    expectSamePlace(screen, screen.topRow);

    const approved = screen.approve();
    await screen.press();
    await screen.press('1');
    await expect(approved).resolves.toMatchObject({ decision: 'approved' });
    await screen.press();
    expectSamePlace(screen, screen.topRow);
  });

  it.each([
    ['nothing was typed', ''],
    ['/find searches the conversation', '/find earlier'],
  ])('stays there when %s', async (_what, text) => {
    const screen = await scrolledUp(tuiDom);

    await screen.submit(text);

    expectSamePlace(screen, screen.topRow);
  });

  it('stays there while the /btw panel takes the questions', async () => {
    const screen = await scrolledUp(tuiDom);

    await screen.submit('/btw what is this?');
    await vi.waitFor(() => {
      expect(screen.rows()).toContain('what is this?');
    });
    await screen.press();
    expectSamePlace(screen, screen.topRow);

    await screen.submit('and that?');
    expectSamePlace(screen, screen.topRow);
  });
});
