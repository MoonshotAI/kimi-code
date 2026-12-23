// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const client = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('../../../src/renderer/client/client', () => ({ useKimiWebClient: () => client.current }));
const hooks = vi.hoisted(() => ({ admin: undefined as unknown, actions: undefined as unknown, list: undefined as unknown }));
vi.mock('../../../src/renderer/client/composables', () => ({
  useSessionAdmin: () => hooks.admin,
  useSessionActions: () => hooks.actions,
}));
vi.mock('../../../src/renderer/client/stores', () => ({ sessionListStore: () => hooks.list }));

import type { AppSession } from '../../../src/renderer/core/api';
import SessionAdminTable from '../../../src/renderer/features/admin/SessionAdminTable.vue';
import { cleanup, getByRole, msg, press, queryByRole, render, screen, settle, typeInto } from './helpers/dom';

const session = (id: string, archived = false): AppSession =>
  ({
    id,
    title: `Title of ${id}`,
    cwd: '/work',
    archived,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  }) as AppSession;

const items = [session('open-1'), session('open-2'), session('done-1', true), session('done-2', true)];
const archiveSessions = vi.fn<(ids: string[]) => void>();
const restoreSessions = vi.fn<(ids: string[]) => void>();

function makeAdmin() {
  const state = reactive({
    selectedIds: new Map<string, boolean>(),
    allMatching: false,
    materializingAll: false,
  });
  return {
    state,
    selectedIdsByArchived: (archived: boolean) =>
      [...state.selectedIds].filter(([, done]) => done === archived).map(([id]) => id),
    setSelection: vi.fn((entries: { id: string; archived: boolean }[]) => {
      state.selectedIds = new Map(entries.map((entry) => [entry.id, entry.archived]));
    }),
    refresh: vi.fn(async () => {}),
  };
}

function makeActions() {
  return {
    selectSession: vi.fn(async () => {}),
    forkSession: vi.fn(async () => {}),
    exportSession: vi.fn(async () => {}),
    renameSession: vi.fn(async () => {}),
  };
}

let admin: ReturnType<typeof makeAdmin>;
let fake: ReturnType<typeof makeActions>;

