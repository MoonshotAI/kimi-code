import {
  resetCapabilitiesCache,
  setCapabilities,
  TuiDomScreen,
  VStack,
  type Component,
  type TUI,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  renderElementToAnsiLines,
  Span,
  TextBlock,
  themeColor,
  withAlpha,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentGroupComponent } from '#/tui/components/messages/agent-group';
import { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { CronMessageComponent } from '#/tui/components/messages/cron-message';
import { ReadGroupComponent } from '#/tui/components/messages/read-group';
import { ShellRunComponent } from '#/tui/components/messages/shell-run';
import { StepSummaryComponent } from '#/tui/components/messages/step-summary';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { setLocale } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import { invalidateThemedContent } from '#/tui/tui-state';

import { settle, type Screen } from '../../../helpers/element-parity';
import { asLines, textRows, withMessages } from '../../../helpers/message-parity';
import { openMessage } from './message-surfaces';

type Cell = readonly [x: number, y: number];

const ESC = '\u001B';

class HoverSwatch implements DomComponent {
  private readonly box = new Box();

  constructor() {
    const block = new TextBlock('hovered swatch');
    block.style.backgroundColor = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
    this.box.append(block);
  }

  [DOM_ELEMENT](): Box {
    return this.box;
  }

  render(width: number): string[] {
    return renderElementToAnsiLines(this.box, width);
  }

  invalidate(): void {}
}

interface Shown {
  readonly screen: TuiDomScreen;
  rows(): string[];
  rowOf(text: string): number;
  draw(): Promise<void>;
  pointer(code: number, final: 'M' | 'm', cell: Cell): Promise<void>;
  select(from: Cell, to: Cell): Promise<void>;
  highlighted(row: number): string;
  background(cell: Cell): string;
}

const screens: TuiDomScreen[] = [];

async function show(width: number, ...components: Component[]): Promise<Shown> {
  const vt = new VirtualTerminal(width, 24);
  const screen = new TuiDomScreen(vt, { copySelection: async () => true });
  screens.push(screen);
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.setLayoutRoot(new VStack(components.map((component) => ({ component, basis: 'auto' as const }))));
  screen.start();
  await vt.waitForRender();
  vt.sendInput(`${ESC}]11;rgb:1e1e/1e1e/1e1e\u0007`);
  vt.sendInput(`${ESC}[?1;2c`);
  for (let frame = 0; frame < 3; frame++) await vt.waitForRender();
  const rows = (): string[] =>
    vt.getViewport().map((row) => row.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '').trimEnd());
  const shown: Shown = {
    screen,
    rows,
    rowOf: (text) => rows().findIndex((row) => row.includes(text)),
    draw: async () => {
      screen.renderNow();
      await vt.flush();
    },
    pointer: async (code, final, [x, y]) => {
      vt.sendInput(`${ESC}[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
      await vt.waitForRender();
    },
    select: async (from, to) => {
      await shown.pointer(0, 'M', from);
      await shown.pointer(32, 'M', to);
      await shown.pointer(0, 'm', to);
    },
    highlighted: (row) => {
      let text = '';
      for (let x = 0; x < width; x++) {
        const cell = vt.getCell(x, row);
        if (cell.inverse) text += cell.chars;
      }
      return text;
    },
    background: ([x, y]) => {
      const cell = vt.getCell(x, y);
      return `${String(cell.bgMode)}:${String(cell.bg)}`;
    },
  };
  await shown.draw();
  const elements = components.filter((component): component is Component & DomComponent => DOM_ELEMENT in component);
  expect(elements.filter((component) => !component[DOM_ELEMENT]().isConnected)).toEqual([]);
  return shown;
}

function blockWith(root: Element, text: string): TextBlock | undefined {
  if (root instanceof TextBlock) return root.textContent.includes(text) ? root : undefined;
  if (root instanceof Span) return undefined;
  for (const child of root.children) {
    const found = blockWith(child, text);
    if (found !== undefined) return found;
  }
  return undefined;
}

function readCall(id: string, path: string): ToolCallComponent {
  return new ToolCallComponent({ id, name: 'Read', args: { path } }, undefined);
}

function stubTui(): TUI {
  return { terminal: { rows: 40 }, requestRender: vi.fn() } as unknown as TUI;
}

function agentCall(id: string, description: string, agentName: string, ui: TUI): ToolCallComponent {
  const call = new ToolCallComponent({ id, name: 'Agent', args: { description } }, undefined, ui);
  call.onSubagentSpawned({ agentId: `sub_${id}`, agentName, runInBackground: false });
  call.onSubagentStarted({ agentId: `sub_${id}`, agentName, runInBackground: false });
  call.markForegroundTaskRunning();
  return call;
}

beforeEach(() => {
  chalk.level = 3;
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
});

afterEach(() => {
  for (const screen of screens.splice(0)) screen.stop();
  vi.useRealTimers();
  resetCapabilitiesCache();
  currentTheme.setTerminalBackground(undefined);
  setLocale('en');
});

describe('a group of file reads on the fullscreen renderer', () => {
  it('keeps the row of a file, and a selection in it, while the other files finish', async () => {
    const group = new ReadGroupComponent(undefined);
    const [first, second] = [readCall('r1', 'src/alpha.ts'), readCall('r2', 'src/beta.ts')];
    group.attach('r1', first);
    group.attach('r2', second);
    group.setExpanded(true);
    first.setResult({ tool_call_id: 'r1', output: '1\tone\n2\ttwo\n3\tthree', is_error: false }, { known: false });
    const shown = await show(60, group);
    const row = shown.rowOf('src/alpha.ts');
    expect(shown.rows()[row]).toBe('  ├─ src/alpha.ts · 3 lines');
    const block = blockWith(group[DOM_ELEMENT](), 'src/alpha.ts');

    await shown.select([5, row], [16, row]);
    expect(shown.highlighted(row)).toBe('src/alpha.ts');

    second.setResult({ tool_call_id: 'r2', output: '1\tonly line', is_error: false }, { known: false });
    await shown.draw();
    expect(shown.rows().slice(row - 1, row + 2)).toEqual([
      '● Read 2 files · 4 lines',
      '  ├─ src/alpha.ts · 3 lines',
      '  └─ src/beta.ts · 1 line',
    ]);
    expect(blockWith(group[DOM_ELEMENT](), 'src/alpha.ts')).toBe(block);
    expect(shown.highlighted(row)).toBe('src/alpha.ts');
  });

  it('cuts the line count of its header, then its title, with … and keeps the failures in view, at the width it is laid out at', () => {
    const group = new ReadGroupComponent(undefined);
    const ok = readCall('ok', 'src/very/deeply/nested/directory/alpha-component.ts');
    const bad = readCall('bad', 'src/very/deeply/nested/directory/missing.ts');
    ok.setResult(
      { tool_call_id: 'ok', output: Array.from({ length: 120 }, (_, i) => `${String(i + 1)}\tline`).join('\n'), is_error: false },
      { known: false },
    );
    bad.setResult({ tool_call_id: 'bad', output: 'ENOENT: no such file or directory', is_error: true }, { known: false });
    group.attach('ok', ok);
    group.attach('bad', bad);

    expect(openMessage(group, 'fullscreen', 120)()).toEqual(['● Read 2 files · 120 lines · 1 failed']);
    expect(openMessage(group, 'fullscreen', 30)()).toEqual(['● Read 2 files · 1… · 1 failed']);
    expect(openMessage(group, 'fullscreen', 26)()).toEqual(['● Read 2 files… · 1 failed']);
    expect(openMessage(group, 'fullscreen', 24)()).toEqual(['● Read 2 fil… · 1 failed']);
    expect(openMessage(group, 'fullscreen', 16)()).toEqual(['● Re… · 1 failed']);
    expect(openMessage(group, 'fullscreen', 13)()).toEqual(['●  · 1 failed']);
    const widths = Array.from({ length: 27 }, (_, index) => 14 + index).filter((width) => width !== 25);
    for (const width of widths) {
      expect(openMessage(group, 'fullscreen', width)()).toEqual(openMessage(group, 'regular', width)());
    }
    expect(openMessage(group, 'regular', 25)()).toEqual(['● Read 2 files · 1 failed']);
    expect(openMessage(group, 'fullscreen', 25)()).toEqual(['● Read 2 file… · 1 failed']);
  });

  it('cuts the title of files it is still reading with …, as the header drawn as lines does', () => {
    const group = new ReadGroupComponent(undefined);
    group.attach('r1', readCall('r1', 'src/alpha.ts'));
    group.attach('r2', readCall('r2', 'src/beta.ts'));

    expect(openMessage(group, 'fullscreen', 12)()).toEqual(['● Reading 2…']);
    expect(openMessage(group, 'regular', 12)()).toEqual(['● Reading 2…']);
  });

  it('lights its whole header row under the pointer once there are files to show', async () => {
    const group = new ReadGroupComponent(undefined);
    group.attach('r1', readCall('r1', 'src/alpha.ts'));
    const shown = await show(60, new HoverSwatch(), group);
    const hovered = shown.background([0, shown.rowOf('hovered swatch')]);
    const header = shown.rowOf('Reading 1 files…');
    const unlit = shown.background([40, header]);

    await shown.pointer(35, 'M', [4, header]);
    expect(shown.background([0, header])).toBe(hovered);
    expect(shown.background([40, header])).toBe(hovered);
    expect(shown.background([59, header])).toBe(hovered);

    await shown.pointer(35, 'M', [4, header + 3]);
    expect(shown.background([40, header])).toBe(unlit);
  });

  it('keeps its header row lit while the pointer moves between its marker and its title', async () => {
    const group = new ReadGroupComponent(undefined);
    group.attach('r1', readCall('r1', 'src/alpha.ts'));
    const shown = await show(60, new HoverSwatch(), group);
    const hovered = shown.background([0, shown.rowOf('hovered swatch')]);
    const header = shown.rowOf('Reading 1 files…');
    expect(shown.rows()[header]).toBe('● Reading 1 files…');

    for (const x of [0, 4, 1, 4, 0]) {
      await shown.pointer(35, 'M', [x, header]);
      expect([0, 4, 59].map((at) => shown.background([at, header])), `pointer at column ${String(x)}`).toEqual([
        hovered,
        hovered,
        hovered,
      ]);
    }
  });
});

describe('a tool card on the fullscreen renderer', () => {
  it('keeps its header row lit while the pointer moves between its marker and its title', async () => {
    const card = new ToolCallComponent(
      { id: 'b1', name: 'Bash', args: { command: 'echo alpha\necho beta' } },
      { tool_call_id: 'b1', output: 'alpha\nbeta', is_error: false },
      undefined,
      '/work',
    );
    const shown = await show(60, new HoverSwatch(), card);
    const hovered = shown.background([0, shown.rowOf('hovered swatch')]);
    const header = shown.rowOf('Ran a command');
    expect(shown.rows()[header]?.startsWith('● Ran a command')).toBe(true);

    for (const x of [0, 4, 1, 4, 0]) {
      await shown.pointer(35, 'M', [x, header]);
      expect([0, 4].map((at) => shown.background([at, header])), `pointer at column ${String(x)}`).toEqual([
        hovered,
        hovered,
      ]);
    }
  });
});

describe('a group of sub agents on the fullscreen renderer', () => {
  it('keeps the rows of its agents, and a selection in one, while they report progress', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const ui = stubTui();
    const group = new AgentGroupComponent(ui);
    const explore = agentCall('a', 'inspect', 'explore', ui);
    const coder = agentCall('b', 'write tests', 'coder', ui);
    group.attach('a', explore);
    group.attach('b', coder);
    const shown = await show(70, group);
    const row = shown.rowOf('explore · inspect');
    expect(shown.rows()[row]).toBe('  ├─ explore · inspect · 0 tools · 0s · Running');
    const block = blockWith(group[DOM_ELEMENT](), 'explore');

    await shown.select([5, row], [21, row]);
    expect(shown.highlighted(row)).toBe('explore · inspect');

    coder.onSubagentFailed({ error: 'Model overloaded' });
    await shown.draw();
    expect(shown.rows().slice(row - 1, row + 4)).toEqual([
      '● Running 2 agents (1 failed, 1 running) · 0s',
      '  ├─ explore · inspect · 0 tools · 0s · Running',
      '  │      Still working…',
      '  └─ coder · write tests · 0 tools · 0s · ✗ Failed',
      '         Error: Model overloaded',
    ]);
    expect(blockWith(group[DOM_ELEMENT](), 'explore')).toBe(block);
    expect(shown.highlighted(row)).toBe('explore · inspect');
    group.dispose();
    explore.dispose();
    coder.dispose();
  });
});

describe('a command the user runs with ! on the fullscreen renderer', () => {
  it('keeps what it has printed, and a selection in it, while more output arrives', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const run = new ShellRunComponent(() => {});
    run.setExpanded(true);
    run.appendOutput('built a.js\nbuilt b.js\n');
    const shown = await show(60, run);
    const row = shown.rowOf('built a.js');
    const block = blockWith(run[DOM_ELEMENT](), 'built a.js');

    await shown.select([2, row], [11, row]);
    expect(shown.highlighted(row)).toBe('built a.js');

    run.appendOutput('built c.js\n');
    vi.advanceTimersByTime(1000);
    await shown.draw();
    expect(shown.rows().slice(row, row + 5)).toEqual([
      '  built a.js',
      '  built b.js',
      '  built c.js',
      '  (1s)',
      '  (ctrl+b to run in background)',
    ]);
    expect(blockWith(run[DOM_ELEMENT](), 'built a.js')).toBe(block);
    expect(shown.highlighted(row)).toBe('built a.js');
    run.dispose();
  });

  it('keeps a selection in its last lines while they only grow, and drops it once they scroll, rather than light other lines', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const run = new ShellRunComponent(() => {});
    run.appendOutput('line 1\nline 2\n');
    const shown = await show(60, run);
    const row = shown.rowOf('line 2');
    const lit = (): string[] => shown.rows().map((_, y) => shown.highlighted(y)).filter((text) => text !== '');

    await shown.select([2, row], [7, row]);
    expect(lit()).toEqual(['line 2']);

    run.appendOutput('line 3\nline 4\nline 5\n');
    vi.advanceTimersByTime(1000);
    await shown.draw();
    expect(shown.rowOf('line 2')).toBe(row);
    expect(lit()).toEqual(['line 2']);

    run.appendOutput('line 6\n');
    vi.advanceTimersByTime(1000);
    await shown.draw();
    expect(shown.rows().slice(row - 1, row + 5)).toEqual([
      '  line 2',
      '  line 3',
      '  line 4',
      '  line 5',
      '  line 6',
      '  +1 lines (2s)',
    ]);
    expect(lit()).toEqual([]);
    run.dispose();
  });

  it('keeps the light on the row with its time under the pointer as the seconds go by', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const run = new ShellRunComponent(() => {});
    run.appendOutput(`${Array.from({ length: 7 }, (_, index) => `line ${String(index + 1)}`).join('\n')}\n`);
    const shown = await show(60, new HoverSwatch(), run);
    const hovered = shown.background([0, shown.rowOf('hovered swatch')]);
    const timing = shown.rowOf('+2 lines (0s)');

    await shown.pointer(35, 'M', [4, timing]);
    expect(shown.background([0, timing])).toBe(hovered);
    expect(shown.background([30, timing])).toBe(hovered);

    vi.advanceTimersByTime(1000);
    await shown.draw();
    expect(shown.rows()[timing]).toBe('  +2 lines (1s)');
    expect(shown.background([30, timing])).toBe(hovered);
    run.dispose();
  });

  it('cuts a long finished line at the width the screen gives it, without being told that width', async () => {
    const longLine = Array.from({ length: 60 }, (_, index) => `word${String(index)}`).join(' ');
    const narrow = new ShellRunComponent(() => {});
    const narrowScreen = await show(30, narrow);
    narrow.finish(longLine, '', false);
    await narrowScreen.draw();
    expect(narrowScreen.rows().join('\n')).not.toContain('word59');
    expect(narrowScreen.rowOf('more lines')).toBeGreaterThan(0);
    expect(narrow.hasHiddenContent()).toBe(true);

    const wide = new ShellRunComponent(() => {});
    const wideScreen = await show(150, wide);
    wide.finish(longLine, '', false);
    await wideScreen.draw();
    expect(wideScreen.rows().join('\n')).toContain('word59');
    expect(wide.hasHiddenContent()).toBe(false);
  });
});

describe('cards on screen while the language changes', () => {
  function cards(): Component[] {
    const run = new ShellRunComponent(() => {});
    run.appendOutput('built a.js');
    const summary = new StepSummaryComponent();
    summary.addCounts(2, 3);
    const chart = new AssistantMessageComponent();
    chart.updateContent('```mermaid\ngantt\n  title Plan\n```');
    const reads = new ReadGroupComponent(undefined);
    for (const id of ['read-a', 'read-b']) reads.attach(id, readCall(id, `${id}.ts`));
    const agents = new AgentGroupComponent(stubTui());
    for (const id of ['agent-a', 'agent-b'])
      agents.attach(id, agentCall(id, 'Review', 'explore', stubTui()));
    const swarm = new AgentSwarmProgressComponent({ description: 'Review' });
    swarm.updateArgs({ description: 'Review', items: ['a.ts', 'b.ts'] });
    swarm.registerSubagent({ agentId: 'swarm-a', swarmIndex: 1 });
    swarm.markCancelled('swarm-a');
    return [
      new CronMessageComponent('Check CI', { jobId: 'job-1', recurring: false }),
      run,
      summary,
      chart,
      reads,
      agents,
      swarm,
      new ToolCallComponent(
        { id: 'grep', name: 'Grep', args: { pattern: 'needle' } },
        { tool_call_id: 'grep', output: 'a.ts\nb.ts', is_error: false },
      ),
      new ThinkingComponent('First idea', true, 'live'),
    ];
  }

  it.each([
    { drawnAs: 'elements', wrap: (card: Component): Component => card },
    { drawnAs: 'lines', wrap: asLines },
  ])('read as if they were created in the new language, drawn as $drawnAs', async ({ wrap }) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const group = async (screen: Screen): Promise<void> => {
      screen.state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'ungrouped',
      });
      screen.state.ui.requestRender();
      await settle(screen);
    };
    await withMessages(
      cards().map(wrap),
      async (screen) => {
        await group(screen);
        setLocale('zh');
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender();
        await settle(screen);
        await withMessages(
          cards().map(wrap),
          async (fresh) => {
            await group(fresh);
            expect(textRows(screen)).toEqual(textRows(fresh));
          },
          { height: 60 },
        );
      },
      { height: 60 },
    );
  });
});
