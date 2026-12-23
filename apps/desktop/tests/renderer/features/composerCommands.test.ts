// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goalStore, sessionsStore, warningsStore } from '../../../src/renderer/client/stores';
import { appSession } from '../../../src/renderer/client/testing';
import { setComposerKeymapResolver } from '../../../src/renderer/client/contracts';
import { setSessionMentions } from '../../../src/renderer/core/composables';
import type { AppSkill } from '../../../src/renderer/core/api';
import {
  closeComposer,
  dropFiles,
  eventually,
  field,
  installComposerBrowser,
  openComposer,
  pressKey,
  WORKSPACE,
  type ComposerPageOptions,
} from './helpers/composerPage';
import { accessibleName, containing, msg, press, queryAllByRole, screen, settle, textOf, typeInto } from './helpers/dom';

beforeEach(() => installComposerBrowser());
afterEach(() => {
  setSessionMentions(false);
  setComposerKeymapResolver(null);
  warningsStore().warnings = [];
  closeComposer();
  vi.useRealTimers();
});

const SKILLS: AppSkill[] = [
  { name: 'review', description: 'Review code changes', path: '/skills/review/SKILL.md', source: 'project' },
  { name: 'release-notes', description: 'Draft release notes', path: '/skills/release-notes/SKILL.md', source: 'user' },
];
const FILES = [
  { path: 'src/readme.md', name: 'readme.md', kind: 'file' as const, score: 1, matchPositions: [] },
  { path: 'docs/', name: 'docs', kind: 'directory' as const, score: 1, matchPositions: [] },
  { path: 'my notes.md', name: 'my notes.md', kind: 'file' as const, score: 1, matchPositions: [] },
];
const suggestFiles = async (_workspace: string, { query }: { query: string }) => ({
  truncated: false,
  items: FILES.filter((item) => item.path.includes(query)),
});
const open = (options: ComposerPageOptions = {}) =>
  openComposer({ skills: SKILLS, ...options, api: { suggestFiles, ...options.api } });

const options = () => queryAllByRole(document.body, 'option');
const nameOf = (option: Element | undefined) => option?.querySelector('.slash-name, .mention-name')?.textContent;
const optionNames = () => options().map(nameOf);
const highlighted = () => nameOf(options().find((option) => option.getAttribute('aria-selected') === 'true'));
const optionNamed = (name: string) => {
  const found = options().find((option) => nameOf(option) === name);
  if (found === undefined) throw new Error(`No entry ${name} in ${optionNames().join(', ')}`);
  return found;
};
const pick = async (name: string): Promise<void> => {
  optionNamed(name).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await settle();
};
const placeholder = () => field().getAttribute('aria-placeholder');
const image = (name: string) => new File([name], name, { type: 'image/png' });
const pictures = () => queryAllByRole(document.body, 'listitem').map(accessibleName);
const uploadFile = async ({ file, name = '' }: { file: Blob; name?: string }) => ({ id: `id-${name}`, name, mediaType: file.type, size: file.size });

