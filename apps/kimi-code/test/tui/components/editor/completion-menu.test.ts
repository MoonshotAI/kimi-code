import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CombinedAutocompleteProvider,
  Text,
  TuiAltScreen,
  TuiDomScreen,
  type AutocompleteProvider,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  FileMentionProvider,
  type MentionFileCandidate,
  type MentionSuggestEvent,
  type SlashAutocompleteCommand,
} from '#/tui/components/editor/file-mention-provider';
import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';

const WIDTH = 60;
const HEIGHT = 20;

const COMMANDS = Array.from({ length: 12 }, (_, index) => ({
  name: `command-${String(index).padStart(2, '0')}`,
  description: `Description of command ${index}`,
}));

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
    wheelScrollLines: 1,
  };
}

async function start(
  tuiDom: boolean,
  provider: AutocompleteProvider = new CombinedAutocompleteProvider(COMMANDS, '/tmp'),
  width = WIDTH,
) {
  const state = createTUIState({
    initialAppState: appState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom,
  });
  const vt = new VirtualTerminal(width, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  for (let line = 0; line < 30; line++) {
    state.transcriptContainer.addChild(new Text(`transcript line ${line}`, 0, 0));
  }
  state.editor.setAutocompleteProvider(provider);
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

function rows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

async function settle(
  vt: VirtualTerminal,
  until: (screen: string[]) => boolean,
): Promise<string[]> {
  for (let attempt = 0; attempt < 50; attempt++) {
    await vt.waitForRender();
    const screen = rows(vt);
    if (until(screen)) return screen;
  }
  throw new Error(`the screen did not settle:\n${rows(vt).join('\n')}`);
}

function type(vt: VirtualTerminal, text: string): void {
  for (const char of text) vt.sendInput(char);
}

function shows(text: string): (screen: readonly string[]) => boolean {
  return (screen) => screen.some((row) => row.includes(text));
}

function move(vt: VirtualTerminal, x: number, y: number): void {
  vt.sendInput(`\u001B[<35;${x + 1};${y + 1}M`);
}

function click(vt: VirtualTerminal, x: number, y: number): void {
  vt.sendInput(`\u001B[<0;${x + 1};${y + 1}M`);
  vt.sendInput(`\u001B[<0;${x + 1};${y + 1}m`);
}

async function startStreaming() {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const files = (extension: string) =>
    Array.from({ length: 20 }, (_, index) => ({
      path: `file-${String(index).padStart(2, '0')}.${extension}`,
      kind: 'file' as const,
    }));
  const provider = new FileMentionProvider(
    [],
    process.cwd(),
    null,
    [],
    () => 'prompt',
    undefined,
    async function* (): AsyncIterable<MentionSuggestEvent> {
      yield { phase: 'preview', items: files('ts') };
      await gate;
      yield { phase: 'final', items: files('tsx') };
    },
  );
  const { state, vt } = await start(true, provider);
  vt.sendInput('@');
  const screen = await settle(vt, shows('file-07.ts'));
  return { state, vt, screen, release };
}

function scrolledDown(screen: readonly string[]): boolean {
  return (
    !screen.some((line) => line.includes('file-00.tsx')) &&
    screen.some((line) => /file-1\d\.tsx/.test(line))
  );
}

function menuRows(screen: readonly string[]): string[] {
  const top = screen.findIndex((row) => row.includes('/command-'));
  const rowsShown: string[] = [];
  for (let row = top; row >= 0 && screen[row]?.includes('/command-'); row++) {
    rowsShown.push(screen[row] ?? '');
  }
  return rowsShown;
}

describe('completion menu on the DOM host', () => {
  it('floats above the editor without moving the transcript or the cursor', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { state, vt } = await start(true);
    const before = rows(vt);
    const cursor = vt.getCursorPosition();

    vt.sendInput('/');
    const screen = await settle(vt, (shown) => shown.some((row) => row.includes('/command-00')));

    const menuTop = screen.findIndex((row) => row.includes('╭'));
    const editorTop = before.findIndex((row) => row.includes('╭'));
    expect(menuTop).toBeLessThan(editorTop);
    expect(screen.slice(0, menuTop)).toEqual(before.slice(0, menuTop));
    expect(screen.slice(editorTop + 2)).toEqual(before.slice(editorTop + 2));
    expect(screen[editorTop - 1]).toMatch(/^ ╰─+╯$/);
    expect(menuRows(screen)).toHaveLength(8);
    expect(menuRows(screen)[0]).toContain('→ /command-00');
    expect(vt.getCursorPosition()).toEqual({ x: cursor.x + 1, y: cursor.y });
    state.ui.stop();
  });

  it('selects the row under the pointer, and inserts a clicked item as Tab does', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    const screen = await settle(vt, (shown) => shown.some((row) => row.includes('/command-00')));
    const third = screen.findIndex((row) => row.includes('/command-02'));
    vt.sendInput(`\u001B[<35;10;${third + 1}M`);
    await settle(vt, (shown) => shown[third]?.includes('→ /command-02') === true);

    click(vt, 10, third);
    await settle(vt, (shown) => !shown.some((row) => row.includes('/command-00')));
    expect(state.editor.getText()).toBe('/command-02 ');
    state.ui.stop();
  });

  it('keeps the view on the selection as the arrow keys move it past the rows shown', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    await settle(vt, (shown) => shown.some((row) => row.includes('/command-00')));
    for (let step = 0; step < 9; step++) vt.sendInput('\u001B[B');
    const screen = await settle(vt, (shown) =>
      shown.some((row) => row.includes('→ /command-09')),
    );
    const shown = menuRows(screen);
    expect(shown[0]).toContain('/command-02');
    expect(shown.at(-1)).toContain('→ /command-09');
    state.ui.stop();
  });

  it('selects a row from the cells beside its text', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    const screen = await settle(vt, shows('/command-00'));
    const third = screen.findIndex((row) => row.includes('/command-02'));
    const left = screen[third]!.indexOf('│') + 1;
    move(vt, left, third);
    await settle(vt, (shown) => shown[third]?.includes('→ /command-02') === true);

    const fifth = third + 2;
    move(vt, screen[fifth]!.lastIndexOf('│') - 3, fifth);
    const after = await settle(vt, (shown) => shown[fifth]?.includes('→ /command-04') === true);
    expect(after.filter((row) => row.includes('→ '))).toHaveLength(1);
    state.ui.stop();
  });

  it('hides while the editor does not have the focus, and shows again when it does', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    await settle(vt, shows('/command-00'));
    state.ui.setFocus(new Text('approval panel', 0, 0));
    state.ui.requestRender();
    await settle(vt, (shown) => !shows('/command-00')(shown));
    expect(state.editor.isShowingAutocomplete()).toBe(true);

    state.ui.setFocus(state.editor);
    state.ui.requestRender();
    await settle(vt, shows('→ /command-00'));
    state.ui.stop();
  });

  it('opens the completions that follow a clicked item, as Tab does', async () => {
    const models = [
      { value: 'kimi-alpha', label: 'kimi-alpha' },
      { value: 'kimi-beta', label: 'kimi-beta' },
    ];
    const provider = new FileMentionProvider(
      [{ name: 'model', description: 'Switch model', getArgumentCompletions: () => models }],
      process.cwd(),
      null,
    );
    const { state, vt } = await start(true, provider);
    type(vt, '/mod');
    const screen = await settle(vt, shows('→ /model'));
    click(vt, 10, screen.findIndex((row) => row.includes('→ /model')));
    await settle(vt, shows('→ kimi-alpha'));
    expect(state.editor.getText()).toBe('/model ');
    state.ui.stop();
  });

  it('shows the entries under an absolute path by their names', async () => {
    const entries = [
      { value: '/tmp/shared/alpha.txt', label: 'alpha.txt' },
      { value: '/tmp/shared/sub/', label: 'sub/' },
    ];
    const provider = new FileMentionProvider(
      [
        {
          name: 'add-dir',
          description: 'Add directory',
          getArgumentCompletions: (prefix) => (prefix.startsWith('/tmp/shared/') ? entries : null),
        },
      ],
      process.cwd(),
      null,
    );
    const { state, vt } = await start(true, provider);
    type(vt, '/add-dir /tmp/shared/');
    const screen = await settle(vt, shows('sub/'));
    expect(screen.some((row) => /│ → alpha\.txt /.test(row))).toBe(true);
    expect(screen.some((row) => /│ {3}sub\/ /.test(row))).toBe(true);
    state.ui.stop();
  });

  it("keeps a skill's source in view in a narrow terminal and cuts its name short", async () => {
    const provider = new FileMentionProvider(
      [
        {
          name: 'skill:review-the-whole-repository',
          description: 'Reviews code',
          isSkill: true,
          skillSource: 'builtin',
        },
      ],
      process.cwd(),
      null,
    );
    const { state, vt } = await start(true, provider, 44);
    vt.sendInput('/');
    const screen = await settle(vt, shows('→ /skill:'));
    const row = screen.find((line) => line.includes('→ /skill:'));
    expect(row).toMatch(/→ \/skill:review-the-\S*… +Built-in +│$/);
    state.ui.stop();
  });

  it('keeps the row the pointer selected when more files stream in', async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const files = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        path: `file-${String(index).padStart(2, '0')}.ts`,
        kind: 'file' as const,
      }));
    const provider = new FileMentionProvider(
      [],
      process.cwd(),
      null,
      [],
      () => 'prompt',
      undefined,
      async function* (): AsyncIterable<MentionSuggestEvent> {
        yield { phase: 'preview', items: files(6) };
        await gate;
        yield { phase: 'final', items: files(8) };
      },
    );
    const { state, vt } = await start(true, provider);
    vt.sendInput('@');
    const screen = await settle(vt, shows('file-05.ts'));
    const fourth = screen.findIndex((row) => row.includes('file-03.ts'));
    move(vt, 10, fourth);
    await settle(vt, shows('→ file-03.ts'));

    release();
    const after = await settle(vt, shows('file-07.ts'));
    expect(after.filter((row) => row.includes('→ '))).toEqual([
      expect.stringContaining('→ file-03.ts'),
    ]);
    state.ui.stop();
  });

  it('keeps the rows the wheel scrolled to when more files stream in', async () => {
    const { state, vt, screen, release } = await startStreaming();
    const row = screen.findIndex((line) => line.includes('file-03.ts'));
    release();
    for (let step = 0; step < 6; step++) vt.sendInput(`\u001B[<65;11;${row + 1}M`);

    expect(scrolledDown(await settle(vt, shows('.tsx')))).toBe(true);
    state.ui.stop();
  });

  it('keeps a wheel over its rows in the menu, and passes one over its border to the transcript', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    const screen = await settle(vt, shows('→ /command-00'));
    const top = screen.findIndex((row) => row.includes('/command-00'));
    vt.sendInput(`\u001B[<64;11;${top + 1}M`);
    move(vt, 10, top + 1);
    const hovered = await settle(vt, shows('→ /command-01'));
    expect(hovered[0]).toBe(screen[0]);

    vt.sendInput(`\u001B[<64;11;${top}M`);
    const scrolled = await settle(vt, (rows) => rows[0] !== screen[0]);
    expect(scrolled).toContainEqual(expect.stringContaining('→ /command-01'));
    state.ui.stop();
  });

  it('keeps the rows the scroll bar was dragged to when more files stream in', async () => {
    const { state, vt, screen, release } = await startStreaming();
    const top = screen.findIndex((line) => line.includes('file-00.ts'));
    const column = screen[top]!.indexOf('┃');
    vt.sendInput(`\u001B[<0;${column + 1};${top + 1}M`);
    vt.sendInput(`\u001B[<32;${column + 1};${top + 8}M`);
    vt.sendInput(`\u001B[<0;${column + 1};${top + 8}m`);
    release();

    expect(scrolledDown(await settle(vt, shows('.tsx')))).toBe(true);
    state.ui.stop();
  });

  it('takes the colors of a theme that changes while it is open', async () => {
    const level = chalk.level;
    chalk.level = 3;
    currentTheme.setPalette(darkColors);
    const { state, vt } = await start(true);
    try {
      vt.sendInput('/');
      const screen = await settle(vt, shows('→ /command-00'));
      const top = screen.findIndex((row) => row.includes('/command-00')) - 1;
      const left = screen[top]!.indexOf('╭');
      const dark = vt.getCell(left, top).fg;

      currentTheme.setPalette(lightColors);
      state.ui.requestRender(true);
      for (let attempt = 0; attempt < 50 && vt.getCell(left, top).fg === dark; attempt++) {
        await vt.waitForRender();
      }
      expect(dark).toBe(Number.parseInt(darkColors.primary.slice(1), 16));
      expect(vt.getCell(left, top).fg).toBe(Number.parseInt(lightColors.primary.slice(1), 16));
    } finally {
      state.ui.stop();
      currentTheme.setPalette(darkColors);
      chalk.level = level;
    }
  });

  it('closes on a click outside it, as Escape does, and leaves the text alone', async () => {
    const { state, vt } = await start(true);
    vt.sendInput('/');
    await settle(vt, (shown) => shown.some((row) => row.includes('/command-00')));
    click(vt, 30, 1);
    await settle(vt, (shown) => !shown.some((row) => row.includes('/command-00')));
    expect(state.editor.getText()).toBe('/');
    expect(state.editor.isShowingAutocomplete()).toBe(false);
    state.ui.stop();
  });

  it('keeps TextArea focus and exact double-width CJK physical cursor coordinates when @ menu opens', async () => {
    const provider = new FileMentionProvider(
      [],
      process.cwd(),
      null,
      [],
      () => 'prompt',
      undefined,
      async function* (): AsyncIterable<MentionSuggestEvent> {
        yield { phase: 'final', items: [{ path: 'readme.md', kind: 'file' as const }] };
      },
    );
    const { state, vt } = await start(true, provider);
    const emptyCursor = vt.getCursorPosition();
    vt.sendInput('中文说明 ');
    await settle(vt, shows('中文说明'));
    expect(vt.getCursorPosition()).toEqual({ x: emptyCursor.x + 9, y: emptyCursor.y });

    vt.sendInput('@');
    await settle(vt, shows('→ readme.md'));
    expect(vt.getCursorPosition()).toEqual({ x: emptyCursor.x + 10, y: emptyCursor.y });
    expect(state.ui.getFocusedComponent()).toBe(state.editor);
    state.ui.stop();
  });
});