const row = (id: string): HTMLElement => {
  const found = getByRole(document.body, 'checkbox', { name: id }).closest('tr');
  if (found === null) throw new Error(`No row for ${id}`);
  return found;
};
const rowButton = (id: string, name: string): void => getByRole(row(id), 'button', { name: msg(name) }).click();
const choose = async (name: string, params?: Record<string, unknown>): Promise<void> => {
  screen.getByRole('menuitem', { name: msg(name, params) }).click();
  await settle();
};
const rightClick = async (id: string): Promise<void> => {
  row(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  await settle();
};
const openMore = async (id: string): Promise<void> => {
  rowButton(id, 'admin.moreActions');
  await settle();
};

beforeEach(async () => {
  archiveSessions.mockReset();
  restoreSessions.mockReset();
  admin = makeAdmin();
  fake = makeActions();
  client.current = fake;
  hooks.admin = admin;
  hooks.actions = fake;
  hooks.list = fake;
  render(SessionAdminTable, {
    items,
    total: items.length,
    loading: false,
    workspaces: [],
    batchRunning: null,
    onArchiveSessions: archiveSessions,
    onRestoreSessions: restoreSessions,
  });
  await settle();
});

afterEach(cleanup);

describe('actions on one session in the session list', () => {
  it('marks an open session done and reopens a done one from the row button', () => {
    rowButton('open-2', 'admin.markDone');
    expect(archiveSessions).toHaveBeenCalledExactlyOnceWith(['open-2']);
    expect(restoreSessions).not.toHaveBeenCalled();

    rowButton('done-1', 'admin.reopen');
    expect(restoreSessions).toHaveBeenCalledExactlyOnceWith(['done-1']);
    expect(archiveSessions).toHaveBeenCalledTimes(1);
  });

  it('forks and exports the session whose menu is open, not the one opened before it', async () => {
    await openMore('open-1');
    await choose('admin.fork');
    expect(fake.forkSession).toHaveBeenCalledExactlyOnceWith('open-1');

    await openMore('done-2');
    await choose('admin.export');
    expect(fake.exportSession).toHaveBeenCalledExactlyOnceWith('done-2');
  });

  it('opens, finishes and reopens the session that was right-clicked', async () => {
    await rightClick('open-2');
    await choose('admin.open');
    expect(fake.selectSession).toHaveBeenCalledExactlyOnceWith('open-2');

    await rightClick('open-1');
    await choose('admin.markDone');
    expect(archiveSessions).toHaveBeenCalledExactlyOnceWith(['open-1']);

    await rightClick('done-2');
    await choose('admin.reopen');
    expect(restoreSessions).toHaveBeenCalledExactlyOnceWith(['done-2']);
  });
});

describe('right-clicking several selected sessions', () => {
  const select = (...ids: string[]): void =>
    admin.setSelection(items.filter((item) => ids.includes(item.id)));

  it('finishes only the open ones and reopens only the done ones', async () => {
    select('open-1', 'open-2', 'done-1');
    await rightClick('open-1');
    await choose('admin.markDoneCount', { n: 2 });
    expect(archiveSessions).toHaveBeenCalledExactlyOnceWith(['open-1', 'open-2']);

    await rightClick('done-1');
    await choose('admin.reopenCount', { n: 1 });
    expect(restoreSessions).toHaveBeenCalledExactlyOnceWith(['done-1']);
  });

  it('acts on the clicked session alone when it is not one of the selected ones', async () => {
    select('open-1', 'done-1');
    await rightClick('open-2');
    await choose('admin.markDone');
    expect(archiveSessions).toHaveBeenCalledExactlyOnceWith(['open-2']);
  });
});

describe('renaming a session in the session list', () => {
  const nameField = (): HTMLInputElement | null => queryByRole(document.body, 'textbox') as HTMLInputElement | null;
  const startRenaming = async (id: string, title: string): Promise<HTMLInputElement> => {
    await openMore(id);
    await choose('admin.rename');
    const field = nameField();
    if (field === null) throw new Error('The name field did not open');
    expect(field.value).toBe(`Title of ${id}`);
    typeInto(field, title);
    return field;
  };

  it('puts the cursor in the name field with the current name selected', async () => {
    await openMore('open-2');
    await choose('admin.rename');
    const field = nameField();
    expect(document.activeElement).toBe(field);
    expect(field?.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)).toBe('Title of open-2');
  });

  it('saves the trimmed name for that session on Enter and refreshes the list', async () => {
    press(await startRenaming('open-2', '  Release notes '), 'Enter');
    await settle();
    expect(fake.renameSession).toHaveBeenCalledExactlyOnceWith('open-2', 'Release notes');
    expect(admin.refresh).toHaveBeenCalledTimes(1);
    expect(nameField()).toBeNull();
  });

  it.each(['Enter', 'Escape'])('keeps the name field open when %s goes to the input method', async (key) => {
    const field = await startRenaming('open-2', 'Release notes');
    field.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true }));
    await settle();
    expect(nameField()?.value).toBe('Release notes');
    expect(fake.renameSession).not.toHaveBeenCalled();

    press(field, 'Enter');
    await settle();
    expect(fake.renameSession).toHaveBeenCalledExactlyOnceWith('open-2', 'Release notes');
  });

  it.each([
    ['Escape is pressed', 'Release notes', 'Escape'],
    ['the name is empty', '   ', 'Enter'],
    ['the name is unchanged', 'Title of open-2', 'Enter'],
  ])('keeps the old name when %s', async (_case, title, key) => {
    press(await startRenaming('open-2', title), key);
    await settle();
    expect(nameField()).toBeNull();
    expect(fake.renameSession).not.toHaveBeenCalled();
  });
});