describe('the / menu', () => {
  it('moves through the commands and wraps, and Escape keeps what was typed', async () => {
    const page = await open();
    await page.type('/');
    const names = optionNames();
    expect(names).toEqual(['new', 'plan', 'swarm', 'goal', 'btw', 'compact', 'undo', 'fork', 'reload', 'export', 'review', 'release-notes']);
    expect(highlighted()).toBe('new');
    const list = screen.getByRole('listbox');
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 100 });
    list.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100);
    options().forEach((option, index) => {
      option.getBoundingClientRect = () => new DOMRect(0, index * 40 - list.scrollTop, 300, 40);
    });
    await pressKey('ArrowUp');
    expect(highlighted()).toBe('release-notes');
    expect(list.scrollTop).toBe(names.length * 40 - 100);
    await pressKey('ArrowDown');
    await pressKey('ArrowDown');
    expect(highlighted()).toBe('plan');
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[1]!.id);
    expect((await pressKey('p')).defaultPrevented).toBe(false);
    expect(textOf(field())).toBe('/');

    await pressKey('Escape');
    expect(options()).toHaveLength(0);
    expect(textOf(field())).toBe('/');
    expect(field().getAttribute('aria-activedescendant')).toBeNull();
    expect(page.on.command).not.toHaveBeenCalled();
    expect(placeholder()).not.toBe(msg('status.planPlaceholder'));
  });

  it('follows the pointer, closes on a click elsewhere and stays open for a click in the field', async () => {
    const page = await open();
    await page.type('/');
    for (const clientX of [10, 11]) {
      optionNamed('compact').dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: 80 }));
    }
    await settle();
    expect(highlighted()).toBe('compact');
    const onScrollbar = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    options()[0]!.parentElement!.dispatchEvent(onScrollbar);
    expect(onScrollbar.defaultPrevented).toBe(true);
    field().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(options()).not.toHaveLength(0);
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(options()).toHaveLength(0);
    expect(textOf(field())).toBe('/');
    expect(page.on.command).not.toHaveBeenCalled();
  });

  it('runs the highlighted command with Enter, and Tab only completes it', async () => {
    const page = await open();
    await page.type('/und');
    expect(highlighted()).toBe('undo');
    await pressKey('Tab');
    expect(textOf(field())).toBe('/undo');
    expect(page.on.command).not.toHaveBeenCalled();
    await pressKey('Enter');
    expect(page.on.command.mock.calls).toEqual([[{ cmd: '/undo', attachments: [] }]]);
    expect(textOf(field())).toBe('');
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('/undo');
    expect(options()).toHaveLength(0);
    await pressKey('ArrowDown');
    expect(textOf(field())).toBe('');

    await page.type('/com');
    await pick('compact');
    expect(textOf(field())).toBe('/compact');
    expect(page.on.command).toHaveBeenCalledTimes(1);
    await page.type('keep the plan');
    await pressKey('Enter');
    expect(page.on.command.mock.lastCall?.[0]).toMatchObject({ cmd: '/compact keep the plan', attachments: [], restoreText: '/compact keep the plan' });
  });

  it('offers the skills of the project before the first message is sent', async () => {
    const page = await open({ session: null });
    await page.type('/re');
    expect(optionNames()).toEqual(expect.arrayContaining(['review', 'release-notes']));
    await pick('review');
    expect(textOf(field())).toContain('review');
    expect(page.on.command).not.toHaveBeenCalled();
  });

  it('lets Tab leave the field when nothing matches', async () => {
    const page = await open();
    await page.type('/zzz');
    expect(optionNames()).toEqual([]);
    expect(field().getAttribute('aria-expanded')).toBe('true');
    expect((await pressKey('Tab')).defaultPrevented).toBe(false);
    expect(field().getAttribute('aria-expanded')).toBe('false');
    expect(textOf(field())).toBe('/zzz');
    expect(page.on.command).not.toHaveBeenCalled();
  });

  it('turns the modes on for the message that follows', async () => {
    const page = await open({ flags: { tower: true, ui_plugins: true } });
    await page.type('/plan');
    await pressKey('Enter');
    expect(placeholder()).toBe(msg('status.planPlaceholder'));
    await page.type('/plan');
    await pressKey('Enter');
    expect(placeholder()).toBe(msg('status.planPlaceholder'));
    await page.type('/goal');
    await pick('goal');
    expect(placeholder()).toBe(msg('status.goalPlaceholder'));
    await page.type('/goal');
    await pick('goal');
    expect(placeholder()).toBe(msg('status.goalPlaceholder'));

    await page.type('/swarm');
    await pick('swarm');
    expect(page.updateSession.mock.lastCall).toEqual([page.sessionId, { swarmMode: true, towerMode: false }]);
    expect(warningsStore().warnings.map((warning) => warning.title)).toEqual([msg('workspace.swarmEnabledTitle')]);
    await page.type('/tower');
    await pick('tower');
    expect(page.updateSession.mock.lastCall).toEqual([page.sessionId, { towerMode: true, swarmMode: false, planMode: false }]);
    await page.type('/plugin-dev');
    await pick('plugin-dev');
    expect(page.updateSession.mock.lastCall).toEqual([page.sessionId, { pluginDevMode: true }]);
    expect(screen.getByRole('button', { name: msg('status.pluginDevDismiss') })).toBeDefined();
    await page.type('/tower');
    await pick('tower');
    expect(page.updateSession.mock.lastCall).toEqual([page.sessionId, { towerMode: false }]);
    await page.type('/plugin-dev');
    await pick('plugin-dev');
    expect(page.updateSession.mock.lastCall).toEqual([page.sessionId, { pluginDevMode: false }]);
    expect(page.on.command).not.toHaveBeenCalled();
  });

  it('shows the goal that is already running instead of asking for a new one', async () => {
    const page = await open();
    goalStore().goalBySession[page.sessionId] = { goalId: 'g1', objective: 'Ship it', status: 'active', turnsUsed: 1, tokensUsed: 0, wallClockMs: 0 } as never;
    await page.type('/goal');
    await pressKey('Enter');
    expect(page.on.focusGoal).toHaveBeenCalledTimes(1);
    expect(placeholder()).not.toBe(msg('status.goalPlaceholder'));
  });

  it('does not run a command that needs a trusted project, but still runs the others', async () => {
    const page = await open({ props: { sessionSubmitBlockedReason: 'Trust this project first' } });
    await page.type('/new');
    await pressKey('Enter');
    expect(page.on.command).not.toHaveBeenCalled();
    expect(textOf(field())).toBe('/new');
    page.composer.fillDraft('');
    await settle();
    await page.type('/export');
    await pressKey('Enter');
    expect(page.on.command.mock.calls).toEqual([[{ cmd: '/export', attachments: [] }]]);
  });
});

