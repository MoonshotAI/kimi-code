// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { containing, msg, nextMillisecond, pointerDown, press, screen, settle, typeInto, within } from './features/helpers/dom';
import { DaemonApiError, type AppSession, type KimiWebApi } from '../../src/renderer/core/api';
import { useActiveSession } from '../../src/renderer/client/composables';
import { animationsDone, buttonNear, chat, choose, closeSidebar, entries, eventually, menuGone, openSidebar, order, project, rightClick, titled, typeKey } from './sidebarRig';

const web = project('web');
const api = project('api');

const updateSession = vi.fn<KimiWebApi['updateSession']>();

function refused(message: string, code = 50001): DaemonApiError {
  return new DaemonApiError({ code, msg: message, requestId: 'req-1', details: undefined });
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  updateSession.mockReset().mockImplementation(async (id) => ({ id }) as never);
});

afterEach(() => {
  closeSidebar();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function twoChats(scripted: Partial<KimiWebApi> = {}, overrides: Partial<AppSession> = {}) {
  const login = chat('Fix login', web, overrides);
  const cache = chat('Add cache', web);
  const rig = await openSidebar({ workspaces: [web, api], sessions: [login, cache], api: { updateSession, ...scripted } });
  return { ...rig, login, cache };
}

function nameField(): HTMLInputElement {
  return screen.getByRole('textbox') as HTMLInputElement;
}

async function openArmed(open: () => void): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  open();
  await settle();
  vi.runAllTimers();
  vi.useRealTimers();
}

async function startRename(title: string): Promise<HTMLInputElement> {
  titled(title).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await settle();
  return nameField();
}

describe('renaming a session in the sidebar', () => {
  it('renames the chosen session from its menu and leaves the others alone', async () => {
    const { login, emitted } = await twoChats();

    await choose(await rightClick(titled('Fix login')), 'Rename');
    await menuGone();
    const field = nameField();
    expect(field.value).toBe('Fix login');
    expect(document.activeElement).toBe(field);
    expect(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)).toBe('Fix login');
    field.click();
    typeInto(field, '  Fix the login page ');
    await typeKey('Enter');

    expect(updateSession.mock.calls).toEqual([[login.id, { title: 'Fix the login page' }]]);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(order(['Fix login', 'Fix the login page', 'Add cache'])).toEqual(['Fix the login page', 'Add cache']);
    expect(emitted).toEqual([]);
  });

  it.each([
    ['is cancelled with Escape', 'Something else', 'Escape'],
    ['is unchanged', 'Fix login', 'Enter'],
    ['is blank', '   ', 'Enter'],
  ])('keeps the old name when the new one %s', async (_case, value, key) => {
    await twoChats();
    typeInto(await startRename('Fix login'), value);
    await typeKey(key);

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(order(['Fix login', 'Add cache'])).toEqual(['Fix login', 'Add cache']);
    expect(updateSession).not.toHaveBeenCalled();
  });

  it.each(['Enter', 'Escape'])('leaves the name field open while %s belongs to the input method', async (key) => {
    await twoChats();
    typeInto(await startRename('Fix login'), '登录');
    expect(nameField().closest('[draggable="true"]')).toBeNull();
    await typeKey(key, { isComposing: true });

    expect(nameField().value).toBe('登录');
    expect(updateSession).not.toHaveBeenCalled();
  });

  it.each([
    ['clicking elsewhere', () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))],
    ['leaving the field', () => nameField().blur()],
  ])('saves the new name once when %s', async (_case, leave) => {
    const { cache } = await twoChats();
    const field = await startRename('Add cache');
    typeInto(field, 'Add a cache');
    field.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(updateSession).not.toHaveBeenCalled();

    leave();
    await settle();

    expect(updateSession.mock.calls).toEqual([[cache.id, { title: 'Add a cache' }]]);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([
    ['Enter', 1],
    ['Escape', 0],
  ])('does not save again when the field loses the focus right after %s', async (key, saves) => {
    await twoChats();
    const field = await startRename('Fix login');
    typeInto(field, 'Fix the login page');
    press(field, key);
    field.blur();
    await settle();

    expect(updateSession).toHaveBeenCalledTimes(saves);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps the browser menu for the name field instead of opening the session menu', async () => {
    await twoChats();
    const field = await startRename('Fix login');
    const onField = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    field.dispatchEvent(onField);
    await settle();

    expect(onField.defaultPrevented).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();

    const onRow = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    titled('Add cache').dispatchEvent(onRow);
    await settle();
    expect(onRow.defaultPrevented).toBe(true);
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('says why a rename failed and keeps the old name', async () => {
    updateSession.mockRejectedValue(refused('disk is full'));
    await twoChats();
    typeInto(await startRename('Fix login'), 'Fix the login page');
    await typeKey('Enter');

    await eventually(() => expect(screen.getByText(containing('disk is full'))).toBeTruthy());
    expect(order(['Fix login', 'Fix the login page'])).toEqual(['Fix login']);
  });
});

describe('generating a session name', () => {
  function pendingTitle() {
    const replies: Array<(title: string | null) => void> = [];
    const generateSessionTitle = vi.fn<KimiWebApi['generateSessionTitle']>(
      () => new Promise((resolve) => { replies.push(resolve); }),
    );
    return { generateSessionTitle, reply: (title: string | null) => replies.shift()!(title) };
  }

  it('fills in the generated name, saves only what the user changes and ignores keys while it waits', async () => {
    const { generateSessionTitle, reply } = pendingTitle();
    const { cache } = await twoChats({ generateSessionTitle });
    await startRename('Add cache');

    screen.getByLabel(msg('sidebar.genTitle')).click();
    await settle();
    expect(generateSessionTitle.mock.calls).toEqual([[cache.id, { force: true, source: 'digest' }]]);
    expect(nameField().readOnly).toBe(true);
    expect(nameField().value).toBe('');
    expect((screen.getByLabel(msg('sidebar.genTitle')) as HTMLButtonElement).disabled).toBe(true);
    await typeKey('Enter');
    nameField().blur();
    await settle();
    expect(nameField().readOnly).toBe(true);

    reply('Response cache');
    await eventually(() => expect(nameField().value).toBe('Response cache'));
    await settle();
    expect(nameField().readOnly).toBe(false);
    expect(document.activeElement).toBe(nameField());
    expect([nameField().selectionStart, nameField().selectionEnd]).toEqual([0, 'Response cache'.length]);
    await typeKey('Enter');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(updateSession).not.toHaveBeenCalled();

    await startRename('Add cache');
    screen.getByLabel(msg('sidebar.genTitle')).click();
    await settle();
    reply('Response cache');
    await eventually(() => expect(nameField().value).toBe('Response cache'));
    typeInto(nameField(), 'Response cache v2');
    await typeKey('Enter');
    expect(updateSession.mock.calls).toEqual([[cache.id, { title: 'Response cache v2' }]]);
  });

  it('puts the typed name back and explains it when no name can be generated', async () => {
    const { generateSessionTitle, reply } = pendingTitle();
    await twoChats({ generateSessionTitle });
    typeInto(await startRename('Fix login'), 'Half typed');
    screen.getByLabel(msg('sidebar.genTitle')).click();
    await settle();

    reply(null);

    await eventually(() => expect(nameField().value).toBe('Half typed'));
    expect(screen.getByText(msg('sidebar.genTitleUnavailable'))).toBeTruthy();
  });

  it.each([
    ['Escape', () => typeKey('Escape')],
    ['a click elsewhere', async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      await settle();
    }],
  ])('drops a name that arrives after %s closed the field', async (_case, leave) => {
    const { generateSessionTitle, reply } = pendingTitle();
    await twoChats({ generateSessionTitle });
    typeInto(await startRename('Fix login'), 'Half typed');
    screen.getByLabel(msg('sidebar.genTitle')).click();
    await settle();

    await leave();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect((await startRename('Fix login')).readOnly).toBe(false);
    expect(nameField().value).toBe('Fix login');
    await typeKey('Escape');
    reply('Late name');
    await settle(10);

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(order(['Fix login', 'Half typed', 'Late name'])).toEqual(['Fix login']);
    expect(updateSession).not.toHaveBeenCalled();

    typeInto(await startRename('Fix login'), 'Late name');
    await typeKey('Enter');
    expect(updateSession.mock.calls.map(([, input]) => input)).toEqual([{ title: 'Late name' }]);
  });

  it('saves an earlier suggestion that is typed by hand after another one was given up', async () => {
    const { generateSessionTitle, reply } = pendingTitle();
    const { login } = await twoChats({ generateSessionTitle });
    await startRename('Fix login');
    screen.getByLabel(msg('sidebar.genTitle')).click();
    await settle();
    reply('Login page');
    await eventually(() => expect(nameField().value).toBe('Login page'));
    screen.getByLabel(msg('sidebar.genTitle')).click();
    await settle();
    await typeKey('Escape');

    typeInto(await startRename('Fix login'), 'Login page');
    await typeKey('Enter');

    expect(updateSession.mock.calls).toEqual([[login.id, { title: 'Login page' }]]);
  });

  it('offers no generated name when automatic naming is turned off', async () => {
    await twoChats({ getConfig: async () => ({ providers: {}, autoSessionTitle: false }) as never });
    await startRename('Fix login');

    expect(screen.queryAllByLabel(msg('sidebar.genTitle'))).toEqual([]);
  });
});

describe('the emoji in front of a session name', () => {
  function picker(): HTMLElement {
    return screen.getByRole('dialog', { name: 'Pick an emoji' });
  }

  async function pickerGone(): Promise<void> {
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
  }

  it('is set from the menu, swapped from the row and taken away again', async () => {
    const { login, cache, emitted } = await twoChats();

    await choose(await rightClick(titled('Fix login')), 'Set Emoji…');
    await menuGone();
    expect((within(picker()).getByRole('button', { name: 'Remove emoji' }) as HTMLButtonElement).disabled).toBe(true);
    within(picker()).getAllByRole('button', { name: '🚀' })[0]!.click();
    await pickerGone();
    expect(updateSession.mock.calls).toEqual([[login.id, { title: '🚀 Fix login' }]]);

    updateSession.mockClear();
    screen.getByLabel('Set Emoji…').click();
    await settle();
    typeInto(within(picker()).getByRole('textbox') as HTMLInputElement, 'bug');
    await settle();
    within(picker()).getAllByRole('button', { name: '🐛' })[0]!.click();
    await pickerGone();
    expect(updateSession.mock.calls).toEqual([[login.id, { title: '🐛 Fix login' }]]);

    updateSession.mockClear();
    screen.getByLabel('Set Emoji…').click();
    await settle();
    within(picker()).getAllByRole('button', { name: '🐛' })[0]!.click();
    await pickerGone();
    expect(updateSession).not.toHaveBeenCalled();

    screen.getByLabel('Set Emoji…').click();
    await settle();
    within(picker()).getByRole('button', { name: 'Remove emoji' }).click();
    await pickerGone();
    expect(updateSession.mock.calls).toEqual([[login.id, { title: 'Fix login' }]]);
    expect(screen.queryAllByLabel('Set Emoji…')).toEqual([]);
    expect(updateSession.mock.calls.some(([id]) => id === cache.id)).toBe(false);
    expect(emitted).toEqual([]);
  });

  it('cannot be removed when it is the whole name', async () => {
    await twoChats({}, { title: '🚀' });
    screen.getByLabel('Set Emoji…').click();
    await settle();

    expect((within(picker()).getByRole('button', { name: 'Remove emoji' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ['Escape', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
    ['a click elsewhere', () => pointerDown(document.body)],
    ['a second click on the emoji', () => screen.getByLabel('Set Emoji…').click()],
    ['a window resize', () => window.dispatchEvent(new Event('resize'))],
  ])('stays when %s closes the picker', async (_case, close) => {
    await twoChats({}, { title: '🚀 Fix login' });
    await openArmed(() => screen.getByLabel('Set Emoji…').click());
    pointerDown(within(picker()).getByRole('textbox'));
    pointerDown(screen.getByLabel('Set Emoji…'));
    picker().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
    await animationsDone();
    expect(picker()).toBeTruthy();

    close();
    await pickerGone();

    expect(updateSession).not.toHaveBeenCalled();
    expect(screen.getByLabel('Set Emoji…').textContent).toBe('🚀');
  });

  it('stays the same when it is picked again although no space follows it', async () => {
    await twoChats({}, { title: '🚀Fix login' });
    screen.getByLabel('Set Emoji…').click();
    await settle();
    within(picker()).getAllByRole('button', { name: '🚀' })[0]!.click();
    await pickerGone();

    expect(updateSession).not.toHaveBeenCalled();
  });

  it('keeps the picker open while the user types and takes the Escape that closes it', async () => {
    await twoChats({}, { title: '🚀 Fix login' });
    const elsewhere: string[] = [];
    const onKey = (event: KeyboardEvent) => { elsewhere.push(event.key); };
    document.addEventListener('keydown', onKey);
    screen.getByLabel('Set Emoji…').click();
    await settle();
    await nextMillisecond();

    press(document.body, 'b');
    press(within(picker()).getByRole('textbox'), 'b');
    await animationsDone();
    expect(picker()).toBeTruthy();
    expect(elsewhere).toEqual(['b']);

    expect(press(document.body, 'Escape').defaultPrevented).toBe(true);
    await pickerGone();
    expect(elsewhere).toEqual(['b']);

    expect(press(document.body, 'Escape').defaultPrevented).toBe(false);
    document.removeEventListener('keydown', onKey);
    expect(elsewhere).toEqual(['b', 'Escape']);
  });

  it('closes the menu and the details of the session when the picker opens from the row', async () => {
    await twoChats({}, { title: '🚀 Fix login' });
    const row = screen.getByLabel('Set Emoji…').closest('[draggable="true"]')!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    row.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(500);
    expect(order(['/code/web'])).toEqual(['/code/web']);
    screen.getByLabel('Set Emoji…').click();
    await settle();
    vi.useRealTimers();
    expect(picker()).toBeTruthy();
    expect(order(['/code/web'])).toEqual([]);
    screen.getByLabel('Set Emoji…').click();
    await pickerGone();

    await rightClick(titled('Add cache'));
    window.dispatchEvent(new Event('resize'));
    await menuGone();
    await rightClick(screen.getByLabel('Set Emoji…'));
    screen.getByLabel('Set Emoji…').click();
    await menuGone();
    expect(picker()).toBeTruthy();
  });

  describe('is picked next to where it was asked for', () => {
    function place(): string[] {
      const { left, top, transformOrigin } = picker().style;
      return [left, top, transformOrigin];
    }

    function sized(width: number, height: number): void {
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width);
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height);
    }

    function clickAt(target: HTMLElement, clientX: number, clientY: number): void {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX, clientY }));
    }

    beforeEach(() => {
      sized(280, 320);
      vi.stubGlobal('innerWidth', 1000);
      vi.stubGlobal('innerHeight', 800);
    });

    it.each([
      ['below the pointer', { clientX: 100, clientY: 50 }, ['100px', '54px', '0px top']],
      ['above the pointer near the bottom of the window', { clientX: 100, clientY: 700 }, ['100px', '376px', '0px bottom']],
      ['inside the window near its right edge', { clientX: 950, clientY: 50 }, ['712px', '54px', '238px top']],
      ['inside the window near its left edge', { clientX: 3, clientY: 50 }, ['8px', '54px', '0px top']],
      ['with its last row still inside the window', { clientX: 100, clientY: 468 }, ['100px', '472px', '0px top']],
      ['above the pointer when one pixel is missing', { clientX: 100, clientY: 469 }, ['100px', '145px', '0px bottom']],
    ])('%s', async (_case, at, expected) => {
      await twoChats({}, { title: '🚀 Fix login' });
      clickAt(screen.getByLabel('Set Emoji…'), at.clientX, at.clientY);
      await settle();

      expect(place()).toEqual(expected);
    });

    it('from the top of a window that is too low for it', async () => {
      vi.stubGlobal('innerHeight', 300);
      await twoChats({}, { title: '🚀 Fix login' });
      clickAt(screen.getByLabel('Set Emoji…'), 100, 200);
      await settle();

      expect(place()).toEqual(['100px', '8px', '0px bottom']);
    });

    it('at the emoji or the menu when the keyboard is used', async () => {
      await twoChats({}, { title: '🚀 Fix login' });
      const emoji = screen.getByLabel('Set Emoji…');
      emoji.getBoundingClientRect = () => new DOMRect(40, 200, 16, 20);
      emoji.click();
      await settle();
      expect(place()).toEqual(['40px', '224px', 'left top']);
      emoji.click();
      await pickerGone();

      const menu = await rightClick(titled('Add cache'));
      menu.getBoundingClientRect = () => new DOMRect(60, 300, 200, 100);
      await choose(menu, 'Set Emoji…');
      expect(place()).toEqual(['60px', '404px', 'left top']);
    });

    it('at the pointer when it comes from the menu', async () => {
      await twoChats();
      const menu = await rightClick(titled('Add cache'));
      clickAt(within(menu).getByRole('menuitem', { name: 'Set Emoji…' }), 120, 90);
      await settle();

      expect(place()).toEqual(['120px', '94px', '0px top']);
    });
  });
});

describe('the menu of a session', () => {
  it('lists what can be done with an open session and closes without doing any of it', async () => {
    await twoChats();
    await openArmed(() => void rightClick(titled('Fix login')));
    const menu = screen.getByRole('menu');

    expect(entries(menu)).toEqual([
      'Set Emoji…', 'Mark as unread', 'Fork session', 'Reload session', 'Pin', 'Archive', 'Rename',
      'Copy session ID', 'Export session', 'Delete',
    ]);
    pointerDown(within(menu).getByRole('menuitem', { name: 'Delete' }));
    await animationsDone();
    expect(screen.queryByRole('menu')).toBe(menu);

    pointerDown(document.body);
    await menuGone();
    expect(order(['Fix login', 'Add cache'])).toEqual(['Fix login', 'Add cache']);

    await rightClick(titled('Fix login'));
    window.dispatchEvent(new Event('resize'));
    await menuGone();
  });

  it('forks the session and goes to the copy', async () => {
    const copy = chat('Fix login (fork)', web);
    const forkSession = vi.fn<KimiWebApi['forkSession']>(async () => copy);
    const { cache } = await twoChats({ forkSession });

    await choose(await rightClick(titled('Add cache')), 'Fork session');

    expect(forkSession.mock.calls).toEqual([[cache.id, { turnIndex: undefined }]]);
    await eventually(() => expect(useActiveSession().activeSessionId.value).toBe(copy.id));
    expect(order(['Fix login (fork)'])).toEqual(['Fix login (fork)']);
  });

  it('reloads the session and confirms it', async () => {
    const reloadSession = vi.fn<KimiWebApi['reloadSession']>();
    const { cache } = await twoChats({ reloadSession });
    reloadSession.mockResolvedValue({ ...cache, title: 'Add cache (reloaded)' });

    await choose(await rightClick(titled('Add cache')), 'Reload session');

    await eventually(() => expect(titled('Session reloaded.')).toBeTruthy());
    expect(reloadSession.mock.calls).toEqual([[cache.id]]);
    expect(order(['Fix login', 'Add cache', 'Add cache (reloaded)'])).toEqual(['Fix login', 'Add cache (reloaded)']);
  });

  it('downloads the exported session and says when it is done', async () => {
    const saved: string[] = [];
    const onDownload = (event: Event) => {
      event.preventDefault();
      saved.push(`${(event.target as HTMLAnchorElement).href} ${(event.target as HTMLAnchorElement).download}`);
    };
    document.addEventListener('click', onDownload);
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:zip', revokeObjectURL: () => {} }));
    const exportSession = vi.fn<KimiWebApi['exportSession']>(async () => ({ blob: new Blob(['zip']), fileName: 'cache.zip' }));
    const { cache } = await twoChats({ exportSession });
    const menu = await rightClick(titled('Add cache'));
    saved.length = 0;

    await choose(menu, 'Export session');
    await eventually(() => expect(screen.getByText(msg('commands.export.done'))).toBeTruthy());
    document.removeEventListener('click', onDownload);

    expect(exportSession.mock.calls.map(([id]) => id)).toEqual([cache.id]);
    expect(saved).toEqual(['blob:zip cache.zip']);
  });

  it.each([
    ['session ID', (id: string) => id],
    ['session link', (id: string) => `kimi-code://sessions/${id}`],
  ])('confirms a copied %s in place and closes after a moment', async (what, copied) => {
    vi.stubGlobal('kimiDesktop', { sessionLinksSupported: true, getUpdateStatus: async () => ({ state: 'idle' }), onUpdateStatus: () => () => {} });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText }, userAgent: navigator.userAgent });
    const { cache } = await twoChats();
    const menu = await rightClick(titled('Add cache'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    expect(entries(menu)).toEqual(expect.arrayContaining(['Copy session ID', 'Copy session link']));
    await choose(menu, `Copy ${what}`);
    expect(writeText.mock.calls).toEqual([[copied(cache.id)]]);
    expect(entries(menu).filter((entry) => entry === 'Copied')).toHaveLength(1);
    expect(entries(menu)).not.toContain(`Copy ${what}`);

    vi.runAllTimers();
    vi.useRealTimers();
    await menuGone();
    expect(entries(await rightClick(titled('Add cache')))).toContain(`Copy ${what}`);
  });

  it('says so when copying failed', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('denied'); } }, userAgent: navigator.userAgent });
    await twoChats();
    const menu = await rightClick(titled('Add cache'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    await choose(menu, 'Copy session ID');

    expect(entries(menu)).toContain('Copy failed');
    vi.runAllTimers();
    vi.useRealTimers();
    await menuGone();
    expect(entries(await rightClick(titled('Add cache')))).toContain('Copy session ID');
  });

  it('deletes only after the question is answered with yes', async () => {
    const deleteSession = vi.fn<KimiWebApi['deleteSession']>(async () => ({ deleted: true }));
    const { cache } = await twoChats({ deleteSession });

    await choose(await rightClick(titled('Add cache')), 'Delete');
    await menuGone();
    const question = screen.getByRole('dialog', { name: 'Delete session' });
    expect(within(question).getByText(containing('"Add cache"'))).toBeTruthy();
    within(question).getByRole('button', { name: 'Cancel' }).click();
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteSession).not.toHaveBeenCalled();

    await choose(await rightClick(titled('Add cache')), 'Delete');
    screen.getByRole('button', { name: 'Permanently delete' }).click();
    await eventually(() => expect(titled('Session deleted')).toBeTruthy());

    expect(deleteSession.mock.calls).toEqual([[cache.id]]);
    expect(order(['Fix login', 'Add cache'])).toEqual(['Fix login']);
  });
});

