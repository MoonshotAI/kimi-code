import { sep } from 'node:path';

import {
  resetCapabilitiesCache,
  setCapabilities,
  Text,
  TuiAltScreen,
  TuiDomScreen,
  type Terminal,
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

import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';
import { currentTheme } from '#/tui/theme';
import { mountFooter } from '#/tui/tui-state';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { openUrl } from '#/utils/open-url';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'native' as const),
}));
vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

const WIDTH = 120;
const HEIGHT = 24;
const HOME = '/home/tester';
const WORK_DIR = `${HOME}/src/acme/kimi-code/apps/cli`;
const SHOWN_DIR = '…/kimi-code/apps/cli';
const BRANCH = 'feat/copy-on-click';
const BADGE = `${BRANCH} [+5 -1 ↑2]`;
const PULL_REQUEST = { number: 42, url: 'https://github.com/acme/kimi-code/pull/42', state: 'open' } as const;
const WORKTREE = { root: `${HOME}/.kimi-code/worktrees/kimi-code/fix-footer`, name: 'fix-footer', repoRoot: `${HOME}/src/acme/kimi-code` };
const WORKTREE_DIR = `${WORKTREE.root}/apps/cli`;
const SHOWN_WORKTREE = `worktree ${WORKTREE.name}${sep}apps${sep}cli`;
const ERROR_MESSAGE = [
  'Rate limit reached for requests per minute on this organization.',
  `Request id: req_${'7'.repeat(24)}; retry after the window resets, or lower the request rate to stay inside the plan limits.`,
].join('\n');
const NEXT_ERROR_MESSAGE = [
  'Rate limit reached again for requests per minute on this organization.',
  `Request id: req_${'8'.repeat(24)}; wait for the window to reset, or lower the request rate to stay inside the plan limits.`,
].join('\n');
const STYLED_ERROR_MESSAGE =
  '\u001B[1mRate limit reached\u001B[22m for requests per minute on this organization; \u001B[33mretry after the window resets\u001B[39m, or lower the request rate.';
const UNLIT = '0:-1';

interface Driver {
  readonly state: TUIState;
  readonly sessionEventHandler: {
    handleEvent(event: Record<string, unknown>, sendQueued: () => void): void;
    clearStepRetryAttemptTimer(): void;
  };
  session: { cancel(): Promise<void> } | undefined;
  beginSessionRequest(): void;
}

interface Screen {
  readonly driver: Driver;
  readonly vt: VirtualTerminal;
  readonly git: { additions: number };
}

type Cell = readonly [x: number, y: number];

interface ShowOptions {
  readonly workDir?: string;
  readonly worktree?: KimiTUIStartupInput['worktree'];
  readonly branch?: string;
}

interface Looks {
  readonly hovered: string;
  readonly pressed: string;
}

class Swatches implements DomComponent {
  private readonly box = new Box();

  constructor() {
    for (const [label, alpha] of [
      ['hovered swatch', 0.08],
      ['pressed swatch', 0.14],
    ] as const) {
      const block = new TextBlock(label);
      block.style.backgroundColor = withAlpha(themeColor('text'), alpha);
      this.box.append(block);
    }
  }

  [DOM_ELEMENT](): Box {
    return this.box;
  }

  render(width: number): string[] {
    return renderElementToAnsiLines(this.box, width);
  }

  invalidate(): void {}
}

function startupInput(tuiDom: boolean, workDir: string, worktree?: KimiTUIStartupInput['worktree']): KimiTUIStartupInput {
  return {
    ...(worktree === undefined ? {} : { worktree }),
    cliOptions: {
      session: undefined,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: undefined,
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      tuiMode: 'fullscreen',
    },
    tuiDom,
    version: '0.0.0-test',
    workDir,
  };
}

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

function screenRows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row).trimEnd());
}

async function until(vt: VirtualTerminal, shown: (rows: readonly string[]) => boolean): Promise<void> {
  for (let frame = 0; frame < 50 && !shown(screenRows(vt)); frame++) await vt.waitForRender();
  if (!shown(screenRows(vt))) throw new Error(`the screen never showed what was expected:\n${screenRows(vt).join('\n')}`);
}