describe('commands sent as a message', () => {
  const send = async (page: Awaited<ReturnType<typeof open>>, text: string): Promise<void> => {
    page.composer.fillDraft(text);
    await settle();
    await pressKey('Escape');
    await pressKey('Enter');
  };

  it('says that a command takes no arguments and keeps the text', async () => {
    const page = await open();
    await send(page, '/undo the last one');
    expect(warningsStore().warnings.map((warning) => warning.title)).toEqual([msg('composer.noArgCommand', { cmd: '/undo' })]);
    expect(textOf(field())).toBe('/undo the last one');
    expect(page.on.command).not.toHaveBeenCalled();
    expect(page.on.submit).not.toHaveBeenCalled();
    page.composer.fillDraft('');
    await settle();
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('');
  });

  it('keeps every document of the message when a mode is turned on between them', async () => {
    const page = await open({ api: { uploadFile } });
    await dropFiles([new File(['x'], 'notes.txt', { type: 'text/plain' }), new File(['y'], 'spec.txt', { type: 'text/plain' })]);
    await send(page, `${page.text()} /plan`);
    await eventually(() => expect(placeholder()).toBe(msg('status.planPlaceholder')));
    expect(textOf(field())).toBe('notes.txt spec.txt');
    await page.type('compare');
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-notes.txt', 'id-spec.txt']);
  });

  it('turns modes on and keeps the attached files for the message that follows', async () => {
    const page = await open({ api: { uploadFile } });
    await dropFiles([new File(['x'], 'notes.txt', { type: 'text/plain' }), image('a.png')]);
    await page.type(' /plan ');
    await send(page, page.text());
    await eventually(() => expect(placeholder()).toBe(msg('status.planPlaceholder')));
    expect(textOf(field())).toBe('notes.txt');
    await send(page, `${page.text()} /goal`);
    expect(placeholder()).toBe(msg('status.goalPlaceholder'));
    await send(page, `${page.text()} /swarm`);
    expect(page.updateSession.mock.lastCall).toEqual([page.sessionId, { swarmMode: true, towerMode: false }]);
    expect(page.on.submit).not.toHaveBeenCalled();

    await page.type('ship it');
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-notes.txt', 'id-a.png']);
  });

  it('passes a skill command on with its name, its words and its files', async () => {
    const page = await open();
    await send(page, '/skill:review the last commit');
    expect(page.on.command.mock.lastCall?.[0]).toMatchObject({
      cmd: '/skill:review the last commit',
      skillName: 'review',
      restoreText: '/skill:review the last commit',
      attachments: [],
    });
    await send(page, '/skill:gone now');
    expect(page.on.command.mock.lastCall?.[0]).toMatchObject({ cmd: '/skill:gone now', restoreText: '/skill:gone now' });
    expect(page.on.command.mock.lastCall?.[0]).not.toHaveProperty('skillName');
    expect(textOf(field())).toBe('');
    expect(page.on.submit).not.toHaveBeenCalled();
  });

  it('starts a new session with /new and carries the attached files over', async () => {
    const api = { uploadFile, getFileBlob: async () => new Blob(['x']) };
    const page = await open({ api });
    await dropFiles([new File(['x'], 'notes.txt', { type: 'text/plain' }), image('a.png')]);
    page.composer.fillDraft(`/new ${page.text()}`);
    await settle();
    await pressKey('Escape');
    await pressKey('Enter');
    expect(page.on.command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cmd: '/new', attachments: [] }));
    await eventually(() => expect(textOf(field())).toContain('notes.txt'));
    expect(textOf(field())).not.toContain('/new');
    page.unmount();
    const back = await open({ api, sessionId: page.sessionId });
    expect(textOf(field())).toMatch(/^notes\.txt\s*\u200b?$/);
    await pressKey('Enter');
    expect(back.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-notes.txt', 'id-a.png']);
  });

  it('keeps a picture without any text in the session that /new leaves', async () => {
    const api = { uploadFile, getFileBlob: async () => new Blob(['x']) };
    const page = await open({ api });
    await dropFiles([image('a.png')]);
    await eventually(() => expect(pictures()).toHaveLength(1));
    await send(page, '/new');
    expect(page.on.command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cmd: '/new', attachments: [] }));
    expect(pictures()).toHaveLength(1);
    page.unmount();
    const back = await open({ api, sessionId: page.sessionId });
    expect(pictures()).toHaveLength(1);
    await pressKey('Enter');
    expect(back.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-a.png']);
  });

  it('turns Plugin Dev mode on from a typed command, also while the agent works', async () => {
    const page = await open({ flags: { ui_plugins: true }, session: { mainTurnActive: true } });
    await send(page, '/plugin-dev');
    expect(page.updateSession.mock.calls).toEqual([[page.sessionId, { pluginDevMode: true }]]);
    expect(page.on.command).not.toHaveBeenCalled();
  });

  it('while the agent works, delivers /swarm with a task the way plain messages are delivered', async () => {
    const page = await open({ session: { mainTurnActive: true } });
    await send(page, '/swarm fix the tests');
    const first = page.on.command.mock.lastCall?.[0];
    expect(first).toMatchObject({ cmd: '/swarm fix the tests', editText: 'fix the tests' });
    page.composer.fillDraft('/swarm and the docs');
    await settle();
    await pressKey('Escape');
    await pressKey('Enter', { ctrlKey: true });
    const second = page.on.command.mock.lastCall?.[0];
    expect(second).toMatchObject({ cmd: '/swarm and the docs' });
    expect([first?.delivery, second?.delivery].toSorted()).toEqual(['queue', 'steer']);
  });
});

