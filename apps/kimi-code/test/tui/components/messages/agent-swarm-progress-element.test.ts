import type { Component, Terminal, TUI } from '@moonshot-ai/pi-tui';
import { AnsiComponentElement, DOM_ELEMENT, type Element } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { handleUndoCommand } from '#/tui/commands/undo';
import {
  AgentSwarmProgressComponent,
  agentSwarmGridHeightForTerminalRows,
  type AgentSwarmProgressOptions,
} from '#/tui/components/messages/agent-swarm-progress';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { setLocale } from '#/tui/i18n';
import { createTUIState } from '#/tui/kimi-tui';

import { copyRows, parityAppState, screenCells, settle, type Screen } from '../../../helpers/element-parity';
import { asLines, expectMessagesDrawnAsLines, textRows, withLook, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const ITEMS = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'];
const RESULT = 'Imports are stable';
const CRASH = 'tool crashed';

type Steps = Readonly<Record<string, (panels: readonly AgentSwarmProgressComponent[]) => void>>;

function swarm(options: Partial<AgentSwarmProgressOptions> = {}): AgentSwarmProgressComponent {
  return new AgentSwarmProgressComponent({ description: 'Review', ...options });
}

function launched(options: Partial<AgentSwarmProgressOptions> = {}, items = ITEMS): AgentSwarmProgressComponent {
  const panel = swarm(options);
  panel.setModelDisplay('demo-model');
  panel.updateArgs({ description: 'Review', prompt_template: 'Review {{item}}', items });
  panel.markInputComplete();
  for (const [index] of items.entries()) {
    panel.registerSubagent({ agentId: `agent-${String(index + 1)}`, swarmIndex: index + 1 });
  }
  return panel;
}

function eachPanel(change: (panel: AgentSwarmProgressComponent) => void) {
  return (panels: readonly AgentSwarmProgressComponent[]): void => {
    for (const panel of panels) change(panel);
  };
}

const start = eachPanel((panel) => {
  for (const id of ['agent-1', 'agent-2', 'agent-3', 'agent-4']) panel.markStarted(id);
});

const work = eachPanel((panel) => {
  for (let call = 0; call < 5; call += 1) panel.recordToolCall({ agentId: 'agent-1', toolCallId: `call-${String(call)}` });
  panel.appendModelDelta({ agentId: 'agent-1', delta: 'Reading\nChecking the imports of every changed module' });
  panel.appendModelDelta({ agentId: 'agent-2', delta: '检查每个改动模块的导入' });
});

const finish = eachPanel((panel) => {
  panel.markCompleted('agent-1', RESULT);
  panel.markFailed('agent-2', CRASH);
  panel.markCancelled('agent-3');
});

const LIVE: Steps = {
  started: start,
  working: work,
  'rate limited': eachPanel((panel) => {
    panel.markSuspended({ agentId: 'agent-4', reason: 'Provider rate limit' });
  }),
  finished: finish,
  'cancelled the rest': eachPanel((panel) => {
    panel.markActiveCancelled();
    panel.markToolCallEnded();
  }),
};

function descendants(element: Element): Element[] {
  return [element, ...element.children.flatMap(descendants)];
}

function rowsFrom(screen: Screen, from: string, count: number): string[] {
  const rows = textRows(screen);
  const top = rows.findIndex((row) => row.includes(from));
  if (top < 0) throw new Error(`no "${from}" on the screen:\n${rows.join('\n')}`);
  return rows.slice(top, top + count);
}

function highlighted(screen: Screen): string[] {
  const { vt } = screen;
  return Array.from({ length: vt.rows }, (_, y) =>
    Array.from({ length: vt.columns }, (_, x) => {
      const cell = vt.getCell(x, y);
      return cell.inverse ? cell.chars : '';
    }).join(''),
  ).filter((row) => row !== '');
}

function at(screen: Screen, text: string, offset = 0): { x: number; y: number } {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return { x: rows[y]!.indexOf(text) + offset + 1, y: y + 1 };
}

function press(screen: Screen, { x, y }: { x: number; y: number }): void {
  screen.vt.sendInput(`\u001B[<0;${String(x)};${String(y)}M`);
}

function dragTo(screen: Screen, { x, y }: { x: number; y: number }): void {
  screen.vt.sendInput(`\u001B[<32;${String(x)};${String(y)}M`);
}

async function release(screen: Screen, { x, y }: { x: number; y: number }): Promise<string | undefined> {
  const before = copies.length;
  screen.vt.sendInput(`\u001B[<0;${String(x)};${String(y)}m`);
  for (let frame = 0; frame < 20 && copies.length === before; frame++) await screen.vt.waitForRender();
  return copies.length === before ? undefined : copies.at(-1);
}

function manualFrames(): { ui: TUI; requested: () => boolean; run: () => void } {
  let next: ((time: number) => void) | undefined;
  const ui = {
    requestAnimationFrame: (callback: (time: number) => void) => {
      next = callback;
      return 1;
    },
    cancelAnimationFrame: () => {
      next = undefined;
    },
  } as unknown as TUI;
  return {
    ui,
    requested: () => next !== undefined,
    run: () => {
      const callback = next;
      next = undefined;
      callback?.(Date.now());
    },
  };
}

async function repaint(screen: Screen): Promise<void> {
  screen.state.ui.requestRender();
  await settle(screen);
}

async function showOnOldHost(messages: readonly Component[]): Promise<Screen> {
  const state = createTUIState({
    initialAppState: { ...parityAppState(), tuiMode: 'regular' },
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: false,
  });
  const vt = new VirtualTerminal(120, 40);
  (state.ui as { terminal: Terminal }).terminal = vt;
  for (const message of messages) state.transcriptContainer.addChild(message);
  state.ui.start();
  const screen = { state, vt };
  await settle(screen);
  return screen;
}

const EARLIER = 'What changed since yesterday?';
const PROMPT = 'Review the changed modules with a swarm.';

function turnWith(panel: AgentSwarmProgressComponent): Component[] {
  return [new UserMessageComponent(EARLIER), new UserMessageComponent(PROMPT), panel];
}

function rowsLeftForGrid({ state, vt }: Screen): number | undefined {
  return agentSwarmGridHeightForTerminalRows(vt.rows, state.dockContainer?.render(vt.columns).length ?? 0);
}

async function showWithInputBox(draw: (panel: AgentSwarmProgressComponent) => Component): Promise<Screen> {
  const state = createTUIState({
    initialAppState: parityAppState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(120, 24);
  (state.ui as { terminal: Terminal }).terminal = vt;
  state.editorContainer.addChild(state.editor);
  const screen = { state, vt };
  const items = Array.from({ length: 30 }, (_, index) => `item ${String(index + 1)}`);
  const panel = launched({ availableGridHeight: () => rowsLeftForGrid(screen) }, items);
  panel.markToolCallEnded();
  state.transcriptContainer.addChild(draw(panel));
  state.ui.start();
  await settle(screen);
  return screen;
}

async function switchMode(screen: Screen, mode: 'fullscreen' | 'regular'): Promise<void> {
  const { state } = screen;
  const result = state.rendererSession.switchMode(mode, {
    copyOnSelect: true,
    onBeforeStart: () => {
      state.layoutShell.mount(state);
      state.transcriptContainer.invalidate();
    },
  });
  expect(result.status).toBe('switched');
  await settle(screen);
}

async function undoTurn(screen: Screen): Promise<void> {
  screen.state.transcriptEntries.push(
    { id: 'earlier', turnId: undefined, renderMode: 'plain', kind: 'user', content: EARLIER },
    { id: 'prompt', turnId: undefined, renderMode: 'plain', kind: 'user', content: PROMPT },
  );
  const host = {
    session: { undoHistory: vi.fn(async () => {}) },
    state: screen.state,
    showError: vi.fn(),
  } as unknown as SlashCommandHost;
  await handleUndoCommand(host, '1');
  expect(host.showError).not.toHaveBeenCalled();
  expect(screen.state.transcriptEntries.map((entry) => entry.content)).toEqual([EARLIER]);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  copies.length = 0;
  setLocale('en');
});

describe('AgentSwarmProgressComponent on TuiDomScreen', () => {
  it('is drawn by its own elements, not by an ANSI leaf', async () => {
    const panel = launched();
    start([panel]);
    await withMessages([panel], (screen) => {
      expect(panel[DOM_ELEMENT]()).toBe(panel);
      expect(descendants(panel).some((element) => element instanceof AnsiComponentElement)).toBe(false);
      expect(rowsFrom(screen, 'Agent Swarm', 1)[0]).toContain('Agent Swarm ─ Review ─ demo-model');
    });
  });

  it('draws every cell as the old lines do while the swarm runs and after it ends', async () => {
    await expectMessagesDrawnAsLines(() => [launched()], LIVE);
  });

  it.each([2, 1])('draws the cells as the old lines do in a compact grid %i rows high', async (rows) => {
    const items = Array.from({ length: 14 }, (_, index) => `item ${String(index + 1)}`);
    await expectMessagesDrawnAsLines(() => [launched({ availableGridHeight: () => rows }, items)], LIVE);
  });

  it('draws the same cells as the old lines at many widths and grid heights', async () => {
    await withLook({ theme: 'dark', trueColor: true }, async () => {
      for (const height of [undefined, 3, 1]) {
        for (const width of [48, 62, 76, 90, 104, 118, 132]) {
          const make = (): AgentSwarmProgressComponent => {
            const panel = launched({ availableGridHeight: () => height });
            start([panel]);
            work([panel]);
            return panel;
          };
          await withMessages([asLines(make())], (lines) =>
            withMessages([make()], (elements) => {
              expect(screenCells(elements.vt), `${String(width)} columns, ${String(height)} rows`).toEqual(screenCells(lines.vt));
            }, { width }),
          { width });
        }
      }
    });
  });

  it('draws the status line as the old lines do while it orchestrates', async () => {
    await expectMessagesDrawnAsLines(
      () => {
        const panel = swarm();
        panel.setActivitySpinnerText(() => '🌑');
        return [panel];
      },
      {
        prompting: eachPanel((panel) => {
          panel.updateArgs({}, { streamingArguments: '{"description":"Review","prompt_template":"Review {{item}} and report every regression in it' });
        }),
        'items started': eachPanel((panel) => {
          panel.updateArgs({}, { streamingArguments: '{"description":"Review","prompt_template":"Review {{item}}","items":["src/a.ts","src/b' });
        }),
        'tool call ended': eachPanel((panel) => {
          panel.markInputComplete();
          panel.markToolCallEnded();
        }),
      },
    );
  });

  it('lays the grid out again when the rows left for it change, as the old lines do', async () => {
    let budget = 10;
    const make = (): AgentSwarmProgressComponent => {
      const panel = launched({ availableGridHeight: () => budget }, Array.from({ length: 9 }, (_, index) => `item ${String(index + 1)}`));
      start([panel]);
      return panel;
    };
    await withLook({ theme: 'dark', trueColor: true }, () =>
      withMessages([asLines(make())], (lines) =>
        withMessages([make()], async (elements) => {
          expect(screenCells(elements.vt)).toEqual(screenCells(lines.vt));
          expect(textRows(elements).some((row) => row.includes('item 1'))).toBe(true);

          budget = 1;
          for (const screen of [lines, elements]) screen.vt.resize(80, 36);
          await Promise.all([repaint(lines), repaint(elements)]);
          expect(textRows(elements).some((row) => row.includes('item 1'))).toBe(false);
          expect(screenCells(elements.vt)).toEqual(screenCells(lines.vt));
        }, { width: 80, height: 40 }),
      { width: 80, height: 40 }),
    );
  });

  it('lays the grid out for the rows left to it when the input grows after a switch to the regular mode and back', async () => {
    await withLook({ theme: 'dark', trueColor: true }, async () => {
      const lines = await showWithInputBox(asLines);
      const elements = await showWithInputBox((panel) => panel);
      try {
        for (const screen of [lines, elements]) {
          await switchMode(screen, 'regular');
          await switchMode(screen, 'fullscreen');
          screen.state.editor.setText(Array.from({ length: 8 }, (_, line) => `line ${String(line + 1)}`).join('\n'));
          await repaint(screen);
        }
        const gridRows = textRows(elements).filter((row) => row.includes('Queued')).length;
        expect(gridRows).toBeGreaterThan(0);
        expect(gridRows).toBeLessThanOrEqual(rowsLeftForGrid(elements)!);
        expect(screenCells(elements.vt)).toEqual(screenCells(lines.vt));
      } finally {
        lines.state.ui.stop();
        elements.state.ui.stop();
      }
    });
  });

  it('cuts a header that does not fit with one ellipsis and copies all of its description', async () => {
    const description = 'Review every changed file for regressions in the imports';
    const panel = launched({ description });
    panel.updateArgs({ description, items: ITEMS });
    await withMessages([panel], async (screen) => {
      const header = rowsFrom(screen, 'Agent Swarm', 1)[0]!;
      expect(header).toMatch(/Agent Swarm ─ Review every changed .*…$/);
      expect(header).not.toContain('...');

      const start = at(screen, 'Review every');
      const end = { x: screen.vt.columns, y: start.y };
      press(screen, start);
      dragTo(screen, end);
      expect(await release(screen, end)).toBe(description);
    }, { width: 50 });
  });

  it('copies only the description and what the subagents work on or report', async () => {
    const panel = launched();
    start([panel]);
    work([panel]);
    finish([panel]);
    await withMessages([panel], async (screen) => {
      const copied = await copyRows(screen, copies, 'Review', 'Working…');
      expect(copied).toBe(['Review', '', [RESULT, CRASH, 'src/c.ts', 'src/d.ts'].join('\t')].join('\n'));
      expect(copied).not.toMatch(/Working|Queued|Agent Swarm|00\d|demo-model|[⣀⣿✓✗⊘━]/);
    }, { width: 120 });
  });

  it('copies no status text in Chinese', async () => {
    setLocale('zh');
    const panel = launched();
    start([panel]);
    finish([panel]);
    await withMessages([panel], async (screen) => {
      const copied = await copyRows(screen, copies, 'Review', '工作中…');
      expect(copied).toBe(['Review', '', [RESULT, CRASH, 'src/c.ts', 'src/d.ts'].join('\t')].join('\n'));
    }, { width: 120 });
  });

  it('does not start a selection on the progress bars and the status line', async () => {
    const panel = launched();
    start([panel]);
    await withMessages([panel], async (screen) => {
      const start = at(screen, '001 [', 4);
      press(screen, start);
      const end = at(screen, 'Working…', 'Working…'.length);
      dragTo(screen, end);
      await settle(screen);
      expect(highlighted(screen)).toEqual([]);
      expect(await release(screen, end)).toBeUndefined();
    }, { width: 120 });
  });

  it.each([
    { what: 'the number of a subagent', from: '001', text: RESULT },
    { what: 'the mark in front of what a subagent reports', from: `✓ ${RESULT}`, text: RESULT },
    { what: 'the rule in front of the description', from: '─ Review', text: 'Review' },
  ])('selects the text after $what, without it', async ({ from, text }) => {
    const panel = launched();
    start([panel]);
    finish([panel]);
    await withMessages([panel], async (screen) => {
      const end = at(screen, text, text.length - 1);
      press(screen, at(screen, from));
      dragTo(screen, end);
      await settle(screen);
      expect(highlighted(screen)).toEqual([text]);
      expect(await release(screen, end)).toBe(text);
    }, { width: 120 });
  });

  it('keeps its elements and a selection of the description while the subagents run and finish', async () => {
    const frames = manualFrames();
    const panel = launched({ ui: frames.ui });
    start([panel]);
    await withMessages([panel], async (screen) => {
      const before = descendants(panel);
      const start = at(screen, 'Review ─');
      const end = { x: start.x + 'Review'.length - 1, y: start.y };
      press(screen, start);
      dragTo(screen, end);
      await settle(screen);
      expect(highlighted(screen)).toEqual(['Review']);

      work([panel]);
      vi.setSystemTime(Date.now() + 120);
      frames.run();
      panel.markCompleted('agent-1', RESULT);
      vi.setSystemTime(Date.now() + 120);
      frames.run();
      await repaint(screen);
      expect(textRows(screen).some((row) => row.includes(`✓ ${RESULT}`))).toBe(true);
      expect(before.every((element) => descendants(panel).includes(element))).toBe(true);
      expect(highlighted(screen)).toEqual(['Review']);
      expect(await release(screen, end)).toBe('Review');
    }, { width: 120 });
  });

  it('animates on the frames of the host and stops when nothing moves', async () => {
    const frames = manualFrames();
    const requestRender = vi.fn();
    const panel = launched({ ui: frames.ui, requestRender });
    start([panel]);
    await withMessages([panel], async (screen) => {
      panel.markCompleted('agent-1', RESULT);
      await repaint(screen);
      const filling = rowsFrom(screen, '001 [', 1)[0];
      expect(frames.requested()).toBe(true);

      for (const id of ['agent-2', 'agent-3', 'agent-4', 'agent-5']) panel.markCompleted(id);
      for (let frame = 0; frame < 4; frame += 1) {
        vi.setSystemTime(Date.now() + 120);
        frames.run();
      }
      await repaint(screen);
      expect(rowsFrom(screen, '001 [', 1)[0]).not.toBe(filling);
      expect(rowsFrom(screen, '001 [', 1)[0]).toMatch(/001 \[⣿+\]/);
      panel.markToolCallEnded();
      vi.setSystemTime(Date.now() + 120);
      frames.run();
      expect(frames.requested()).toBe(false);
      vi.advanceTimersByTime(1_000);
      expect(requestRender).not.toHaveBeenCalled();
    }, { width: 120 });
  });

  it('shows each frame of the activity spinner it is given', async () => {
    const frames = manualFrames();
    let glyph = '🌑';
    const panel = launched({ ui: frames.ui });
    panel.setActivitySpinnerText(() => glyph);
    await withMessages([panel], async (screen) => {
      expect(textRows(screen).some((row) => row.includes('🌑 Working…'))).toBe(true);
      glyph = '🌒';
      frames.run();
      await repaint(screen);
      expect(textRows(screen).some((row) => row.includes('🌒 Working…'))).toBe(true);
    }, { width: 120 });
  });

  it('stops animating when it leaves the screen while it animates', async () => {
    const frames = manualFrames();
    const requestRender = vi.fn();
    const panel = launched({ ui: frames.ui, requestRender });
    start([panel]);
    await withMessages([panel], async (screen) => {
      await repaint(screen);
      expect(frames.requested()).toBe(true);
      requestRender.mockClear();
      screen.state.transcriptContainer.removeChild(panel);
      await repaint(screen);
      frames.run();
      vi.advanceTimersByTime(800);
      expect(frames.requested()).toBe(false);
      expect(requestRender).not.toHaveBeenCalled();
    }, { width: 120 });
  });

  it('animates on its own timer when an old host draws it after it left the screen', async () => {
    const frames = manualFrames();
    const requestRender = vi.fn();
    const panel = launched({ ui: frames.ui, requestRender });
    start([panel]);
    await withMessages([panel], async (screen) => {
      await repaint(screen);
      screen.state.transcriptContainer.removeChild(panel);
      await repaint(screen);
    }, { width: 120 });
    requestRender.mockClear();
    const screen = await showOnOldHost([panel]);
    try {
      vi.advanceTimersByTime(80);
      expect(requestRender).toHaveBeenCalled();
    } finally {
      screen.state.ui.stop();
      panel.dispose();
    }
  });

  it('asks for no frame or render once undo takes it away while it runs', async () => {
    const frames = manualFrames();
    const requestRender = vi.fn();
    const panel = launched({ ui: frames.ui, requestRender });
    start([panel]);
    await withMessages(turnWith(panel), async (screen) => {
      await repaint(screen);
      expect(frames.requested()).toBe(true);
      requestRender.mockClear();
      await undoTurn(screen);
      await repaint(screen);
      frames.run();
      vi.advanceTimersByTime(800);
      expect(textRows(screen).some((row) => row.includes('Agent Swarm'))).toBe(false);
      expect(frames.requested()).toBe(false);
      expect(requestRender).not.toHaveBeenCalled();
    }, { width: 120 });
  });

  it('asks for no render once undo takes it away while it runs on an old host', async () => {
    const requestRender = vi.fn();
    const panel = launched({ requestRender });
    start([panel]);
    const screen = await showOnOldHost(turnWith(panel));
    try {
      vi.advanceTimersByTime(80);
      expect(requestRender).toHaveBeenCalled();
      requestRender.mockClear();
      await undoTurn(screen);
      await repaint(screen);
      vi.advanceTimersByTime(800);
      expect(requestRender).not.toHaveBeenCalled();
    } finally {
      screen.state.ui.stop();
    }
  });

  it('stays stopped after dispose when the screen is resized', async () => {
    const frames = manualFrames();
    const requestRender = vi.fn();
    const panel = launched({ ui: frames.ui, requestRender });
    start([panel]);
    await withMessages([panel], async (screen) => {
      await repaint(screen);
      expect(frames.requested()).toBe(true);
      requestRender.mockClear();
      panel.dispose();
      screen.vt.resize(100, 40);
      await repaint(screen);
      vi.advanceTimersByTime(800);
      expect(frames.requested()).toBe(false);
      expect(requestRender).not.toHaveBeenCalled();
    }, { width: 120 });
  });

  it('stays stopped after dispose when an old host draws it again', async () => {
    const requestRender = vi.fn();
    const panel = launched({ requestRender });
    start([panel]);
    const screen = await showOnOldHost([panel]);
    try {
      panel.dispose();
      requestRender.mockClear();
      screen.vt.resize(100, 40);
      await repaint(screen);
      vi.advanceTimersByTime(800);
      expect(requestRender).not.toHaveBeenCalled();
    } finally {
      screen.state.ui.stop();
    }
  });
});