describe('archiving a session', () => {
  it.each([
    ['the button on the row', async () => buttonNear('Add cache', 'Archive').click()],
    ['the menu', async () => choose(await rightClick(titled('Add cache')), 'Archive')],
  ])('moves it out of the list from %s and brings it back with Undo', async (_case, archive) => {
    const archiveSession = vi.fn<KimiWebApi['archiveSession']>(async () => ({ archived: true }) as never);
    const restoreSession = vi.fn<KimiWebApi['restoreSession']>();
    const { cache, emitted } = await twoChats({ archiveSession, restoreSession });
    restoreSession.mockResolvedValue(cache);

    await archive();
    await eventually(() => expect(order(['Fix login', 'Add cache'])).toEqual(['Fix login']));
    expect(archiveSession.mock.calls).toEqual([[cache.id]]);
    expect(emitted).toEqual([]);

    screen.getByRole('button', { name: 'Undo' }).click();
    await eventually(() => expect(order(['Fix login', 'Add cache'])).toEqual(['Fix login', 'Add cache']));
    expect(restoreSession.mock.calls).toEqual([[cache.id]]);
    await eventually(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
  });

  it('keeps the session and shows the reason when the server refuses', async () => {
    await twoChats({ archiveSession: async () => { throw refused('session is locked'); } });

    await choose(await rightClick(titled('Add cache')), 'Archive');
    await menuGone();

    await eventually(() => expect(screen.getByText(containing('session is locked'))).toBeTruthy());
    expect(order(['Fix login', 'Add cache'])).toEqual(['Fix login', 'Add cache']);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});

describe('sessions outside their project', () => {
  type Setup = { scene: (chats: AppSession[]) => Parameters<typeof openSidebar>[0]; show?: () => Promise<void> };

  async function showDone(): Promise<void> {
    screen.getByRole('tab', { name: 'Done' }).click();
    await settle();
  }

  async function showFlat(): Promise<void> {
    screen.getByLabel('List options').click();
    await settle();
    await choose(screen.getByRole('menu'), 'Flat list');
    await menuGone();
  }

  const lists: Array<[string, Setup]> = [
    ['in the pinned section', { scene: (sessions) => ({ sessions, pinnedSessions: sessions.map((session) => session.id) }) }],
    ['in the flat list', { scene: (sessions) => ({ sessions }), show: showFlat }],
    ['among the finished ones', {
      scene: (sessions) => ({ archived: sessions.map((session) => ({ ...session, archived: true })), tabs: true }),
      show: showDone,
    }],
    ['in the flat list of finished ones', {
      scene: (sessions) => ({ archived: sessions.map((session) => ({ ...session, archived: true })), tabs: true }),
      show: async () => { await showFlat(); await showDone(); },
    }],
  ];

  it.each(lists)('can be opened, renamed, forked, exported and deleted %s', async (_case, { scene, show }) => {
    const chats = [chat('Fix login', web), chat('Add cache', web)];
    const cache = chats[1]!;
    const forkSession = vi.fn<KimiWebApi['forkSession']>(async () => { throw refused('cannot fork'); });
    const exportSession = vi.fn<KimiWebApi['exportSession']>(async () => { throw refused('cannot export'); });
    const deleteSession = vi.fn<KimiWebApi['deleteSession']>(async () => ({ deleted: true }));
    const generateSessionTitle = vi.fn<KimiWebApi['generateSessionTitle']>(async () => 'Response cache');
    const { emitted } = await openSidebar({
      workspaces: [web],
      ...scene(chats),
      api: { updateSession, forkSession, exportSession, deleteSession, generateSessionTitle },
    });
    await show?.();

    titled('Add cache').click();
    expect(emitted).toEqual([['select', { sessionId: cache.id, source: 'sidebar' }]]);
    await startRename('Add cache');
    expect(nameField().closest('[draggable="true"]')).toBeNull();
    screen.getByLabel(msg('sidebar.genTitle')).click();
    await eventually(() => expect(nameField().value).toBe('Response cache'));
    typeInto(nameField(), 'Response cache v2');
    await typeKey('Enter');
    expect(updateSession.mock.calls).toEqual([[cache.id, { title: 'Response cache v2' }]]);

    const title = screen.queryByText('Response cache v2') === null ? 'Add cache' : 'Response cache v2';
    await choose(await rightClick(titled(title)), 'Fork session');
    await menuGone();
    await choose(await rightClick(titled(title)), 'Export session');
    await menuGone();
    await choose(await rightClick(titled(title)), 'Delete');
    screen.getByRole('button', { name: 'Permanently delete' }).click();
    await eventually(() => expect(order([title, 'Fix login'])).toEqual(['Fix login']));

    expect(generateSessionTitle.mock.calls.map(([id]) => id)).toEqual([cache.id]);
    expect(forkSession.mock.calls.map(([id]) => id)).toEqual([cache.id]);
    expect(exportSession.mock.calls.map(([id]) => id)).toEqual([cache.id]);
    expect(deleteSession.mock.calls).toEqual([[cache.id]]);
  });

  it.each(lists.slice(0, 2))('can be reloaded and archived %s', async (_case, { scene, show }) => {
    const chats = [chat('Fix login', web), chat('Add cache', web)];
    const cache = chats[1]!;
    const reloadSession = vi.fn<KimiWebApi['reloadSession']>(async () => cache);
    const archiveSession = vi.fn<KimiWebApi['archiveSession']>(async () => ({ archived: true }) as never);
    await openSidebar({ workspaces: [web], ...scene(chats), api: { reloadSession, archiveSession } });
    await show?.();

    await choose(await rightClick(titled('Add cache')), 'Reload session');
    await menuGone();
    buttonNear('Add cache', 'Archive').click();
    await eventually(() => expect(order(['Fix login', 'Add cache'])).toEqual(['Fix login']));

    expect(reloadSession.mock.calls).toEqual([[cache.id]]);
    expect(archiveSession.mock.calls).toEqual([[cache.id]]);
  });
});

describe('the unread mark', () => {
  it('can be set and taken away for one session', async () => {
    await twoChats();
    await choose(await rightClick(titled('Fix login')), 'Mark as unread');
    await menuGone();
    const other = await rightClick(titled('Add cache'));
    expect(entries(other)).toContain('Mark as unread');
    window.dispatchEvent(new Event('resize'));
    await menuGone();

    await choose(await rightClick(titled('Fix login')), 'Mark as read');
    await menuGone();
    expect(entries(await rightClick(titled('Fix login')))).toContain('Mark as unread');
  });
});