function cellOf(vt: VirtualTerminal, text: string, offset = 0, from: 'top' | 'bottom' = 'bottom'): Cell {
  const rows = screenRows(vt);
  const y = from === 'top' ? rows.findIndex((row) => row.includes(text)) : rows.findLastIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no ${JSON.stringify(text)} on the screen:\n${rows.join('\n')}`);
  return [rows[y]!.indexOf(text) + offset, y];
}

function mouse(button: number, [x, y]: Cell, end: 'M' | 'm' = 'M'): string {
  return `\u001B[<${String(button)};${String(x + 1)};${String(y + 1)}${end}`;
}

async function click(vt: VirtualTerminal, cell: Cell): Promise<void> {
  vt.sendInput(mouse(0, cell));
  vt.sendInput(mouse(0, cell, 'm'));
  await vt.waitForRender();
}

async function drag(vt: VirtualTerminal, from: Cell, to: Cell): Promise<void> {
  vt.sendInput(mouse(0, from));
  vt.sendInput(mouse(32, to));
  vt.sendInput(mouse(0, to, 'm'));
  await vt.waitForRender();
}

async function pointAt(vt: VirtualTerminal, cell: Cell): Promise<void> {
  vt.sendInput(mouse(35, cell));
  await vt.waitForRender();
}

async function press(vt: VirtualTerminal, cell: Cell, end: 'M' | 'm' = 'M'): Promise<void> {
  vt.sendInput(mouse(0, cell, end));
  await vt.waitForRender();
}

function backgroundAt(vt: VirtualTerminal, [x, y]: Cell): string {
  const cell = vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

function backgroundsOf(vt: VirtualTerminal, [x, y]: Cell, width: number): string[] {
  return Array.from({ length: width }, (_, offset) => backgroundAt(vt, [x + offset, y]));
}

function rowLitBetween(width: number, start: number, end: number, look: string): string[] {
  return Array.from({ length: width }, (_, x) => (x >= start && x < end ? look : UNLIT));
}

function errorRows(vt: VirtualTerminal): { readonly y: number; readonly start: number; readonly end: number }[] {
  const rows = screenRows(vt);
  const top = rows.findIndex((row) => row.includes('429 · '));
  const start = rows[top]!.indexOf('429 · ');
  const shown = [];
  for (let y = top; rows[y]!.length > start && rows[y]!.slice(0, start).trim() === ''; y++) {
    shown.push({ y, start, end: rows[y]!.length });
  }
  return shown;
}

async function shapeAt(vt: VirtualTerminal, cell: Cell): Promise<string> {
  await pointAt(vt, cell);
  const shapes = vi
    .mocked(vt.write)
    .mock.calls.flatMap(([data]) => [...data.matchAll(/\u001B\]22;([a-z-]*)\u001B\\/g)].map((match) => match[1]!));
  return shapes.at(-1) ?? 'none';
}

async function reportDarkBackground({ driver, vt }: Screen): Promise<Looks> {
  currentTheme.setTerminalBackground('#1E1E1E');
  vt.sendInput('\u001B]11;rgb:1e1e/1e1e/1e1e\u0007');
  vt.sendInput('\u001B[?1;2c');
  driver.state.transcriptContainer.addChild(new Swatches());
  driver.state.ui.requestRender();
  await until(vt, (rows) => rows.some((row) => row.includes('pressed swatch')));
  await vt.waitForRender();
  const looks = {
    hovered: backgroundAt(vt, cellOf(vt, 'hovered swatch', 0, 'top')),
    pressed: backgroundAt(vt, cellOf(vt, 'pressed swatch', 0, 'top')),
  };
  expect(new Set([UNLIT, looks.hovered, looks.pressed]).size).toBe(3);
  return looks;
}

function copied(): string[] {
  return vi.mocked(copyTextToClipboard).mock.calls.map(([text]) => text);
}

function highlighted(vt: VirtualTerminal): string {
  const rows: string[] = [];
  for (let y = 0; y < vt.rows; y++) {
    let text = '';
    for (let x = 0; x < vt.columns; x++) {
      const cell = vt.getCell(x, y);
      if (cell.inverse) text += cell.chars;
    }
    if (text.trim() !== '') rows.push(text.trim());
  }
  return rows.join('\n');
}

async function expectCopiedWithNotice(vt: VirtualTerminal, text: string): Promise<void> {
  expect(copied()).toEqual([text]);
  await until(vt, (rows) => rows[0]!.endsWith('Copied!'));
}

async function show(
  tuiDom: boolean,
  { workDir = WORK_DIR, worktree, branch = BRANCH }: ShowOptions = {},
): Promise<Screen> {
  vi.stubEnv('HOME', HOME);
  const driver = new KimiTUI(
    { onConfigSectionChanged: () => () => {}, onConfigDiagnosticsChanged: () => () => {} } as never,
    startupInput(tuiDom, workDir, worktree),
  ) as unknown as Driver;
  const { state } = driver;
  vi.spyOn(state.terminal, 'setProgress').mockImplementation(() => {});
  const git = { additions: 5 };
  state.footer.setGitBinding(() => ({
    key: 'repo',
    source: {
      status: async () => ({ branch, dirty: true, ahead: 2, behind: 0, additions: git.additions, deletions: 1 }),
      pullRequest: async () => PULL_REQUEST,
    },
  }));
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  state.transcriptContainer.addChild(new Text('transcript line one', 0, 0));
  state.ui.setFocus(state.editor);
  state.ui.start();
  await until(vt, (rows) => rows.some((row) => row.includes(branch === '' ? 'detached [' : '[PR#42]')));
  return { driver, vt, git };
}

function emitTurnEvents({ driver }: Screen, ...events: Record<string, unknown>[]): void {
  for (const event of events) {
    driver.sessionEventHandler.handleEvent({ agentId: 'main', sessionId: 'ses-1', turnId: 1, ...event }, () => {});
  }
  driver.state.ui.requestRender();
}

function emitRetry(screen: Screen, nextAttempt: number, errorMessage: string): void {
  emitTurnEvents(screen, {
    type: 'turn.step.retrying',
    step: 1,
    failedAttempt: nextAttempt - 1,
    nextAttempt,
    maxAttempts: 6,
    delayMs: 30_000,
    errorName: 'RateLimitError',
    errorMessage,
    statusCode: 429,
  });
}

async function retry(screen: Screen, errorMessage = ERROR_MESSAGE): Promise<void> {
  screen.driver.beginSessionRequest();
  emitRetry(screen, 2, errorMessage);
  await until(screen.vt, (rows) => rows.some((row) => row.includes('429 · Rate limit reached')));
}

async function retryAgain(screen: Screen, errorMessage: string): Promise<void> {
  emitRetry(screen, 3, errorMessage);
  await until(screen.vt, (rows) => rows.some((row) => row.includes('Retrying (3/6)')));
}

function targetsOf({ state }: Driver, type: 'pointermove' | 'pointerdown' | 'click'): Element[] {
  const targets: Element[] = [];
  (state.ui as TuiDomScreen).document.root.addEventListener(type, (event) => targets.push(event.target), {
    capture: true,
  });
  return targets;
}

function ancestry(element: Element): Element[] {
  const chain: Element[] = [];
  for (let at: Element | null = element; at !== null; at = at.parentElement) chain.push(at);
  return chain;
}

function sameAs(element: Element | undefined, before: Element | undefined): string {
  if (element === before) return 'the same';
  return element === undefined ? 'nothing' : `another ${element.constructor.name}`;
}

function stop({ driver }: Screen): void {
  driver.sessionEventHandler.clearStepRetryAttemptTimer();
  driver.state.ui.stop();
}

afterEach(() => {
  vi.mocked(copyTextToClipboard).mockClear();
  vi.mocked(openUrl).mockClear();
  vi.unstubAllEnvs();
});

describe('click to copy on the DOM host', () => {
  it.each([
    ['a path cut to its last folders', WORK_DIR, SHOWN_DIR],
    ['a path under the home folder', `${HOME}/projects`, '~/projects'],
  ])('copies the whole absolute path when the footer shows %s', async (_name, workDir, shown) => {
    const screen = await show(true, { workDir });
    try {
      expect(screenRows(screen.vt).some((row) => row.includes(`${shown}  ${BRANCH}`))).toBe(true);
      await click(screen.vt, cellOf(screen.vt, shown, 2));
      await expectCopiedWithNotice(screen.vt, workDir);
    } finally {
      stop(screen);
    }
  });

  it('copies the whole absolute path from a click on any part of a worktree name and folder', async () => {
    const workDir = WORKTREE_DIR;
    const shown = SHOWN_WORKTREE;
    const screen = await show(true, { workDir, worktree: WORKTREE });
    try {
      expect(screenRows(screen.vt).some((row) => row.includes(`${shown}  ${BRANCH}`))).toBe(true);
      await click(screen.vt, cellOf(screen.vt, shown, 2));
      await click(screen.vt, cellOf(screen.vt, shown, shown.indexOf(WORKTREE.name) + 3));
      await click(screen.vt, cellOf(screen.vt, shown, shown.indexOf('apps') + 1));
      expect(copied()).toEqual([workDir, workDir, workDir]);
      await until(screen.vt, (rows) => rows[0]!.endsWith('Copied!'));
    } finally {
      stop(screen);
    }
  });

  it.each([
    ['the start of the branch name', 0],
    ['the end of the branch name', BRANCH.length - 1],
    ['the ahead count', BADGE.indexOf('↑')],
  ])('copies only the branch name from a click on %s', async (_name, offset) => {
    const screen = await show(true);
    try {
      expect(screenRows(screen.vt).some((row) => row.includes(`${BADGE} [PR#42]`))).toBe(true);
      await click(screen.vt, cellOf(screen.vt, BADGE, offset));
      await expectCopiedWithNotice(screen.vt, BRANCH);
    } finally {
      stop(screen);
    }
  });

  it.each([
    ['path', SHOWN_DIR, WORK_DIR],
    ['branch', BRANCH, BRANCH],
  ])('copies the %s from a click during which the footer shows a new git status', async (_name, shown, text) => {
    const screen = await show(true);
    try {
      const { driver, vt, git } = screen;
      const cell = cellOf(vt, shown, 2);
      await press(vt, cell);
      git.additions = 6;
      driver.state.footer.refreshGitStatus();
      await until(vt, (rows) => rows.some((row) => row.includes(`${SHOWN_DIR}  ${BRANCH} [+6 -1 ↑2]`)));
      await press(vt, cell, 'm');
      await expectCopiedWithNotice(vt, text);
    } finally {
      stop(screen);
    }
  });

  it('copies nothing from a click elsewhere in the footer', async () => {
    const screen = await show(true);
    try {
      const path = cellOf(screen.vt, SHOWN_DIR);
      await click(screen.vt, [path[0] - 1, path[1]]);
      await click(screen.vt, [path[0] + SHOWN_DIR.length, path[1]]);
      await click(screen.vt, cellOf(screen.vt, ' [PR#42]'));
      await click(screen.vt, cellOf(screen.vt, '[PR#42]', 3));
      await click(screen.vt, cellOf(screen.vt, 'context:', 2));
      expect(vi.mocked(openUrl)).toHaveBeenCalledWith(PULL_REQUEST.url);
      expect(copied()).toEqual([]);
    } finally {
      stop(screen);
    }
  });

  it('selects and copies nothing from a drag that leaves the path or the branch', async () => {
    const screen = await show(true);
    try {
      const transcript = cellOf(screen.vt, 'transcript line one', 4, 'top');
      await drag(screen.vt, cellOf(screen.vt, SHOWN_DIR, 2), transcript);
      await drag(screen.vt, cellOf(screen.vt, BRANCH, 2), transcript);
      await drag(screen.vt, cellOf(screen.vt, SHOWN_DIR, 2), cellOf(screen.vt, BRANCH, 2));
      expect(highlighted(screen.vt)).toBe('');
      expect(copied()).toEqual([]);
      await drag(
        screen.vt,
        cellOf(screen.vt, 'transcript line one', 11, 'top'),
        cellOf(screen.vt, 'transcript line one', 18, 'top'),
      );
      expect(highlighted(screen.vt)).toBe('line one');
      expect(copied()).toEqual(['line one']);
    } finally {
      stop(screen);
    }
  });

  it('copies the whole error from a click on the retry detail, while the line shows it cut', async () => {
    const screen = await show(true);
    try {
      await retry(screen);
      const rows = screenRows(screen.vt);
      expect(rows.some((row) => row.includes('Retrying (2/6) · RateLimitError · in 30s'))).toBe(true);
      expect(rows.join('\n')).not.toContain('plan limits.');
      await click(screen.vt, cellOf(screen.vt, '429 · Rate limit reached', 8));
      await expectCopiedWithNotice(screen.vt, `429 · RateLimitError · ${ERROR_MESSAGE}`);
    } finally {
      stop(screen);
    }
  });

  it('copies the path from a drag that stays on it, as a click would, and selects nothing', async () => {
    const screen = await show(true);
    try {
      await drag(screen.vt, cellOf(screen.vt, SHOWN_DIR, 1), cellOf(screen.vt, SHOWN_DIR, SHOWN_DIR.length - 2));
      expect(highlighted(screen.vt)).toBe('');
      await expectCopiedWithNotice(screen.vt, WORK_DIR);
    } finally {
      stop(screen);
    }
  });

  it('copies the whole error from a drag that stays on the retry detail, as a click would, and selects nothing', async () => {
    const screen = await show(true);
    try {
      await retry(screen);
      const detail = cellOf(screen.vt, '429 · Rate limit reached', 2);
      await drag(screen.vt, detail, [detail[0] + 16, detail[1]]);
      expect(highlighted(screen.vt)).toBe('');
      await expectCopiedWithNotice(screen.vt, `429 · RateLimitError · ${ERROR_MESSAGE}`);
    } finally {
      stop(screen);
    }
  });

  it('selects and copies nothing from a drag that leaves the retry detail', async () => {
    const screen = await show(true);
    try {
      await retry(screen);
      await drag(
        screen.vt,
        cellOf(screen.vt, '429 · Rate limit reached', 8),
        cellOf(screen.vt, 'transcript line one', 4, 'top'),
      );
      expect(highlighted(screen.vt)).toBe('');
      expect(copied()).toEqual([]);
    } finally {
      stop(screen);
    }
  });
});

