// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ShortcutsPanel from '../../src/renderer/components/settings/ShortcutsPanel.vue';
import { resetAllShortcutBindings, resolvedBinding } from '../../src/renderer/composables/useShortcuts';
import { cleanup, getByRole, msg, queryByRole, render, settle, textOf, typeInto } from './features/helpers/dom';

let host: HTMLElement;
let platform: ReturnType<typeof vi.spyOn>;
const setMenuSuspended = vi.fn<(suspended: boolean) => void>();
const setMenuShortcuts = vi.fn<(bindings: Record<string, string | null>) => void>();
const setGlobalShortcutSuspended = vi.fn(async (suspended: boolean) => suspended);

const title = (action: string) => msg(`shortcuts.actions.${action}.label`);
const rows = () => [...host.querySelectorAll<HTMLElement>('.sc-row')];
const rowOf = (action: string): HTMLElement => {
  const found = rows().find((row) => textOf(row).startsWith(title(action)));
  if (found === undefined) throw new Error(`No row for ${action}`);
  return found;
};
const keysOf = (action: string) => [...rowOf(action).querySelectorAll('kbd')].map(textOf).join(' ');
const act = async (action: string, label: string): Promise<void> => {
  getByRole(rowOf(action), 'button', { name: msg(label) }).click();
  await settle();
};
const send = async (type: 'keydown' | 'keyup', init: KeyboardEventInit): Promise<void> => {
  document.body.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  await settle();
};
const hit = (init: KeyboardEventInit) => send('keydown', init);
const suspended = () => setMenuSuspended.mock.lastCall?.[0];

beforeEach(async () => {
  vi.stubGlobal('kimiDesktop', { setMenuSuspended, setMenuShortcuts, setGlobalShortcutSuspended });
  platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  host = render(ShortcutsPanel).host;
  await settle();
  setMenuSuspended.mockClear();
  setGlobalShortcutSuspended.mockClear();
});