describe('completion of folders and references in the composer', () => {
  const ENTER = '\r';
  let workDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'kimi-completion-'));
    await mkdir(join(workDir, 'outer', 'inner'), { recursive: true });
    await writeFile(join(workDir, 'outer', 'inner', 'leaf.md'), '');
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  function provider(inputMode: () => 'prompt' | 'bash'): FileMentionProvider {
    const folders: Record<string, MentionFileCandidate> = {
      '': { path: 'outer', kind: 'directory' },
      'outer/': { path: 'outer/inner', kind: 'directory' },
      'outer/inner/': { path: 'outer/inner/leaf.md', kind: 'file' },
    };
    const addDir: SlashAutocompleteCommand = {
      name: 'add-dir',
      description: 'Add directory',
      getArgumentCompletions: (prefix) =>
        ['/shared/outer/', '/shared/outer/inner/']
          .filter((path) => path.startsWith(prefix) && path !== prefix)
          .slice(0, 1)
          .map((path) => ({ value: path, label: `${path.split('/').at(-2)}/` })),
    };
    return new FileMentionProvider(
      [addDir],
      workDir,
      null,
      [],
      inputMode,
      undefined,
      async function* (query): AsyncIterable<MentionSuggestEvent> {
        const item = folders[query];
        yield { phase: 'final', items: item === undefined ? [] : [item] };
      },
    );
  }

  async function startInFolder() {
    const started: Awaited<ReturnType<typeof start>> = await start(
      true,
      provider(() => started.state.editor.inputMode),
    );
    return started;
  }

  it.each([
    { name: '@', typed: '@', levels: ['→ outer/', '→ inner/', '→ leaf.md'], left: '@outer/inner/' },
    { name: '/add-dir', typed: '/add-dir /shared/', levels: ['→ outer/', '→ inner/'], left: '/add-dir /shared/outer/' },
    { name: 'a shell command', typed: '!ls ./', levels: ['→ outer/', '→ inner/', '→ leaf.md'], left: 'ls ./outer/inner/' },
  ])('lists the next level after Enter on a folder of $name', async ({ typed, levels, left }) => {
    const { state, vt } = await startInFolder();
    const onSubmit = vi.fn();
    state.editor.onSubmit = onSubmit;
    type(vt, typed);
    for (const [level, item] of levels.entries()) {
      if (level > 0) vt.sendInput(ENTER);
      await settle(vt, shows(item));
    }
    expect(state.editor.getText()).toBe(left);
    expect(onSubmit).not.toHaveBeenCalled();
    state.ui.stop();
  });

  it.each(['é', '👍'])('does not look for files for %s typed after a closed @ menu', async (character) => {
    const { state, vt } = await startInFolder();
    vt.sendInput('@');
    await settle(vt, shows('→ outer/'));
    vt.sendInput('\u001B');
    await settle(vt, (screen) => !shows('→ outer/')(screen));

    vt.sendInput(character);
    expect(state.editor.getText()).toBe(`@${character}`);
    expect(state.editor.hasAutocompleteActivity()).toBe(false);
    vt.sendInput('o');
    expect(state.editor.hasAutocompleteActivity()).toBe(true);
    state.ui.stop();
  });
});

describe('completion list on the old fullscreen host', () => {
  it.skipIf(TuiAltScreen.prototype instanceof TuiDomScreen)(
    'keeps the list in the editor and inserts a clicked item as Tab does',
    async () => {
      const { state, vt } = await start(false);
      vt.sendInput('/');
      const screen = await settle(vt, (shown) =>
        shown.some((row) => row.includes('command-02')),
      );
      const input = screen.findIndex((row) => row.includes('> /'));
      const third = screen.findIndex((row) => row.includes('command-02'));
      expect(third).toBeGreaterThan(input);

      click(vt, screen[third]!.indexOf('command-02') + 1, third);
      await settle(vt, (shown) => !shown.some((row) => row.includes('command-00')));
      expect(state.editor.getText()).toBe('/command-02 ');
      state.ui.stop();
    },
  );
});