describe('footer and activity pane elements across updates on the DOM host', () => {
  it('keeps the Spans under the footer path and branch while a refresh adds a part before them and changes the badge', async () => {
    const screen = await show(true);
    try {
      const { driver, vt, git } = screen;
      const moves = targetsOf(driver, 'pointermove');
      const under = async (cell: Cell): Promise<Element | undefined> => {
        await pointAt(vt, cell);
        return moves.at(-1);
      };
      const path = await under(cellOf(vt, SHOWN_DIR, 2));
      const branch = await under(cellOf(vt, BRANCH, 2));
      expect([path, branch].map((target) => target instanceof Span && target.textContent)).toEqual([SHOWN_DIR, BADGE]);
      git.additions = 6;
      driver.state.footer.setBackgroundCounts({ bashTasks: 1, agentTasks: 0 });
      driver.state.footer.refreshGitStatus();
      await until(vt, (rows) => rows.some((row) => row.includes(`[1 task running]  ${SHOWN_DIR}  ${BRANCH} [+6 -1 ↑2]`)));
      const after = [await under(cellOf(vt, SHOWN_DIR, 2)), await under(cellOf(vt, BRANCH, 2))];
      expect([sameAs(after[0], path), sameAs(after[1], branch)]).toEqual(['the same', 'the same']);
      expect(branch instanceof Span && branch.textContent).toBe(`${BRANCH} [+6 -1 ↑2]`);
    } finally {
      stop(screen);
    }
  });

  it.each([
    ['path', SHOWN_DIR, WORK_DIR],
    ['branch', BRANCH, BRANCH],
  ])('clicks the Span pressed on the %s when the footer refreshes before the release', async (_name, shown, text) => {
    const screen = await show(true);
    try {
      const { driver, vt, git } = screen;
      const presses = targetsOf(driver, 'pointerdown');
      const clicks = targetsOf(driver, 'click');
      const cell = cellOf(vt, shown, 2);
      await press(vt, cell);
      git.additions = 6;
      driver.state.footer.refreshGitStatus();
      await until(vt, (rows) => rows.some((row) => row.includes(`${SHOWN_DIR}  ${BRANCH} [+6 -1 ↑2]`)));
      await press(vt, cell, 'm');
      await expectCopiedWithNotice(vt, text);
      expect(presses.map((target) => target instanceof Span)).toEqual([true]);
      expect(clicks.map((target) => sameAs(target, presses[0]))).toEqual(['the same']);
    } finally {
      stop(screen);
    }
  });

  it('copies the new error from a click on the retry error during which the next retry starts', async () => {
    const screen = await show(true);
    try {
      const { vt } = screen;
      await retry(screen);
      const cell = cellOf(vt, '429 · Rate limit reached', 8);
      await press(vt, cell);
      await retryAgain(screen, NEXT_ERROR_MESSAGE);
      expect(screenRows(vt)[cell[1]]!.slice(cell[0] - 8)).toMatch(/^429 · Rate limit reached again/);
      await press(vt, cell, 'm');
      await expectCopiedWithNotice(vt, `429 · RateLimitError · ${NEXT_ERROR_MESSAGE}`);
    } finally {
      stop(screen);
    }
  });

  it('keeps the activity pane, its retry label and its retry error the same elements across retry attempts', async () => {
    const screen = await show(true);
    try {
      const { driver, vt } = screen;
      const moves = targetsOf(driver, 'pointermove');
      const under = async (cell: Cell): Promise<Element[]> => {
        await pointAt(vt, cell);
        return ancestry(moves.at(-1)!);
      };
      await retry(screen);
      const label = await under(cellOf(vt, 'Retrying (2/6)', 2));
      const error = await under(cellOf(vt, '429 · Rate limit reached', 8));
      expect(error[0] instanceof Span).toBe(true);
      await retryAgain(screen, NEXT_ERROR_MESSAGE);
      const nextLabel = await under(cellOf(vt, 'Retrying (3/6)', 2));
      const nextError = await under(cellOf(vt, '429 · Rate limit reached again', 8));
      expect(nextLabel.map((element, index) => sameAs(element, label[index]))).toEqual(label.map(() => 'the same'));
      expect(nextError.map((element, index) => sameAs(element, error[index]))).toEqual(error.map(() => 'the same'));
    } finally {
      stop(screen);
    }
  });

  it('removes the activity pane and its retry error once the turn ends, and shows the next retry in new elements', async () => {
    const screen = await show(true);
    try {
      const { driver, vt } = screen;
      const moves = targetsOf(driver, 'pointermove');
      const under = async (cell: Cell): Promise<Element[]> => {
        await pointAt(vt, cell);
        return ancestry(moves.at(-1)!);
      };
      await retry(screen);
      const label = await under(cellOf(vt, 'Retrying (2/6)', 2));
      const error = await under(cellOf(vt, '429 · Rate limit reached', 8));
      const pane = error.find((element) => label.includes(element))!;
      emitTurnEvents(
        screen,
        { type: 'assistant.delta', delta: 'Fine.' },
        { type: 'turn.step.completed', step: 1, finishReason: 'stop' },
        { type: 'turn.ended', reason: 'completed', continuation: 'none' },
      );
      await until(vt, (rows) => !rows.some((row) => row.includes('429 · ')));
      await pointAt(vt, cellOf(vt, 'transcript line one', 4, 'top'));
      expect([error[0]!.isConnected, pane.isConnected]).toEqual([false, false]);

      await retry(screen, NEXT_ERROR_MESSAGE);
      const nextError = await under(cellOf(vt, '429 · Rate limit reached again', 8));
      expect(nextError[0] instanceof Span).toBe(true);
      expect([nextError.includes(error[0]!), nextError.includes(pane)]).toEqual([false, false]);
    } finally {
      stop(screen);
    }
  });
});