afterEach(async () => {
  cleanup();
  resetAllShortcutBindings();
  await settle();
  setMenuShortcuts.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('choosing a new shortcut', () => {
  it('shows the held keys, then saves the combination for that action and its menu item', async () => {
    expect(keysOf('newSession')).toBe('Command N');
    await act('newSession', 'shortcuts.edit');
    expect(textOf(rowOf('newSession'))).toContain(msg('shortcuts.recording'));
    expect(suspended()).toBe(true);
    expect((getByRole(rowOf('openFolder'), 'button', { name: msg('shortcuts.edit') }) as HTMLButtonElement).disabled).toBe(true);

    await hit({ key: 'Control', code: 'ControlLeft', ctrlKey: true });
    expect(keysOf('newSession')).toBe('Control');
    await hit({ key: 'Shift', code: 'ShiftLeft', shiftKey: true, metaKey: true, altKey: true, ctrlKey: true });
    expect(keysOf('newSession')).toBe('Control Option Shift Command');
    await send('keyup', { key: 'Alt', shiftKey: true, metaKey: true });
    expect(keysOf('newSession')).toBe('Shift Command');

    await hit({ key: 'y', code: 'KeyY', shiftKey: true, metaKey: true });
    expect(keysOf('newSession')).toBe('Shift Command Y');
    expect(setMenuShortcuts).toHaveBeenLastCalledWith(
      expect.objectContaining({ newSession: 'shift+mod+y', openFolder: 'mod+o' }),
    );
    expect(suspended()).toBe(false);

    await hit({ key: 'u', code: 'KeyU', metaKey: true });
    await send('keyup', { key: 'u', shiftKey: true });
    expect(keysOf('newSession')).toBe('Shift Command Y');
  });

  it.each<[string, string, KeyboardEventInit, string]>([
    ['a letter alone', 'toggleSidebar', { key: 'j', code: 'KeyJ' }, msg('shortcuts.invalid')],
    ['a function key for a menu item', 'newSession', { key: 'F5', code: 'F5' }, msg('shortcuts.invalid')],
    ['a function key for the system-wide shortcut', 'summonApp', { key: 'F5', code: 'F5' }, msg('shortcuts.notGlobal')],
    ['a system shortcut', 'toggleSidebar', { key: 'c', code: 'KeyC', metaKey: true }, msg('shortcuts.reserved')],
    ['the steer shortcut', 'toggleSidebar', { key: 's', code: 'KeyS', metaKey: true }, msg('shortcuts.reservedSteer')],
    ['the find shortcut', 'toggleSidebar', { key: 'f', code: 'KeyF', metaKey: true }, msg('shortcuts.reservedFind')],
    [
      'one that another action uses',
      'toggleSidebar',
      { key: 'k', code: 'KeyK', metaKey: true },
      msg('shortcuts.conflict', { action: title('searchSessions') }),
    ],
  ])('refuses %s, keeps the old one and lets the user try again', async (_case, action, keys, message) => {
    const before = keysOf(action);
    await act(action, 'shortcuts.edit');
    await hit({ key: 'Meta', code: 'MetaLeft', metaKey: true });
    expect(keysOf(action)).toBe('Command');
    await hit(keys);
    expect(textOf(rowOf(action))).toContain(message);
    const notice = getByRole(rowOf(action), 'status');
    expect(notice.getAttribute('data-tone')).toBe('danger');
    expect(notice.querySelector('svg')?.getAttribute('data-icon')).toBe('exclamation');
    expect(textOf(rowOf(action))).toContain(msg('shortcuts.recording'));
    expect(keysOf(action)).toBe('');
    await act(action, 'common.cancel');
    expect(textOf(rowOf(action))).not.toContain(message);
    expect(queryByRole(rowOf(action), 'status')).toBeNull();
    expect(keysOf(action)).toBe(before);
    expect(suspended()).toBe(false);
  });

  it('allows the shortcut that the page-closing action owns', async () => {
    await act('closeSessionView', 'shortcuts.edit');
    await hit({ key: 'w', code: 'KeyW', metaKey: true });
    expect(keysOf('closeSessionView')).toBe('Command W');
    expect(textOf(rowOf('closeSessionView'))).not.toContain(msg('shortcuts.reserved'));
  });

  it.each<[string, () => Promise<void>]>([
    ['Escape', () => hit({ key: 'Escape', code: 'Escape' })],
    [
      'leaving the app',
      async () => {
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
      },
    ],
  ])('stops without a change on %s', async (_case, stop) => {
    await act('toggleSidebar', 'shortcuts.edit');
    expect(setGlobalShortcutSuspended.mock.calls).toEqual([[true]]);
    await stop();
    expect(suspended()).toBe(false);
    expect(setGlobalShortcutSuspended.mock.calls).toEqual([[true], [false]]);
    await hit({ key: 'y', code: 'KeyY', shiftKey: true, metaKey: true });
    expect(keysOf('toggleSidebar')).toBe('Command B');
  });

  it('gives the menu its shortcuts back when settings close during recording', async () => {
    await act('toggleSidebar', 'shortcuts.edit');
    expect(suspended()).toBe(true);
    cleanup();
    expect(suspended()).toBe(false);
    await hit({ key: 'y', code: 'KeyY', shiftKey: true, metaKey: true });
    expect(resolvedBinding('toggleSidebar')).toBe('mod+b');
  });

  it('records Ctrl on Windows and refuses AltGr and window shortcuts', async () => {
    platform.mockReturnValue('Win32');
    await act('toggleSidebar', 'shortcuts.edit');
    await hit({ key: 'Shift', code: 'ShiftLeft', shiftKey: true });
    expect(keysOf('toggleSidebar')).toBe('Shift');
    const altGr = new KeyboardEvent('keydown', { key: '€', code: 'KeyE', ctrlKey: true, altKey: true, bubbles: true });
    vi.spyOn(altGr, 'getModifierState').mockImplementation((name) => name === 'AltGraph');
    document.body.dispatchEvent(altGr);
    await settle();
    expect(textOf(rowOf('toggleSidebar'))).toContain(msg('shortcuts.invalid'));
    expect(keysOf('toggleSidebar')).toBe('');
    await hit({ key: 'F4', code: 'F4', altKey: true });
    expect(textOf(rowOf('toggleSidebar'))).toContain(msg('shortcuts.reserved'));
    await hit({ key: 'Control', code: 'ControlLeft', ctrlKey: true });
    expect(keysOf('toggleSidebar')).toBe('Ctrl');
    await hit({ key: 'j', code: 'KeyJ', ctrlKey: true });
    expect(keysOf('toggleSidebar')).toBe('Ctrl J');
    expect(resolvedBinding('toggleSidebar')).toBe('mod+j');
  });
});

describe('removing and restoring shortcuts', () => {
  const assign = async (action: string, keys: KeyboardEventInit) => {
    await act(action, 'shortcuts.edit');
    await hit(keys);
  };

  it('unassigns one action and restores its default', async () => {
    await act('toggleSidebar', 'shortcuts.unassign');
    expect(textOf(rowOf('toggleSidebar'))).toContain(msg('shortcuts.unassigned'));
    expect(keysOf('toggleSidebar')).toBe('');
    expect(queryByRole(rowOf('toggleSidebar'), 'button', { name: msg('shortcuts.unassign') })).toBeNull();
    expect(keysOf('searchSessions')).toBe('Command K');
    await act('toggleSidebar', 'shortcuts.reset');
    expect(keysOf('toggleSidebar')).toBe('Command B');
  });

  it('says which action took the default and restores everything at once', async () => {
    await assign('searchSessions', { key: 'y', code: 'KeyY', shiftKey: true, metaKey: true });
    await assign('toggleSidebar', { key: 'k', code: 'KeyK', metaKey: true });
    expect(keysOf('toggleSidebar')).toBe('Command K');
    await act('searchSessions', 'shortcuts.reset');
    const taken = msg('shortcuts.conflict', { action: title('toggleSidebar') });
    expect(textOf(rowOf('searchSessions'))).toContain(taken);
    expect(getByRole(rowOf('searchSessions'), 'status').getAttribute('data-tone')).toBe('danger');
    expect(keysOf('searchSessions')).toBe('Shift Command Y');

    await act('toggleSidebar', 'shortcuts.reset');
    await act('searchSessions', 'shortcuts.reset');
    expect(textOf(rowOf('searchSessions'))).not.toContain(taken);
    expect(keysOf('searchSessions')).toBe('Command K');

    await assign('searchSessions', { key: 'y', code: 'KeyY', shiftKey: true, metaKey: true });
    await assign('toggleSidebar', { key: 'k', code: 'KeyK', metaKey: true });
    await act('searchSessions', 'shortcuts.reset');
    getByRole(host, 'button', { name: msg('shortcuts.resetAll') }).click();
    await settle();
    expect(textOf(rowOf('searchSessions'))).not.toContain(taken);
    expect([keysOf('searchSessions'), keysOf('toggleSidebar')]).toEqual(['Command K', 'Command B']);
  });
});

it('finds shortcuts by name, description or keys', async () => {
  const search = async (text: string) => {
    typeInto(host.querySelector('input')!, text);
    await settle();
    return rows().map((row) => textOf(row).split(' ').slice(0, 2).join(' '));
  };
  await expect(search('TOGGLE SIDEBAR')).resolves.toEqual(['Toggle Sidebar']);
  await expect(search('native picker')).resolves.toEqual(['Open Folder']);
  await expect(search('⌥ ⌘ a')).resolves.toEqual(['Complete Chat']);
  await expect(search('no such thing')).resolves.toEqual([]);
});

it('highlights the matched text in names and descriptions', async () => {
  const input = host.querySelector('input')!;
  typeInto(input, 'sidebar');
  await settle();
  expect([...rowOf('toggleSidebar').querySelectorAll('mark')].map(textOf)).toEqual(['Sidebar', 'sidebar']);

  typeInto(input, 'native picker');
  await settle();
  expect([...rowOf('openFolder').querySelectorAll('mark')].map(textOf)).toEqual(['native picker']);

  typeInto(input, '');
  await settle();
  expect(rowOf('toggleSidebar').querySelector('mark')).toBeNull();
});
