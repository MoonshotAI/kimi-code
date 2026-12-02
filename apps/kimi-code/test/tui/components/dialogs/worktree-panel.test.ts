import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { stripVTControlCharacters } from 'node:util';

import type { KimiWorktree } from '@moonshot-ai/kimi-code-sdk';
import { TuiAltScreen, visibleWidth, type TuiMouseEvent } from '@moonshot-ai/pi-tui';

import { VirtualTerminal } from '../../../../../../packages/pi-tui/test/virtual-terminal';

import { createLeaveWorktreePrompt, createWorktreeDeletePrompt } from '#/tui/components/dialogs/worktree-choices';
import { WorktreeFormComponent } from '#/tui/components/dialogs/worktree-form';
import {
  suggestWorktreeName,
  WorktreePanelComponent,
  type WorktreePanelRow,
} from '#/tui/components/dialogs/worktree-panel';
import { WorktreeProgressComponent } from '#/tui/components/messages/worktree-progress';
import { setLocale, t } from '#/i18n';

let savedHome: string | undefined;
let savedProfile: string | undefined;

const ENTER = '\r';
const ESC = '\u001B';
const DOWN = '\u001B[B';
const TAB = '\t';
const CTRL_N = '\u000E';
const CTRL_X = '\u0018';

const ROOT = '/home/me/.kimi-code/worktrees/wd_repo';
const APC = /\u001B_[^\u0007]*\u0007/g;

function worktree(name: string, overrides: Partial<KimiWorktree> = {}): KimiWorktree {
  return {
    path: `${ROOT}/${name}`,
    name,
    head: 'abc1234567890',
    branch: undefined,
    missing: false,
    managed: true,
    ...overrides,
  };
}

function rows(current: 'source' | string = 'source'): WorktreePanelRow[] {
  return [
    {
      kind: 'source',
      path: '/home/me/code/repo',
      branch: 'main',
      head: '11111112222222',
      current: current === 'source',
    },
    { kind: 'worktree', worktree: worktree('fix-login'), current: current === 'fix-login' },
    {
      kind: 'worktree',
      worktree: worktree('feat-ui', { branch: 'feat/ui' }),
      current: current === 'feat-ui',
    },
    { kind: 'worktree', worktree: worktree('gone', { missing: true }), current: false },
  ];
}

function makePanel(
  current?: string,
  options: {
    readonly layout?: { readonly maxBodyRows: number };
    readonly rows?: WorktreePanelRow[];
  } = {},
) {
  const handlers = { onOpen: mock(), onNew: mock(), onDelete: mock(), onCancel: mock() };
  const panel = new WorktreePanelComponent({
    repoName: 'repo',
    rows: options.rows ?? rows(current),
    layout: options.layout,
    ...handlers,
  });
  panel.focused = true;
  const text = (): string => stripVTControlCharacters(panel.render(100).join('\n'));
  return { panel, handlers, text };
}

function removal(overrides: Partial<Parameters<typeof createWorktreeDeletePrompt>[0]['removal']> = {}) {
  return {
    repoRoot: '/home/me/code/repo',
    path: `${ROOT}/fix-login`,
    name: 'fix-login',
    branch: undefined as string | undefined,
    uncommittedFiles: 0,
    commitsLostWithWorktree: 0,
    commitsLostWithBranch: 0,
    openSessionIds: [] as readonly string[],
    closedSessionCount: 0,
    ...overrides,
  };
}

function mouse(overrides: Partial<TuiMouseEvent> & Pick<TuiMouseEvent, 'type' | 'x' | 'y'>): TuiMouseEvent {
  return {
    button: 'none',
    shift: false,
    alt: false,
    ctrl: false,
    screenX: overrides.x,
    screenY: overrides.y,
    width: 100,
    height: 20,
    ...overrides,
  };
}

beforeEach(() => {
  savedHome = process.env['HOME'];
  savedProfile = process.env['USERPROFILE'];
  process.env['HOME'] = '/home/me';
  process.env['USERPROFILE'] = '/home/me';
});