describe('the @ menu', () => {
  const searched = (name: string) => eventually(() => expect(optionNames()).toContain(name));

  it('finds a file by typing, completes a folder with Tab and inserts the file with Enter', async () => {
    const page = await open();
    await page.type('read @');
    await searched('docs');
    expect(optionNames()).toEqual(['readme.md', 'docs', 'my notes.md']);
    await pressKey('ArrowUp');
    expect(highlighted()).toBe('my notes.md');
    await pressKey('ArrowDown');
    await pressKey('ArrowDown');
    expect(highlighted()).toBe('docs');
    expect((await pressKey('d')).defaultPrevented).toBe(false);
    expect(textOf(field())).toBe('read @');
    await pressKey('Tab');
    expect(textOf(field())).toBe('read @docs/');
    await searched('docs');
    await pressKey('Enter');
    expect(textOf(field())).toBe('read docs');
    expect(options()).toHaveLength(0);

    await page.type('and @notes');
    await searched('my notes.md');
    await pressKey('Tab');
    expect(textOf(field())).toBe('read docs and my notes.md');
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].text).toBe('read [docs](docs/) and [my notes.md](my%20notes.md)');
  });

  it('closes with Escape, with a click elsewhere and with Tab when nothing matches, keeping the text', async () => {
    const page = await open();
    await page.type('@');
    await searched('docs');
    await pressKey('Escape');
    expect(options()).toHaveLength(0);
    expect(textOf(field())).toBe('@');

    page.composer.fillDraft('');
    await settle();
    await page.type('@');
    await searched('docs');
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(options()).toHaveLength(0);

    page.composer.fillDraft('');
    await settle();
    await page.type('@nothing');
    await eventually(() => expect(screen.getByText(msg('mention.noMatch'))).toBeDefined());
    expect((await pressKey('Tab')).defaultPrevented).toBe(false);
    expect(screen.queryByText(msg('mention.noMatch'))).toBeNull();
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].text).toBe('@nothing');
  });

  it('does not send the message while the files are still being searched', async () => {
    let answer: (() => void) | undefined;
    const page = await open({
      api: { suggestFiles: () => new Promise((resolve) => { answer = () => resolve({ truncated: false, items: FILES }); }) },
    });
    await page.type('@');
    expect(screen.getByText(msg('mention.searching'))).toBeDefined();
    await pressKey('Enter');
    expect(page.on.submit).not.toHaveBeenCalled();
    answer!();
    await searched('readme.md');
    await pressKey('Enter');
    expect(textOf(field())).toBe('readme.md');
    expect(page.on.submit).not.toHaveBeenCalled();
  });

  it('offers what is already attached, by its number or by its name', async () => {
    const page = await open({ api: { uploadFile } });
    await dropFiles([image('login.png'), image('logout.png'), new File(['x'], 'spec.txt', { type: 'text/plain' })]);
    await page.type(' @');
    await searched('docs');
    expect(optionNames()).toEqual(['Image 1', 'Image 2', 'spec.txt', 'readme.md', 'docs', 'my notes.md']);
    expect(screen.getByText(msg('composer.imagesAndVideos'))).toBeDefined();
    const picture = (container: Element) => container.querySelector('img')?.getAttribute('src');
    expect(picture(optionNamed('Image 2'))).toBe(picture(screen.getByRole('button', { name: 'logout.png' })));
    expect(picture(optionNamed('Image 2'))).toMatch(/^blob:/);
    expect(picture(optionNamed('spec.txt'))).toBeUndefined();
    expect(textOf(optionNamed('Image 2'))).toBe('Image 2 logout.png');
    await page.type('logout');
    expect(optionNames()).toEqual(['Image 2']);
    await pick('Image 2');
    expect(textOf(field())).toBe('spec.txt Image 2');

    await page.type('@image1');
    expect(optionNames()).toEqual(['Image 1']);
    await pressKey('Tab');
    expect(textOf(field())).toBe('spec.txt Image 2 Image 1');
    await pressKey('Enter');
    const sent = page.on.submit.mock.lastCall?.[0];
    expect(sent?.text).toMatch(/^\[spec\.txt\]\(\S+\/1\) +\[Image 2\]\(\S+\/m2\) \[Image 1\]\(\S+\/m1\)$/);
    expect(sent?.attachments?.map((attachment) => attachment.fileId).toSorted()).toEqual(['id-login.png', 'id-logout.png', 'id-spec.txt']);
  });

  it('opens the sessions list, goes back with Backspace or the Back button, and links the session that was picked', async () => {
    setSessionMentions(true);
    const listSessions = vi.fn(async () => ({ items: [appSession({ id: 'far', workspaceId: WORKSPACE, title: 'Fix the far login' })], hasMore: false, nextPageToken: null, total: 1 }));
    const page = await open({ api: { listSessions } });
    sessionsStore().sessions = [
      ...sessionsStore().sessions,
      appSession({ id: 'other', workspaceId: WORKSPACE, title: 'Fix login', updatedAt: '2026-01-02T00:00:00.000Z' }),
      appSession({ id: 'older', workspaceId: WORKSPACE, title: 'Write docs', updatedAt: '2026-01-01T00:00:00.000Z' }),
    ];
    await page.type('like @');
    await searched('docs');
    await pick(msg('mention.sessions'));
    expect(optionNames()).toEqual(['Fix login', 'Write docs']);
    expect(textOf(optionNamed('Fix login'))).toMatch(/^Fix login ws-1 · \S/);
    await pressKey('Backspace');
    await searched('docs');
    expect(textOf(field())).toBe('like @');

    await pick(msg('mention.sessions'));
    screen.getByRole('button', { name: msg('mention.backToMentions') }).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await searched('docs');

    const steps = optionNames().indexOf(msg('mention.sessions'));
    for (let step = 0; step < steps; step += 1) await pressKey('ArrowDown');
    expect(highlighted()).toBe(msg('mention.sessions'));
    await pressKey('Enter');
    expect(highlighted()).toBe('Fix login');
    await page.type('login');
    expect(optionNames()).toEqual(['Fix login']);
    await eventually(() => expect(optionNames()).toEqual(['Fix login', 'Fix the far login']));
    expect(listSessions.mock.calls).toEqual([[expect.objectContaining({ query: 'login' }), expect.anything()]]);
    await pressKey('ArrowDown');
    await pressKey('Enter');
    expect(textOf(field())).toBe('like Fix the far login');
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].text).toContain('far');
  });
});