describe('pointer looks of what a click copies on the DOM host', () => {
  let chalkLevel = chalk.level;

  beforeEach(() => {
    chalkLevel = chalk.level;
    chalk.level = 3;
    setCapabilities({ images: null, trueColor: true, hyperlinks: false });
  });

  afterEach(() => {
    chalk.level = chalkLevel;
    resetCapabilitiesCache();
    currentTheme.setTerminalBackground(undefined);
  });

  it('lights the whole path, branch badge or pull request link under the pointer, darker while the button is down', async () => {
    const screen = await show(true);
    try {
      const looks = await reportDarkBackground(screen);
      const { vt } = screen;
      expect(vt.getCell(...cellOf(vt, '[PR#42]', 2)).underline).toBe(false);
      for (const text of [SHOWN_DIR, BADGE, '[PR#42]']) {
        const start = cellOf(vt, text);
        const inside: Cell = [start[0] + 2, start[1]];
        await pointAt(vt, inside);
        expect(backgroundsOf(vt, start, text.length)).toEqual(Array(text.length).fill(looks.hovered));
        expect(backgroundAt(vt, [start[0] - 1, start[1]])).toBe(UNLIT);
        expect(backgroundAt(vt, [start[0] + text.length, start[1]])).toBe(UNLIT);
        await press(vt, inside);
        expect(backgroundsOf(vt, start, text.length)).toEqual(Array(text.length).fill(looks.pressed));
        await press(vt, inside, 'm');
        expect(backgroundsOf(vt, start, text.length)).toEqual(Array(text.length).fill(looks.hovered));
      }
      expect(vt.getCell(...cellOf(vt, '[PR#42]', 2)).underline).toBe(true);
      await pointAt(vt, cellOf(vt, 'context:', 2));
      expect(backgroundAt(vt, cellOf(vt, 'context:', 2))).toBe(UNLIT);
      for (const text of [SHOWN_DIR, BADGE, '[PR#42]']) expect(backgroundAt(vt, cellOf(vt, text))).toBe(UNLIT);
      expect(vt.getCell(...cellOf(vt, '[PR#42]', 2)).underline).toBe(false);
      expect(copied()).toEqual([WORK_DIR, BRANCH]);
      expect(vi.mocked(openUrl)).toHaveBeenCalledWith(PULL_REQUEST.url);
    } finally {
      stop(screen);
    }
  });

  it('leaves a detached HEAD unlit and copies nothing from it', async () => {
    const shown = SHOWN_WORKTREE;
    const screen = await show(true, { workDir: WORKTREE_DIR, worktree: WORKTREE, branch: '' });
    try {
      const looks = await reportDarkBackground(screen);
      const { vt } = screen;
      await pointAt(vt, cellOf(vt, shown, 2));
      expect(backgroundAt(vt, cellOf(vt, shown))).toBe(looks.hovered);
      const detached = cellOf(vt, 'detached [+5 -1 ↑2]', 2);
      await pointAt(vt, detached);
      expect(backgroundAt(vt, cellOf(vt, shown))).toBe(UNLIT);
      expect(backgroundAt(vt, detached)).toBe(UNLIT);
      await click(vt, detached);
      expect(backgroundAt(vt, detached)).toBe(UNLIT);
      expect(copied()).toEqual([]);
    } finally {
      stop(screen);
    }
  });

  it.each([
    ['inside the branch', 40, 'feat/copy-on-cl…', BRANCH],
    ['inside the path', 16, '…/kimi-code/a…', WORK_DIR],
  ])('lights the … of a footer cut %s with the rest of that part, and copies the whole of it from a click on the …', async (_name, width, part, text) => {
    const screen = await show(true);
    try {
      const looks = await reportDarkBackground(screen);
      const { vt } = screen;
      vt.resize(width, HEIGHT);
      await until(vt, (rows) => rows.at(-2)!.endsWith(` ${part}`));
      const [x, y] = cellOf(vt, part);
      const ellipsis: Cell = [x + part.length - 1, y];
      await pointAt(vt, ellipsis);
      expect(backgroundsOf(vt, [0, y], width)).toEqual(rowLitBetween(width, x, x + part.length, looks.hovered));
      await press(vt, ellipsis);
      expect(backgroundsOf(vt, [0, y], width)).toEqual(rowLitBetween(width, x, x + part.length, looks.pressed));
      await press(vt, ellipsis, 'm');
      await expectCopiedWithNotice(vt, text);
    } finally {
      stop(screen);
    }
  });

  it('gives the … of a footer cut between two parts to the part before it: the path right after the path, nothing right after the gap', async () => {
    const screen = await show(true);
    try {
      const looks = await reportDarkBackground(screen);
      const { vt } = screen;
      vt.resize(23, HEIGHT);
      await until(vt, (rows) => rows.at(-2) === ` ${SHOWN_DIR}…`);
      const [, y] = cellOf(vt, SHOWN_DIR);
      await pointAt(vt, [SHOWN_DIR.length + 1, y]);
      expect(backgroundsOf(vt, [0, y], 23)).toEqual(rowLitBetween(23, 1, SHOWN_DIR.length + 2, looks.hovered));
      await click(vt, [SHOWN_DIR.length + 1, y]);
      await expectCopiedWithNotice(vt, WORK_DIR);

      vt.resize(25, HEIGHT);
      await until(vt, (rows) => rows.at(-2) === ` ${SHOWN_DIR}  …`);
      await pointAt(vt, [SHOWN_DIR.length + 3, y]);
      expect(backgroundsOf(vt, [0, y], 25)).toEqual(Array(25).fill(UNLIT));
      await click(vt, [SHOWN_DIR.length + 3, y]);
      expect(copied()).toEqual([WORK_DIR]);
    } finally {
      stop(screen);
    }
  });

  it.each([
    ['plain', ERROR_MESSAGE, `429 · RateLimitError · ${ERROR_MESSAGE}`],
    [
      'styled',
      STYLED_ERROR_MESSAGE,
      '429 · RateLimitError · Rate limit reached for requests per minute on this organization; retry after the window resets, or lower the request rate.',
    ],
  ])('lights every cell of a %s retry error on each row it wraps to and no blank cell beside it, and copies it as text from its text only', async (_name, message, copiedText) => {
    const screen = await show(true);
    try {
      const looks = await reportDarkBackground(screen);
      const { vt } = screen;
      await retry(screen, message);
      const rows = errorRows(vt);
      expect(rows.length).toBeGreaterThan(1);
      const shown = (): string[][] => rows.map(({ y }) => backgroundsOf(vt, [0, y], WIDTH));
      const lit = (look: string): string[][] => rows.map(({ start, end }) => rowLitBetween(WIDTH, start, end, look));
      const last = rows.at(-1)!;
      const text: Cell = [last.start + 2, last.y];
      await pointAt(vt, text);
      expect(shown()).toEqual(lit(looks.hovered));
      await press(vt, text);
      expect(shown()).toEqual(lit(looks.pressed));
      await press(vt, text, 'm');
      expect(shown()).toEqual(lit(looks.hovered));
      for (const { y, start, end } of rows) {
        await pointAt(vt, [end + 2, y]);
        expect(shown()).toEqual(lit(UNLIT));
        await click(vt, [end + 2, y]);
        await click(vt, [start - 1, y]);
      }
      expect(copied()).toEqual([copiedText]);
    } finally {
      stop(screen);
    }
  });

  it.each([
    ['hovered', 'the retry succeeded and the turn ended'],
    ['pressed', 'Esc cancelled the turn'],
  ] as const)('shows the next retry error unlit while the pointer is elsewhere, after the last one was %s when %s, and lights it once the pointer is on it', async (look, _how) => {
    const screen = await show(true);
    try {
      const looks = await reportDarkBackground(screen);
      const { driver, vt } = screen;
      await retry(screen);
      const cell = cellOf(vt, '429 · Rate limit reached', 8);
      await pointAt(vt, cell);
      if (look === 'pressed') await press(vt, cell);
      expect(backgroundAt(vt, cell)).toBe(looks[look]);
      const cancel = vi.fn(async () => {});
      if (look === 'hovered') {
        emitTurnEvents(
          screen,
          { type: 'assistant.delta', delta: 'Fine.' },
          { type: 'turn.step.completed', step: 1, finishReason: 'completed' },
          { type: 'turn.ended', reason: 'completed', continuation: 'none' },
        );
      } else {
        driver.session = { cancel };
        vt.sendInput('\u001B');
        await vt.waitForRender();
        driver.session = undefined;
        emitTurnEvents(screen, { type: 'turn.ended', reason: 'cancelled', continuation: 'none' });
      }
      expect(cancel).toHaveBeenCalledTimes(look === 'pressed' ? 1 : 0);
      await until(vt, (rows) => !rows.some((row) => row.includes('429 · ')));
      if (look === 'pressed') await press(vt, cell, 'm');
      await pointAt(vt, cellOf(vt, 'transcript line one', 4, 'top'));

      await retry(screen, NEXT_ERROR_MESSAGE);
      const rows = errorRows(vt);
      const shown = (): string[][] => rows.map(({ y }) => backgroundsOf(vt, [0, y], WIDTH));
      const lit = (shade: string): string[][] => rows.map(({ start, end }) => rowLitBetween(WIDTH, start, end, shade));
      expect(shown()).toEqual(lit(UNLIT));
      await pointAt(vt, cellOf(vt, '429 · Rate limit reached again', 8));
      expect(shown()).toEqual(lit(looks.hovered));
      expect(copied()).toEqual([]);
    } finally {
      stop(screen);
    }
  });
});