afterEach(() => {
  if (savedHome === undefined) delete process.env['HOME'];
  else process.env['HOME'] = savedHome;
  if (savedProfile === undefined) delete process.env['USERPROFILE'];
  else process.env['USERPROFILE'] = savedProfile;
});

describe('suggestWorktreeName', () => {
  it('normalizes branch-style queries into valid worktree directory names', () => {
    expect(suggestWorktreeName('feat/haha')).toBe('feat-haha');
    expect(suggestWorktreeName('  Feat / My Task!  ')).toBe('feat-my-task');
    expect(suggestWorktreeName('..a..b..')).toBe('a-b');
    expect(suggestWorktreeName('v1.2_beta')).toBe('v1.2_beta');
    expect(suggestWorktreeName('')).toBeUndefined();
    expect(suggestWorktreeName('中文')).toBeUndefined();
    expect(suggestWorktreeName('CON')).toBeUndefined();
    expect(suggestWorktreeName('nul.txt')).toBeUndefined();
    expect(suggestWorktreeName(`${'a'.repeat(63)}/b`)).toBe('a'.repeat(63));
  });
});

describe('WorktreePanelComponent', () => {
  it('renders a two-column checkout list with a selected-path footer', () => {
    const { text } = makePanel();
    const lines = text().split('\n');

    expect(lines[1]).toBe(` ${t('tui.worktree.panel.title')}  repo  ${t('tui.worktree.panel.searchSuffix')}`);
    expect(lines[2]).toBe(` ${t('tui.worktree.panel.hint')}`);
    const body = lines.filter((line) => line.startsWith('  ')).map((line) => line.trimEnd());
    expect(body).toEqual([
      `  ❯ repo       main ${t('tui.labels.current')}`,
      `    fix-login  ${t('tui.worktree.panel.detached', { sha: 'abc1234' })}`,
      '    feat-ui    feat/ui',
      `    gone       ${t('tui.worktree.panel.missingTag')}`,
    ]);
    expect(lines.at(-2)?.trimEnd()).toBe(' ~/code/repo');
    expect(text()).not.toContain('+ New worktree');
  });

  it('starts on the current worktree, shows its path in the footer, and closes on Enter', () => {
    const { panel, handlers, text } = makePanel('fix-login');
    expect(text()).toMatch(/❯ fix-login\s+detached abc1234/);
    expect(text().split('\n').at(-2)?.trimEnd()).toBe(` ~/.kimi-code/worktrees/wd_repo/fix-login`);

    panel.handleInput(ENTER);

    expect(handlers.onCancel).toHaveBeenCalledTimes(1);
    expect(handlers.onOpen).not.toHaveBeenCalled();
  });

  it('opens another checkout on Enter and updates the footer path as selection moves', () => {
    const { panel, handlers, text } = makePanel();
    panel.handleInput(DOWN);
    expect(text().split('\n').at(-2)?.trimEnd()).toBe(` ~/.kimi-code/worktrees/wd_repo/fix-login`);
    panel.handleInput(ENTER);

    expect(handlers.onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'worktree', worktree: worktree('fix-login') }),
    );
  });

  it('explains a missing worktree instead of opening it', () => {
    const { panel, handlers, text } = makePanel();
    panel.handleInput(DOWN);
    panel.handleInput(DOWN);
    panel.handleInput(DOWN);
    panel.handleInput(ENTER);

    expect(handlers.onOpen).not.toHaveBeenCalled();
    expect(text().split('\n')[3]).toBe(` ${t('tui.worktree.panel.noticeMissing')}`);

    panel.handleInput('\u001B[A');
    expect(text()).not.toContain(t('tui.worktree.panel.noticeMissing'));
  });

  it('opens the form from Ctrl+N and prefills a normalized name from the search query', () => {
    const { panel, handlers, text } = makePanel();
    panel.handleInput(CTRL_N);
    expect(handlers.onNew).toHaveBeenLastCalledWith(undefined);

    for (const ch of 'feat/haha') panel.handleInput(ch);
    expect(text()).toContain(t('tui.worktree.panel.noMatches'));
    expect(text()).toContain(`❯ ${t('tui.worktree.panel.createNamed', { name: 'feat-haha' })}`);
    expect(text()).toContain('0 / 4');

    panel.handleInput(ENTER);
    expect(handlers.onNew).toHaveBeenLastCalledWith('feat-haha');
  });

  it('refuses to delete the source checkout or the current worktree', () => {
    const source = makePanel();
    source.panel.handleInput(CTRL_X);
    expect(source.text()).toContain(` ${t('tui.worktree.panel.noticeSourceDelete')}`);

    const current = makePanel('fix-login');
    current.panel.handleInput(CTRL_X);
    expect(current.text()).toContain(` ${t('tui.worktree.panel.noticeCurrentManaged')}`);

    expect(source.handlers.onDelete).not.toHaveBeenCalled();
    expect(current.handlers.onDelete).not.toHaveBeenCalled();
  });

  it('deletes another worktree with Ctrl+X', () => {
    const { panel, handlers } = makePanel();
    panel.handleInput(DOWN);
    panel.handleInput(CTRL_X);
    expect(handlers.onDelete).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'worktree', worktree: worktree('fix-login') }),
    );
  });

  it('opens the selected row with a click and cancels on Escape', () => {
    const { panel, handlers } = makePanel();
    const lines = stripVTControlCharacters(panel.render(100).join('\n')).split('\n');
    const row = lines.findIndex((line) => line.includes('fix-login'));
    expect(row).toBeGreaterThan(0);
    const realNow = Date.now;
    Date.now = () => realNow() + 1_000;
    try {
      panel.handleMouse(mouse({ type: 'click', button: 'left', x: 4, y: row }));
    } finally {
      Date.now = realNow;
    }
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);

    panel.handleInput(ESC);
    expect(handlers.onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('WorktreeFormComponent', () => {
  it('submits name and base, and refuses nothing silently', () => {
    const onSubmit = mock();
    const form = new WorktreeFormComponent({ onSubmit, onCancel: mock() });
    form.focused = true;
    for (const ch of 'fix-login') form.handleInput(ch);
    form.handleInput(TAB);
    for (const ch of 'v1.2.0') form.handleInput(ch);
    form.handleInput(ENTER);

    expect(onSubmit).toHaveBeenCalledWith({ name: 'fix-login', base: 'v1.2.0' });
  });

  it('renders a generated-name placeholder and cancels on Escape', () => {
    const onCancel = mock();
    const form = new WorktreeFormComponent({ onSubmit: mock(), onCancel });
    const text = stripVTControlCharacters(form.render(80).join('\n'));
    expect(text).toContain(t('tui.worktree.form.title'));
    expect(text).toContain(t('tui.worktree.form.namePlaceholder'));
    expect(text).toContain(t('tui.worktree.form.basePlaceholder'));
    form.handleInput(ESC);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('shows an error on the field at fault', () => {
    const form = new WorktreeFormComponent({ onSubmit: mock(), onCancel: mock() });
    form.showError('bad base', 'base');
    const text = stripVTControlCharacters(form.render(80).join('\n'));
    expect(text).toContain('bad base');
  });

  it('renders the Session row when canMoveSession is true and toggles via keyboard', () => {
    const handlers = { onSubmit: mock(), onCancel: mock() };
    const form = new WorktreeFormComponent({ canMoveSession: true, ...handlers });
    form.focused = true;
    const text = (): string =>
      stripVTControlCharacters(form.render(90).join('\n').replaceAll(APC, ''));

    const label = (key: string): string => t(key).padEnd(9);
    const move = t('tui.worktree.form.moveLabel');
    const fresh = t('tui.worktree.form.newLabel');
    expect(text().split('\n')[1]).toContain(
      `${label('tui.worktree.form.nameLabel')}${t('tui.worktree.form.namePlaceholder')}`,
    );
    expect(text().split('\n')[2]).toContain(
      `${label('tui.worktree.form.baseLabel')}${t('tui.worktree.form.basePlaceholder')}`,
    );
    expect(text().split('\n')[3]).toContain(
      `${label('tui.worktree.form.sessionLabel')}[ ${move} ]  ${fresh}`,
    );

    form.handleInput(TAB);
    form.handleInput(TAB);
    expect(text().split('\n')[5]).toBe(` ${t('tui.worktree.form.sessionHint')}`);

    form.handleInput('\u001B[C');
    expect(text().split('\n')[3]).toContain(
      `${label('tui.worktree.form.sessionLabel')}${move}  [ ${fresh} ]`,
    );
    form.handleInput(ENTER);
    expect(handlers.onSubmit).toHaveBeenLastCalledWith({
      name: undefined,
      base: undefined,
      sessionAction: 'new',
    });

    form.handleInput(' ');
    form.handleInput(ENTER);
    expect(handlers.onSubmit).toHaveBeenLastCalledWith({
      name: undefined,
      base: undefined,
      sessionAction: 'move',
    });
  });

  it('supports clicking Session choices with the mouse in fullscreen mode even when unfocused', async () => {
    let now = 10_000;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => now);
    const handlers = { onSubmit: mock(), onCancel: mock() };
    const form = new WorktreeFormComponent({ canMoveSession: true, ...handlers });
    const vt = new VirtualTerminal(90, 12);
    const ui = new TuiAltScreen(vt);
    ui.setLayoutRoot(form);
    ui.start();
    await vt.waitForRender();
    try {
      now += 500;
      let screen = vt.getViewport().map((line) => stripVTControlCharacters(line));
      const sessionRow = screen.findIndex((line) => line.includes('Session'));
      expect(sessionRow).toBe(3);
      const startNewCol = screen[sessionRow]!.indexOf('Start new') + 2;

      vt.sendInput(`\u001B[<0;${String(startNewCol + 1)};${String(sessionRow + 1)}M`);
      vt.sendInput(`\u001B[<0;${String(startNewCol + 1)};${String(sessionRow + 1)}m`);
      await vt.waitForRender();

      screen = vt.getViewport().map((line) => stripVTControlCharacters(line));
      expect(screen[sessionRow]).toContain('[ Start new ]');
      expect(form.focused).toBe(true);
      expect(handlers.onSubmit).not.toHaveBeenCalled();

      vt.sendInput(`\u001B[<0;${String(startNewCol + 1)};${String(sessionRow + 1)}M`);
      vt.sendInput(`\u001B[<0;${String(startNewCol + 1)};${String(sessionRow + 1)}m`);
      expect(handlers.onSubmit).toHaveBeenLastCalledWith({
        name: undefined,
        base: undefined,
        sessionAction: 'new',
      });

      const moveCol = screen[sessionRow]!.indexOf('Move current') + 2;
      vt.sendInput(`\u001B[<0;${String(moveCol + 1)};${String(sessionRow + 1)}M`);
      vt.sendInput(`\u001B[<0;${String(moveCol + 1)};${String(sessionRow + 1)}m`);
      await vt.waitForRender();

      screen = vt.getViewport().map((line) => stripVTControlCharacters(line));
      expect(screen[sessionRow]).toContain('[ Move current ]');
      expect(handlers.onSubmit).toHaveBeenCalledTimes(1);

      vt.sendInput(`\u001B[<0;${String(moveCol + 1)};${String(sessionRow + 1)}M`);
      vt.sendInput(`\u001B[<0;${String(moveCol + 1)};${String(sessionRow + 1)}m`);
      expect(handlers.onSubmit).toHaveBeenLastCalledWith({
        name: undefined,
        base: undefined,
        sessionAction: 'move',
      });
      expect(handlers.onSubmit).toHaveBeenCalledTimes(2);
    } finally {
      ui.stop();
      nowSpy.mockRestore();
    }
  });

  it('focuses Session on the first click of the default pill and submits on the second click', () => {
    let now = 10_000;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => now);
    const handlers = { onSubmit: mock(), onCancel: mock() };
    const form = new WorktreeFormComponent({ canMoveSession: true, ...handlers });
    form.focused = true;
    form.render(90);
    try {
      form.handleMouse(mouse({ type: 'press', button: 'left', x: 5, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: 5, y: 3 }));
      form.handleMouse(mouse({ type: 'press', button: 'left', x: 14, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: 14, y: 3 }));
      expect(handlers.onSubmit).not.toHaveBeenCalled();

      now += 500;
      form.handleMouse(mouse({ type: 'press', button: 'left', x: 5, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: 5, y: 3 }));
      expect(handlers.onSubmit).not.toHaveBeenCalled();

      form.handleMouse(mouse({ type: 'press', button: 'left', x: 14, y: 3 }));
      form.handleMouse(mouse({ type: 'drag', button: 'left', x: 18, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: 14, y: 3 }));
      expect(handlers.onSubmit).not.toHaveBeenCalled();

      form.handleMouse(mouse({ type: 'press', button: 'left', x: 1, y: 1 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: 1, y: 1 }));
      form.handleMouse(mouse({ type: 'press', button: 'left', x: 14, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: 14, y: 3 }));
      expect(handlers.onSubmit).not.toHaveBeenCalled();

      form.handleMouse(mouse({ type: 'press', button: 'left', x: 14, y: 3 }));
      form.handleMouse(mouse({ type: 'release', button: 'left', x: 14, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: 14, y: 3 }));
      expect(handlers.onSubmit).toHaveBeenCalledTimes(1);
      expect(handlers.onSubmit).toHaveBeenCalledWith({
        name: undefined,
        base: undefined,
        sessionAction: 'move',
      });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('maps the zh Session options by display columns for mouse clicks', () => {
    let now = 10_000;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => now);
    const handlers = { onSubmit: mock(), onCancel: mock() };
    const form = new WorktreeFormComponent({ canMoveSession: true, ...handlers });
    form.focused = true;
    setLocale('zh');
    try {
      const text = (): string => stripVTControlCharacters(form.render(100).join('\n'));
      const line = String(text().split('\n')[3]);
      expect(line).toContain('[ 移动当前会话 ]');
      const moveCol = visibleWidth(line.slice(0, line.indexOf('移动当前会话'))) + 1;
      const newCol = visibleWidth(line.slice(0, line.indexOf('开启新会话'))) + 1;
      expect(moveCol).toBeGreaterThan(2);
      expect(newCol).toBeGreaterThan(moveCol);

      now += 500;
      form.handleMouse(mouse({ type: 'press', button: 'left', x: newCol, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: newCol, y: 3 }));
      expect(text()).toContain('[ 开启新会话 ]');

      now += 500;
      form.handleMouse(mouse({ type: 'press', button: 'left', x: moveCol, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: moveCol, y: 3 }));
      expect(text()).toContain('[ 移动当前会话 ]');
      expect(handlers.onSubmit).not.toHaveBeenCalled();

      now += 500;
      form.handleMouse(mouse({ type: 'press', button: 'left', x: moveCol, y: 3 }));
      form.handleMouse(mouse({ type: 'click', button: 'left', x: moveCol, y: 3 }));
      expect(handlers.onSubmit).toHaveBeenCalledWith({
        name: undefined,
        base: undefined,
        sessionAction: 'move',
      });
    } finally {
      setLocale('en');
      nowSpy.mockRestore();
    }
  });
});

describe('worktree prompts', () => {
  it('warns about discarded files and commits before deleting', () => {
    const prompt = createWorktreeDeletePrompt({
      removal: removal({ uncommittedFiles: 2, commitsLostWithWorktree: 3 }),
      onChoose: mock(),
    });
    const text = stripVTControlCharacters(prompt.render(100).join('\n'));
    expect(text).toContain(t('tui.worktree.choices.deleteTitle', { name: 'fix-login' }));
    expect(text).toContain(t('tui.worktree.choices.uncommitted_other', { count: '2' }));
    expect(text).toContain(
      t('tui.worktree.choices.commitsOnly_other', {
        count: '3',
        where: t('tui.worktree.choices.commitWhereWorktree'),
      }),
    );
    expect(text).toContain(t('tui.worktree.choices.discards', {
      parts: `${t('tui.worktree.choices.file_other', { count: '2' })} and ${t('tui.worktree.choices.commit_other', { count: '3' })}`,
    }));
  });

  it('offers a force delete for locked or submodule worktrees', () => {
    const prompt = createWorktreeDeletePrompt({
      removal: removal({ locked: true }),
      onChoose: mock(),
    });
    const text = stripVTControlCharacters(prompt.render(100).join('\n'));
    expect(text).toContain(t('tui.worktree.choices.forceDelete'));
    expect(text).toContain(t('tui.worktree.choices.locked'));
  });

  it('keeps and exits on Ctrl+C in the leave prompt', () => {
    const onChoose = mock();
    const prompt = createLeaveWorktreePrompt({ removal: removal(), onChoose });
    prompt.handleInput('\u0003');
    expect(onChoose).toHaveBeenCalledWith('keep');
  });

  it('renders the branch-aware delete options', () => {
    const prompt = createWorktreeDeletePrompt({
      removal: removal({ branch: 'feat/login', commitsLostWithBranch: 1 }),
      onChoose: mock(),
    });
    const text = stripVTControlCharacters(prompt.render(100).join('\n'));
    expect(text).toContain(
      t('tui.worktree.choices.deleteBranch', { branch: 'feat/login' }),
    );
  });
});

describe('WorktreeProgressComponent', () => {
  it('renders creation steps, setup output, and the entered note', () => {
    const progress = new WorktreeProgressComponent(() => {});
    progress.update({
      phase: 'entered',
      name: 'fix-login',
      sourceDir: '/repo',
      sourceDirty: true,
      missingSubdir: 'packages/foo',
    });
    const entered = stripVTControlCharacters(progress.render(100).join('\n'));
    expect(entered).toContain(t('tui.worktree.progress.entered', { name: 'fix-login' }));
    expect(entered).toContain(
      t('tui.worktree.progress.sourceDirty', { path: '/repo' }),
    );
    expect(entered).toContain(
      t('tui.worktree.progress.missingSubdir', { path: 'packages/foo' }),
    );

    progress.update({
      phase: 'creating',
      name: 'fix-login',
      rows: [
        { step: 'check', status: 'done', sourceDir: '/repo' },
        { step: 'add', status: 'done', path: `${ROOT}/fix-login`, head: 'abcdef123456' },
        { step: 'include', status: 'done', copiedFiles: ['a', 'b', 'c', 'd'] },
        {
          step: 'setup',
          status: 'failed',
          script: 'setup.sh',
          output: ['one'],
          exitCode: 2,
        },
      ],
    });
    const creating = stripVTControlCharacters(progress.render(100).join('\n'));
    expect(creating).toContain(t('tui.worktree.progress.checkDone', { path: '/repo' }));
    expect(creating).toContain(
      t('tui.worktree.progress.addDone', {
        path: '~/.kimi-code/worktrees/wd_repo/fix-login',
      }),
    );
    expect(creating).toContain(
      t('tui.worktree.progress.includeDone_other', { count: '4', file: '.worktreeinclude' }),
    );
    expect(creating).toContain(t('tui.worktree.progress.setupFailed', { code: '2' }));
    progress.dispose();
  });
});