describe('earlier messages', () => {
  it('come back with the arrow keys, newest first, and the empty field returns at the end', async () => {
    const page = await open();
    page.composer.rememberInHistory('sent from the queue');
    for (const text of ['first', 'second']) {
      page.composer.fillDraft(text);
      await settle();
      await pressKey('Enter');
    }
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('second');
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('first');
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('sent from the queue');
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('sent from the queue');
    await pressKey('ArrowDown');
    await pressKey('ArrowDown');
    expect(textOf(field())).toBe('second');
    await pressKey('ArrowDown');
    expect(textOf(field())).toBe('');
    expect((await pressKey('ArrowDown')).defaultPrevented).toBe(false);
    expect(page.on.submit).toHaveBeenCalledTimes(2);

    for (let presses = 0; presses < 3; presses += 1) await pressKey('ArrowUp');
    await page.type(' again');
    expect(textOf(field())).toBe('sent from the queue again');
  });

  it('do not replace words the user is writing, and typing after a recall starts a new message', async () => {
    const page = await open();
    page.composer.fillDraft('sent before');
    await settle();
    await pressKey('Enter');
    page.composer.fillDraft('new words');
    await settle();
    expect((await pressKey('ArrowUp')).defaultPrevented).toBe(false);
    expect(textOf(field())).toBe('new words');

    page.composer.fillDraft('');
    await settle();
    await pressKey('ArrowUp');
    await page.type(' again');
    await pressKey('ArrowUp');
    await pressKey('ArrowDown');
    expect(textOf(field())).toBe('sent before again');
  });

  it('bring their pictures along, and are kept for the next visit', async () => {
    const api = { uploadFile, getFileBlob: async () => new Blob(['x']) };
    const page = await open({ api });
    await dropFiles([image('a.png')]);
    await page.type('look');
    await pressKey('Enter');
    page.composer.rememberInHistory('sent from the queue');
    page.unmount();

    const again = await open({ api, sessionId: page.sessionId });
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('sent from the queue');
    expect(queryAllByRole(document.body, 'listitem')).toHaveLength(0);
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('look');
    expect(accessibleName(screen.getByRole('listitem'))).toContain('a.png');
    await eventually(() => expect(screen.getByRole('listitem').querySelector('img')?.src).toMatch(/^blob:/));
    await pressKey('ArrowDown');
    expect(textOf(field())).toBe('sent from the queue');
    expect(pictures()).toEqual([]);
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('look');
    expect(pictures()).toEqual([expect.stringContaining('a.png')]);
    await pressKey('Enter');
    expect(again.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-a.png']);
  });

  it('are only looked at: a session left while one is shown comes back with an empty field', async () => {
    const api = { uploadFile, getFileBlob: async () => new Blob(['x']) };
    const page = await open({ api });
    await dropFiles([image('a.png')]);
    await page.type('look');
    await pressKey('Enter');
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('look');
    expect(pictures()).toHaveLength(1);
    page.unmount();

    const again = await open({ api, sessionId: page.sessionId });
    expect(textOf(field())).toBe('');
    expect(pictures()).toEqual([]);
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('look');
    await pressKey('ArrowDown');
    expect(pictures()).toEqual([]);

    await dropFiles([image('b.png')]);
    expect((await pressKey('ArrowUp')).defaultPrevented).toBe(false);
    expect(textOf(field())).toBe('');
    expect(pictures()).toEqual([expect.stringContaining('b.png')]);
    again.unmount();
    await open({ api, sessionId: page.sessionId });
    expect(pictures()).toEqual([expect.stringContaining('b.png')]);
  });

  it('are put away when the user looks at another session, and the empty draft is back afterwards', async () => {
    const page = await open({ api: { uploadFile, getFileBlob: async () => new Blob(['x']) } });
    sessionsStore().sessions = [...sessionsStore().sessions, appSession({ id: 'elsewhere', workspaceId: WORKSPACE })];
    await dropFiles([image('a.png')]);
    await page.type('look');
    await pressKey('Enter');
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('look');
    expect(queryAllByRole(document.body, 'listitem')).toHaveLength(1);
    for (const sessionId of ['elsewhere', page.sessionId]) {
      sessionsStore().activeSessionId = sessionId;
      await eventually(() => expect(textOf(field())).toBe(''));
      await settle();
      expect(queryAllByRole(document.body, 'listitem')).toHaveLength(0);
    }
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('look');
  });
});

describe('the text of the message', () => {
  it('gets a new line with Shift+Enter and is not sent', async () => {
    const page = await open();
    page.composer.fillDraft('one');
    await settle();
    await page.type('');
    await pressKey('Enter', { shiftKey: true });
    await page.type('two');
    expect(page.on.submit).not.toHaveBeenCalled();
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].text).toBe('one\ntwo');
  });

  it('follows the keys the user has chosen for sending and for a new line', async () => {
    const only = (wanted: { ctrlKey?: boolean; shiftKey?: boolean }) => ({
      matches: (event: KeyboardEvent) => event.key === 'Enter' && event.ctrlKey === (wanted.ctrlKey ?? false) && event.shiftKey === (wanted.shiftKey ?? false),
    });
    setComposerKeymapResolver((action) => ({ send: only({ ctrlKey: true }), newline: only({}), swallow: only({ shiftKey: true }) })[action]);
    const page = await open();
    await page.type('one');
    await pressKey('Enter');
    await page.type('two');
    await pressKey('Enter', { shiftKey: true });
    await page.type(' and more');
    expect(page.text()).toBe('one\ntwo and more');
    expect(page.on.submit).not.toHaveBeenCalled();
    await pressKey('Enter', { ctrlKey: true });
    expect(page.on.submit.mock.calls.map(([payload]) => payload.text)).toEqual(['one\ntwo and more']);
  });

  it('is kept in front of words that are added from elsewhere', async () => {
    const page = await open();
    page.composer.fillDraft('added', 'append');
    await settle();
    expect(page.text()).toBe('added');
    page.composer.fillDraft('more', 'append');
    await settle();
    expect(page.text()).toBe('added more');
    page.composer.fillDraft('last\n');
    await settle();
    page.composer.fillDraft('line', 'append');
    await settle();
    expect(page.text()).toBe('last\nline');
  });

  it('is not sent while an input method is still composing', async () => {
    vi.useFakeTimers();
    const page = await open();
    page.composer.fillDraft('ni hao');
    await settle();
    field().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    await pressKey('Enter');
    field().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await pressKey('Enter');
    expect(page.on.submit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await pressKey('Enter');
    expect(page.on.submit).toHaveBeenCalledTimes(1);
  });
});