describe('pointer shapes of what a click copies on the DOM host', () => {
  beforeEach(() => {
    for (const name of ['TMUX', 'ZELLIJ', 'STY']) vi.stubEnv(name, undefined);
    vi.stubEnv('TERM', 'xterm-256color');
  });

  it('shows the hand over the footer path, branch and pull request link, and the arrow over the rest of the footer', async () => {
    const screen = await show(true);
    try {
      const { vt } = screen;
      vi.spyOn(vt, 'write');
      const [x, y] = cellOf(vt, SHOWN_DIR);
      const shapes = [];
      for (const cell of [
        cellOf(vt, SHOWN_DIR, 2),
        [x + SHOWN_DIR.length, y] as const,
        cellOf(vt, BRANCH, 2),
        cellOf(vt, BADGE, BADGE.indexOf('↑')),
        cellOf(vt, ' [PR#42]'),
        cellOf(vt, '[PR#42]', 3),
        [WIDTH - 2, y] as const,
        cellOf(vt, 'context:', 2),
      ]) {
        shapes.push(await shapeAt(vt, cell));
      }
      expect(shapes).toEqual(['pointer', 'default', 'pointer', 'pointer', 'default', 'pointer', 'default', 'default']);
    } finally {
      stop(screen);
    }
  });

  it.each([
    ['the branch it cuts', 40, 'feat/copy-on-cl…', 'pointer'],
    ['nothing after the gap it cuts', 25, `${SHOWN_DIR}  …`, 'default'],
  ])('shows over the … of a cut footer the shape of %s', async (_name, width, part, shape) => {
    const screen = await show(true);
    try {
      const { vt } = screen;
      vi.spyOn(vt, 'write');
      vt.resize(width, HEIGHT);
      await until(vt, (rows) => rows.at(-2)!.endsWith(` ${part}`));
      const [x, y] = cellOf(vt, part);
      expect(await shapeAt(vt, [x + part.length - 1, y])).toBe(shape);
    } finally {
      stop(screen);
    }
  });

  it('shows the hand over a worktree path and the arrow over a detached HEAD', async () => {
    const shown = SHOWN_WORKTREE;
    const screen = await show(true, { workDir: WORKTREE_DIR, worktree: WORKTREE, branch: '' });
    try {
      const { vt } = screen;
      vi.spyOn(vt, 'write');
      expect([
        await shapeAt(vt, cellOf(vt, shown, 2)),
        await shapeAt(vt, cellOf(vt, 'detached [+5 -1 ↑2]', 2)),
      ]).toEqual(['pointer', 'default']);
    } finally {
      stop(screen);
    }
  });

  it('shows the hand over the retry error text, and the arrow beside it and over the Retrying label', async () => {
    const screen = await show(true);
    try {
      const { vt } = screen;
      vi.spyOn(vt, 'write');
      await retry(screen);
      const [first] = errorRows(vt);
      expect([
        await shapeAt(vt, [first!.start + 2, first!.y]),
        await shapeAt(vt, [first!.end + 2, first!.y]),
        await shapeAt(vt, cellOf(vt, 'Retrying (2/6)', 2)),
      ]).toEqual(['pointer', 'default', 'default']);
    } finally {
      stop(screen);
    }
  });
});

describe('click to copy on the legacy fullscreen host', () => {
  it.skipIf(TuiAltScreen.prototype instanceof TuiDomScreen)(
    'copies nothing from a click on the path, the branch or the retry detail',
    async () => {
      const screen = await show(false);
      try {
        expect(screen.driver.state.ui).toBeInstanceOf(TuiAltScreen);
        await retry(screen);
        await click(screen.vt, cellOf(screen.vt, SHOWN_DIR, 2));
        await click(screen.vt, cellOf(screen.vt, BRANCH, 2));
        await click(screen.vt, cellOf(screen.vt, '429 · Rate limit reached', 8));
        await screen.vt.waitForRender();
        expect(copied()).toEqual([]);
        expect(screenRows(screen.vt).join('\n')).not.toContain('Copied!');
        await drag(
          screen.vt,
          cellOf(screen.vt, 'transcript line one', 11, 'top'),
          cellOf(screen.vt, 'transcript line one', 14, 'top'),
        );
        expect(copied()).toEqual(['line']);
      } finally {
        stop(screen);
      }
    },
  );
});