describe('on a phone', () => {
  const sheet = (key: string) => screen.queryByRole('dialog', { name: msg(key) });
  const search = (key: string) => {
    const found = queryAllByRole(document.body, 'combobox').find((el) => el instanceof HTMLInputElement && el.placeholder === msg(key));
    if (found === undefined) throw new Error('The search box is missing');
    return found as HTMLInputElement;
  };
  const pressIn = async (box: HTMLInputElement, ...names: string[]): Promise<void> => {
    for (const name of names) {
      expect([name, press(box, name).defaultPrevented]).toEqual([name, true]);
      await settle();
    }
  };

  beforeEach(() => installComposerBrowser({ mobile: true }));

  it('searches commands in a sheet and runs the one that is tapped', async () => {
    const page = await open();
    await page.type('/');
    expect(sheet('composer.slashSheetTitle')).not.toBeNull();
    await pressIn(search('composer.slashSearchPlaceholder'), 'ArrowDown', 'ArrowDown', 'ArrowUp');
    expect(highlighted()).toBe('plan');
    typeInto(search('composer.slashSearchPlaceholder'), 'exp');
    await settle();
    expect(highlighted()).toBe('export');
    expect(page.text()).toBe('/exp');
    await pick('export');
    expect(page.on.command.mock.calls).toEqual([[{ cmd: '/export', attachments: [] }]]);
    expect(page.text()).toBe('');
    await eventually(() => expect(sheet('composer.slashSheetTitle')).toBeNull());
  });

  it('searches files in a sheet, and closing it keeps the text', async () => {
    const page = await open();
    await page.type('see @');
    expect(sheet('composer.mentionSheetTitle')).not.toBeNull();
    typeInto(search('composer.mentionSearchPlaceholder'), 'read');
    await eventually(() => expect(optionNames()).toEqual(['readme.md']));
    expect(page.text()).toBe('see @read');
    typeInto(search('composer.mentionSearchPlaceholder'), 'doc');
    await eventually(() => expect(optionNames()).toEqual(['docs']));
    await pressIn(search('composer.mentionSearchPlaceholder'), 'Tab');
    expect(page.text()).toBe('see @docs/');
    typeInto(search('composer.mentionSearchPlaceholder'), '');
    await eventually(() => expect(optionNames()).toEqual(['readme.md', 'docs', 'my notes.md']));
    await pressIn(search('composer.mentionSearchPlaceholder'), 'ArrowUp', 'ArrowDown');
    expect(highlighted()).toBe('readme.md');
    await pick('readme.md');
    expect(page.text()).toBe('see [readme.md](src/readme.md) ');
    await page.type('/');
    expect(options().length).toBeGreaterThan(0);
    await pressIn(search('composer.slashSearchPlaceholder'), 'Escape');
    await eventually(() => expect(sheet('composer.slashSheetTitle')).toBeNull());
    expect(page.text()).toBe('see [readme.md](src/readme.md) /');
    page.composer.fillDraft('');
    await settle();
    await page.type('@');
    await pressIn(search('composer.mentionSearchPlaceholder'), 'Escape');
    await eventually(() => expect(sheet('composer.mentionSheetTitle')).toBeNull());
    expect(page.text()).toBe('@');
    expect(page.on.submit).not.toHaveBeenCalled();
  });

  it('opens what can be added in a sheet with commands and mentions', async () => {
    const page = await open();
    screen.getByRole('button', { name: msg('composer.addMenu') }).click();
    await settle();
    expect(screen.queryAllByRole('menuitem')).not.toHaveLength(0);
    press(document.body, 'Escape');
    await eventually(() => expect(screen.queryAllByRole('menuitem')).toHaveLength(0));
    expect(page.updateSession).not.toHaveBeenCalled();
    screen.getByRole('button', { name: msg('composer.addMenu') }).click();
    await settle();
    screen.getByRole('menuitem', { name: containing(msg('status.swarmLabel')) }).click();
    await settle();
    expect(page.updateSession.mock.calls).toEqual([[page.sessionId, { swarmMode: true, towerMode: false }]]);
    await eventually(() => expect(screen.queryAllByRole('menuitem')).toHaveLength(0));
  });
});
