// @vitest-environment jsdom
import { nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppWorktree } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client';
import { resetWorktreeManageDialogs, useWorktreeManageDialogs } from '../../../src/renderer/client/composables';
import { noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import { worktreesStore, type WorktreeRemovalItem } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi, appWorktree, memoryStorage, sessionRef, worktreeManageApi, worktreeRisk } from '../../../src/renderer/client/testing';
import {
  SettingsPageActionsKey,
  SettingsPageSubtitleKey,
} from '../../../src/renderer/features/settings/SettingsPageAction.vue';
import WorktreesPanel from '../../../src/renderer/features/settings/WorktreesPanel.vue';
import { cleanup, msg, render, screen, settle, textOf, translator, within, type Rendered } from './helpers/dom';

const MB = 1024 * 1024;
const GB = 1024 * MB;

const api = worktreeManageApi();
const dialogs = useWorktreeManageDialogs();
let rendered: Rendered;
let pageActions: HTMLElement;
let pageSubtitle: HTMLElement;
let openSession: ReturnType<typeof vi.fn>;
const trackMock = vi.fn();

function worktree(name: string, overrides: Partial<AppWorktree> = {}): AppWorktree {
  return appWorktree(name, { workspaceName: 'kimi-code-app', sizeBytes: 60 * MB, ...overrides });
}

const fixture = (): AppWorktree[] => [
  worktree('demo', {
    workspaceId: 'ws-demo',
    workspaceName: 'kimi-worktree-demo',
    repoRoot: '/code/demo',
    sessions: [sessionRef('s-demo', 'Reply hello')],
  }),
  worktree('badge', { sizeBytes: 640 * MB, sessions: [sessionRef('s-badge', 'Sidebar badge', { busy: true })] }),
  worktree('login', {
    sizeBytes: 1.1 * GB,
    sessions: [
      sessionRef('s-old', 'Old attempt', { archived: true }),
      sessionRef('s-login', 'Fix login redirect'),
      sessionRef('s-2', 'Two'),
      sessionRef('s-3', 'Three'),
    ],
  }),
  worktree('retry', { sizeBytes: 310 * MB, sessions: [sessionRef('s-retry', 'Retry requests', { archived: true })] }),
  worktree('task-3', { branch: 'tower/task-3-api-client', origin: 'external', sizeBytes: 260 * MB }),
];

function mount(options: {
  items?: AppWorktree[];
  total?: number;
  loaded?: boolean;
  removals?: WorktreeRemovalItem[];
  deleted?: Record<string, string>;
  load?: () => Promise<boolean>;
} = {}) {
  const store = worktreesStore();
  store.items = options.items ?? fixture();
  store.totalSizeBytes = options.total;
  store.loaded = options.loaded ?? true;
  store.removals = options.removals ?? [];
  store.deletedSessionTitles = options.deleted ?? {};
  const load = vi.spyOn(store, 'load').mockImplementation(options.load ?? (async () => true));
  const revalidate = vi.spyOn(store, 'revalidate').mockImplementation(options.load ?? (async () => true));
  const ensureLoaded = vi.spyOn(store, 'ensureLoaded').mockResolvedValue(true);
  const refreshSizes = vi.spyOn(store, 'refreshSizes').mockResolvedValue(true);
  const markReminded = vi.spyOn(store, 'markDiskUsageReminded');
  pageActions = document.createElement('div');
  pageSubtitle = document.createElement('div');
  rendered = render(
    WorktreesPanel,
    { onOpenSession: openSession },
    {
      provide: [
        [SettingsPageActionsKey, ref(pageActions)],
        [SettingsPageSubtitleKey, ref(pageSubtitle)],
      ],
    },
  );
  const pageTitle = document.createElement('h2');
  pageTitle.textContent = msg('worktreeManage.title');
  rendered.host.prepend(pageActions);
  rendered.host.prepend(pageSubtitle);
  rendered.host.prepend(pageTitle);
  return { store, load, revalidate, ensureLoaded, refreshSizes, markReminded };
}

const view = () => within(rendered.host);

function row(name: string): HTMLElement {
  return rendered.host.querySelector<HTMLElement>(`[data-path="/wt/${name}"]`)!;
}

const rowPaths = () => [...rendered.host.querySelectorAll('[data-path]')].map((el) => el.getAttribute('data-path'));

function rowButton(name: string, label: string): HTMLButtonElement | null {
  return within(row(name)).queryByRole('button', { name: label }) as HTMLButtonElement | null;
}

function projectToggle(project: string): HTMLElement {
  return view().getByRole('button', { name: new RegExp(`^${project} `) });
}

async function expandProject(project: string): Promise<void> {
  const toggle = projectToggle(project);
  if (toggle.getAttribute('aria-expanded') === 'true') return;
  toggle.click();
  await nextTick();
}

function batchButton(): HTMLButtonElement {
  return view().getByRole('button', { name: msg('worktreeManage.batchDelete') }) as HTMLButtonElement;
}

function deleteSelectedButton(): HTMLButtonElement | null {
  return view().queryByRole('button', { name: msg('worktreeManage.deleteSelected') }) as HTMLButtonElement | null;
}

function rowCheckbox(title: string): HTMLInputElement {
  return view().getByRole('checkbox', { name: msg('worktreeManage.selectWorktree', { name: title }) }) as HTMLInputElement;
}

function projectCheckbox(project: string): HTMLInputElement {
  return view().getByRole('checkbox', { name: msg('worktreeManage.selectProject', { project }) }) as HTMLInputElement;
}

const selectedCount = (n: number) => msg('worktreeManage.selectedCount', { n });

function failedRemoval(name: string, reason: 'in_use' | 'unknown', output: string): WorktreeRemovalItem {
  return { path: `/wt/${name}`, name, deleteBranch: false, state: 'failed', reason, output };
}

function deletingRemoval(name: string, state: 'waiting' | 'deleting' = 'deleting'): WorktreeRemovalItem {
  return { path: `/wt/${name}`, name, deleteBranch: false, state };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  openSession = vi.fn();
  trackMock.mockReset();
  setProductTracker({ track: trackMock });
  for (const mock of Object.values(api)) mock.mockReset();
  api.inspectWorktrees.mockImplementation(async (paths) => ({
    items: paths.map((path) => worktreeRisk(path.split('/').at(-1)!)),
    errors: {},
  }));
  initClientApi(createFakeKimiWebApi(api as never));
  setKimiClientDeps({ t: (key, params) => msg(key, params) });
  worktreesStore().reset();
  resetWorktreeManageDialogs();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetWorktreeManageDialogs();
  worktreesStore().reset();
  resetClientApi();
  resetKimiClientDeps();
  setProductTracker(noopProductTracker);
  document.body.innerHTML = '';
});

describe('Worktrees settings page', () => {
  it('loads the list on first open and counts opening the page as a disk reminder', async () => {
    const { ensureLoaded, load, markReminded } = mount({ loaded: false, items: [] });
    await settle();

    expect(ensureLoaded).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
    expect(markReminded).toHaveBeenCalled();
    expect(view().getByRole('status', { name: msg('worktreeManage.loading') })).toBeTruthy();
  });

  it.each([
    [50 * MB, '<100mb', false],
    [500 * MB, '100mb-1gb', false],
    [2 * GB, '1-5gb', false],
    [5 * GB, '5gb+', true],
  ] as const)('emits worktree_manage_viewed once sizes settle for %i bytes', async (total, bucket, reminder) => {
    mount({ total: undefined });
    await settle();
    expect(trackMock).not.toHaveBeenCalledWith('worktree_manage_viewed', expect.anything());

    worktreesStore().totalSizeBytes = total;
    await settle();

    const calls = trackMock.mock.calls.filter(([event]) => event === 'worktree_manage_viewed');
    expect(calls).toEqual([
      [
        'worktree_manage_viewed',
        {
          project_count: 2,
          worktree_count: 5,
          total_size_bucket: bucket,
          total_size_partial: false,
          disk_reminder_shown: reminder,
        },
      ],
    ]);
    expect(JSON.stringify(calls)).not.toContain('kimi-code-app');
    expect(JSON.stringify(calls)).not.toContain('/code/demo');
  });

  it('marks total size as partial instead of bucketing a lower bound when a size fails', async () => {
    mount({
      items: [
        worktree('ready', { sizeBytes: 2 * GB, sizeStatus: 'ready' }),
        worktree('broken', { sizeBytes: undefined, sizeStatus: 'failed' }),
      ],
      total: 2 * GB,
    });
    await settle();

    expect(trackMock.mock.calls.filter(([event]) => event === 'worktree_manage_viewed')).toEqual([
      [
        'worktree_manage_viewed',
        {
          project_count: 1,
          worktree_count: 2,
          total_size_bucket: 'unknown',
          total_size_partial: true,
          disk_reminder_shown: false,
        },
      ],
    ]);
  });

  it('emits worktree_manage_viewed with an unknown bucket when every size scan fails without a total', async () => {
    const { store } = mount({
      items: [
        worktree('one', { sizeBytes: undefined, sizeStatus: 'measuring' }),
        worktree('two', { sizeBytes: undefined, sizeStatus: 'pending' }),
      ],
      total: undefined,
    });
    await settle();
    expect(trackMock).not.toHaveBeenCalledWith('worktree_manage_viewed', expect.anything());

    store.items = store.items.map((item) => ({ ...item, sizeStatus: 'failed' as const }));
    await settle();

    expect(store.totalSizeBytes).toBeUndefined();
    expect(trackMock.mock.calls.filter(([event]) => event === 'worktree_manage_viewed')).toEqual([
      [
        'worktree_manage_viewed',
        {
          project_count: 1,
          worktree_count: 2,
          total_size_bucket: 'unknown',
          total_size_partial: true,
          disk_reminder_shown: false,
        },
      ],
    ]);
  });

  it('emits worktree_manage_viewed with an unknown bucket when a backfill poll fails without a total', async () => {
    const { store } = mount({
      items: [
        worktree('one', { sizeBytes: undefined, sizeStatus: 'measuring' }),
        worktree('two', { sizeBytes: undefined, sizeStatus: 'pending' }),
      ],
      total: undefined,
    });
    await settle();
    expect(trackMock).not.toHaveBeenCalledWith('worktree_manage_viewed', expect.anything());

    store.loadError = 'offline';
    await settle();

    expect(store.totalSizeBytes).toBeUndefined();
    expect(store.sizesPending).toBe(true);
    expect(trackMock.mock.calls.filter(([event]) => event === 'worktree_manage_viewed')).toEqual([
      [
        'worktree_manage_viewed',
        {
          project_count: 1,
          worktree_count: 2,
          total_size_bucket: 'unknown',
          total_size_partial: true,
          disk_reminder_shown: false,
        },
      ],
    ]);
  });

  it('reports the refreshed list rather than the cached one when the page opens again', async () => {
    const refresh = Promise.withResolvers<boolean>();
    const { store } = mount({ total: 50 * MB, load: () => refresh.promise });
    await settle();
    expect(trackMock).not.toHaveBeenCalledWith('worktree_manage_viewed', expect.anything());

    store.items = fixture().slice(0, 1);
    store.totalSizeBytes = 2 * GB;
    refresh.resolve(true);
    await settle();

    expect(trackMock.mock.calls.filter(([event]) => event === 'worktree_manage_viewed')).toEqual([
      [
        'worktree_manage_viewed',
        {
          project_count: 1,
          worktree_count: 1,
          total_size_bucket: '1-5gb',
          total_size_partial: false,
          disk_reminder_shown: false,
        },
      ],
    ]);
  });

  it('refreshes an already loaded list when the page opens again', async () => {
    const { ensureLoaded, load, revalidate } = mount();
    await settle();

    expect(revalidate).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
    expect(ensureLoaded).not.toHaveBeenCalled();
  });

  it('groups worktrees by project with a count and disk usage, collapsed by default', () => {
    mount({ total: 2.3 * GB });

    expect(view().getByRole('heading', { name: msg('worktreeManage.title') })).toBeTruthy();
    const demoToggle = projectToggle('kimi-worktree-demo');
    const appToggle = projectToggle('kimi-code-app');
    expect(textOf(demoToggle)).toBe(`kimi-worktree-demo ${msg('worktreeManage.projectSummary', { n: 1 })}｜60 MB`);
    expect(textOf(appToggle)).toBe(`kimi-code-app ${msg('worktreeManage.projectSummary', { n: 4 })}｜2.3 GB`);
    expect(demoToggle.getAttribute('aria-expanded')).toBe('false');
    expect(appToggle.getAttribute('aria-expanded')).toBe('false');
    expect(rowPaths()).toEqual([]);
    const total = view().getByText(msg('worktreeManage.total', { size: '2.3 GB' }));
    expect(total.parentElement!.querySelector('[data-icon="alert-triangle"]')).toBeNull();
  });

  it('recommends freeing space above the reminder threshold', () => {
    mount({ total: 5.3 * GB });

    const total = view().getByText(msg('worktreeManage.totalReminder', { size: '5.3 GB' }));
    expect(total.parentElement!.querySelector('[data-icon="alert-triangle"]')).not.toBeNull();
  });

  it('shows calculating placeholders while sizes are pending and swaps in measured sizes', async () => {
    const pending = worktree('demo', {
      workspaceId: 'ws-demo',
      workspaceName: 'kimi-worktree-demo',
      sizeBytes: undefined,
      sizeStatus: 'measuring',
      sessions: [sessionRef('s-demo', 'Reply hello')],
    });
    const { store } = mount({ items: [pending] });

    expect(textOf(projectToggle('kimi-worktree-demo'))).toBe(
      `kimi-worktree-demo ${msg('worktreeManage.projectSummary', { n: 1 })}｜${msg('worktreeManage.sizeCalculating')}`,
    );
    expect(view().getByText(msg('worktreeManage.totalCalculating'))).toBeTruthy();

    await expandProject('kimi-worktree-demo');
    expect(textOf(row('demo'))).toContain(msg('worktreeManage.sizeCalculating'));

    store.items = [{ ...pending, sizeBytes: 60 * MB, sizeStatus: 'ready' }];
    store.totalSizeBytes = 60 * MB;
    await nextTick();

    expect(textOf(projectToggle('kimi-worktree-demo'))).toBe(
      `kimi-worktree-demo ${msg('worktreeManage.projectSummary', { n: 1 })}｜60 MB`,
    );
    expect(textOf(row('demo'))).toContain('60 MB');
    expect(view().getByText(msg('worktreeManage.total', { size: '60 MB' }))).toBeTruthy();
  });

  it('shows unknown size when measurement fails without a perpetual calculating state', async () => {
    mount({
      items: [
        worktree('demo', {
          workspaceId: 'ws-demo',
          workspaceName: 'kimi-worktree-demo',
          sizeBytes: undefined,
          sizeStatus: 'failed',
        }),
      ],
    });

    expect(textOf(projectToggle('kimi-worktree-demo'))).toContain(msg('worktreeManage.sizeUnknown'));
    expect(view().queryByText(msg('worktreeManage.totalCalculating'))).toBeNull();

    await expandProject('kimi-worktree-demo');
    expect(textOf(row('demo'))).toContain(msg('worktreeManage.sizeUnknown'));
  });

  it('does not present a partial ready sum as the exact total when another worktree size fails', async () => {
    mount({
      items: [
        worktree('ready', { sizeBytes: 60 * MB, sizeStatus: 'ready' }),
        worktree('broken', { sizeBytes: undefined, sizeStatus: 'failed' }),
      ],
      total: 60 * MB,
    });
    await settle();

    expect(view().queryByText(msg('worktreeManage.total', { size: '60 MB' }))).toBeNull();
    expect(view().queryByText(msg('worktreeManage.totalCalculating'))).toBeNull();
    const partial = view().getByText(msg('worktreeManage.totalPartial', { size: '60 MB' }));
    expect(partial.parentElement!.querySelector('[data-icon="alert-triangle"]')).toBeNull();
  });

  it('shows a lower-bound reminder when ready sizes exceed the threshold and another size fails', async () => {
    const { store, markReminded } = mount({
      items: [
        worktree('ready', { sizeBytes: 5.3 * GB, sizeStatus: 'ready' }),
        worktree('broken', { sizeBytes: undefined, sizeStatus: 'measuring' }),
      ],
    });
    await settle();
    expect(view().getByText(msg('worktreeManage.totalCalculating'))).toBeTruthy();

    store.items = [
      worktree('ready', { sizeBytes: 5.3 * GB, sizeStatus: 'ready' }),
      worktree('broken', { sizeBytes: undefined, sizeStatus: 'failed' }),
    ];
    store.totalSizeBytes = 5.3 * GB;
    await settle();

    const total = view().getByText(msg('worktreeManage.totalPartialReminder', { size: '5.3 GB' }));
    expect(total.parentElement!.querySelector('[data-icon="alert-triangle"]')).not.toBeNull();
    expect(markReminded).toHaveBeenCalled();
    expect(store.shouldRemindDiskUsage).toBe(false);
  });

  it('shows the known lower bound as partial when a backfill poll fails', async () => {
    const { store } = mount({
      items: [
        worktree('ready', { sizeBytes: 5.3 * GB, sizeStatus: 'ready' }),
        worktree('slow', { sizeBytes: undefined, sizeStatus: 'measuring' }),
      ],
      total: undefined,
    });
    await settle();
    expect(view().getByText(msg('worktreeManage.totalCalculating'))).toBeTruthy();

    store.totalSizeBytes = 5.3 * GB;
    store.loadError = 'offline';
    await settle();

    expect(view().queryByText(msg('worktreeManage.totalReminder', { size: '5.3 GB' }))).toBeNull();
    expect(view().queryByText(msg('worktreeManage.totalCalculating'))).toBeNull();
    expect(view().getByText(msg('worktreeManage.totalPartialReminder', { size: '5.3 GB' }))).toBeTruthy();
    expect(view().getByText(msg('worktreeManage.sizeLoadFailed'))).toBeTruthy();
    expect(trackMock.mock.calls.filter(([event]) => event === 'worktree_manage_viewed')).toEqual([
      [
        'worktree_manage_viewed',
        {
          project_count: 1,
          worktree_count: 2,
          total_size_bucket: 'unknown',
          total_size_partial: true,
          disk_reminder_shown: true,
        },
      ],
    ]);
  });

  it('surfaces a failed size-backfill poll with a retry action instead of calculating forever', async () => {
    const pending = worktree('demo', {
      workspaceId: 'ws-demo',
      workspaceName: 'kimi-worktree-demo',
      sizeBytes: undefined,
      sizeStatus: 'measuring',
      sessions: [sessionRef('s-demo', 'Reply hello')],
    });
    const retry = Promise.withResolvers<boolean>();
    const { store, load } = mount({ items: [pending], load: () => retry.promise });
    load.mockClear();
    await expandProject('kimi-worktree-demo');

    store.loadError = 'offline';
    await nextTick();

    expect(view().queryByText(msg('worktreeManage.totalCalculating'))).toBeNull();
    expect(view().queryByText(msg('worktreeManage.sizeCalculating'))).toBeNull();
    expect(textOf(projectToggle('kimi-worktree-demo'))).toContain(msg('worktreeManage.sizeUnknown'));
    expect(textOf(row('demo'))).toContain(msg('worktreeManage.sizeUnknown'));
    expect(view().getByText(msg('worktreeManage.sizeLoadFailed'))).toBeTruthy();

    view().getByRole('button', { name: msg('worktreeManage.retryLoad') }).click();
    await nextTick();
    expect(load).toHaveBeenCalledOnce();
    expect(view().queryByText(msg('worktreeManage.sizeLoadFailed'))).toBeNull();
    expect(view().getByText(msg('worktreeManage.totalCalculating'))).toBeTruthy();

    store.items = [{ ...pending, sizeBytes: 60 * MB, sizeStatus: 'ready' }];
    store.totalSizeBytes = 60 * MB;
    store.loadError = null;
    retry.resolve(true);
    await settle();

    expect(view().getByText(msg('worktreeManage.total', { size: '60 MB' }))).toBeTruthy();
    expect(textOf(row('demo'))).toContain('60 MB');
  });

  it('releases its size polling lease when the panel unmounts', () => {
    const release = vi.fn();
    const acquire = vi.spyOn(worktreesStore(), 'acquireSizeBackfill').mockReturnValue(release);
    mount();
    rendered.unmount();
    expect(acquire).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it('presents the disk usage reminder as an inline warning notice', () => {
    mount({ total: 5.3 * GB });

    const notice = view().getByRole('status');
    expect(textOf(notice)).toBe(msg('worktreeManage.totalReminder', { size: '5.3 GB' }));
    expect(notice.querySelector('[data-icon="alert-triangle"]')).not.toBeNull();
  });

  it.each<[string, { title: string; label?: string; notes: string[]; open: boolean; deletable: boolean }]>([
    ['demo', { title: 'Reply hello', notes: ['kimi/demo', '60 MB'], open: true, deletable: true }],
    [
      'login',
      { title: 'Fix login redirect', notes: ['kimi/login', '1.1 GB', msg('worktreeManage.sessionsInUse', { n: 4 })], open: true, deletable: true },
    ],
    ['retry', { title: 'Retry requests', label: 'worktreeManage.labelArchived', notes: ['kimi/retry'], open: false, deletable: true }],
    [
      'task-3',
      { title: 'task-3', notes: ['tower/task-3-api-client', '260 MB', msg('worktreeManage.noSession')], open: false, deletable: true },
    ],
    ['hello', { title: 'Hello', label: 'worktreeManage.labelDeleted', notes: ['kimi/hello', '60 MB'], open: false, deletable: true }],
    ['badge', { title: 'Sidebar badge', notes: [msg('worktreeManage.deleting')], open: false, deletable: false }],
    ['queued', { title: 'queued', notes: [msg('worktreeManage.deleting')], open: false, deletable: false }],
  ])('describes the %s worktree row and offers only the actions it allows', async (name, expected) => {
    mount({
      items: [...fixture(), worktree('hello'), worktree('queued')],
      removals: [failedRemoval('hello', 'in_use', 'busy'), deletingRemoval('badge'), deletingRemoval('queued', 'waiting')],
      deleted: { '/wt/hello': 'Hello' },
    });
    await expandProject(name === 'demo' ? 'kimi-worktree-demo' : 'kimi-code-app');

    const text = textOf(row(name));
    expect(text.startsWith(expected.label === undefined ? expected.title : `${expected.title} ${msg(expected.label)}`)).toBe(true);
    for (const note of expected.notes) expect(text).toContain(note);
    expect(rowButton(name, msg('worktreeManage.openSession')) !== null).toBe(expected.open);
    expect(rowButton(name, msg('worktreeManage.delete')) !== null).toBe(expected.deletable);
  });

  it('sets a directory title apart from a session title', async () => {
    mount();
    await expandProject('kimi-code-app');
    await expandProject('kimi-worktree-demo');

    expect(within(row('task-3')).getByText('task-3').classList.contains('is-directory')).toBe(true);
    expect(within(row('demo')).getByText('Reply hello').classList.contains('is-directory')).toBe(false);
  });

  it('opens the first active associated session', async () => {
    mount();
    await expandProject('kimi-code-app');

    rowButton('login', msg('worktreeManage.openSession'))!.click();

    expect(openSession).toHaveBeenCalledExactlyOnceWith('s-login');
  });

  it('expands and collapses a single project card while keeping the others collapsed', async () => {
    mount();
    const toggle = projectToggle('kimi-code-app');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(rowPaths()).toEqual([]);

    await expandProject('kimi-code-app');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(projectToggle('kimi-worktree-demo').getAttribute('aria-expanded')).toBe('false');
    expect(rowPaths()).toEqual(['/wt/badge', '/wt/login', '/wt/retry', '/wt/task-3']);

    toggle.click();
    await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await vi.waitFor(() => expect(rowPaths()).toEqual([]), { interval: 1 });
  });

  it('recomputes sizes from the refresh button', () => {
    const { refreshSizes } = mount();

    view().getByRole('button', { name: msg('worktreeManage.refresh') }).click();

    expect(refreshSizes).toHaveBeenCalledOnce();
  });

  it('places batch delete and refresh in the settings page action slot', async () => {
    mount();

    const refresh = view().getByRole('button', { name: msg('worktreeManage.refresh') });
    expect(pageActions.contains(batchButton())).toBe(true);
    expect(pageActions.contains(refresh)).toBe(true);

    batchButton().click();
    await nextTick();

    expect(pageActions.contains(deleteSelectedButton())).toBe(true);
    expect(pageActions.contains(view().getByRole('button', { name: msg('worktreeManage.cancelBatch') }))).toBe(true);
  });

  it('refuses to delete while the associated session is running', async () => {
    mount();
    await expandProject('kimi-code-app');
    const button = rowButton('badge', msg('worktreeManage.delete'))!;

    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.click();
    await settle();

    expect(api.inspectWorktrees).not.toHaveBeenCalled();
    expect(dialogs.deleteDialog.value).toBeNull();
  });

  it('asks for confirmation after refreshing the status of the clicked worktree', async () => {
    mount();
    await expandProject('kimi-code-app');

    rowButton('login', msg('worktreeManage.delete'))!.click();
    await settle();

    expect(api.inspectWorktrees).toHaveBeenCalledExactlyOnceWith(['/wt/login']);
    expect(dialogs.deleteDialog.value).toMatchObject({ kind: 'worktrees', phase: 'confirm' });
  });

  it.each<[string, 'in_use' | 'unknown', string]>([
    ['the directory is in use', 'in_use', 'worktreeManage.failedInUse'],
    ['the cause is unknown', 'unknown', 'worktreeManage.failedGeneric'],
  ])('explains a failed deletion when %s', async (_label, reason, key) => {
    mount({ removals: [failedRemoval('demo', reason, 'fatal: boom')] });
    await expandProject('kimi-worktree-demo');

    expect(textOf(row('demo'))).toContain(msg(key));
  });

  it('expands and collapses the raw output of a failed deletion and copies it', async () => {
    const writeClipboardText = vi.fn(async () => true);
    (window as { kimiDesktop?: unknown }).kimiDesktop = { writeClipboardText };
    try {
      mount({ removals: [failedRemoval('demo', 'in_use', 'Directory not empty')] });
      await expandProject('kimi-worktree-demo');
      const show = rowButton('demo', msg('worktreeManage.viewOutput'))!;
      expect(show.getAttribute('aria-expanded')).toBe('false');
      expect(within(row('demo')).queryByText('Directory not empty')).toBeNull();

      show.click();
      await nextTick();
      const hide = rowButton('demo', msg('worktreeManage.hideOutput'))!;
      expect(hide.getAttribute('aria-expanded')).toBe('true');
      expect(within(row('demo')).getByText('Directory not empty')).toBeTruthy();

      row('demo').querySelector<HTMLButtonElement>('.manage-row__output .ui-log-block__copy')!.click();
      await settle();
      expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('Directory not empty');

      hide.click();
      await nextTick();
      expect(within(row('demo')).queryByText('Directory not empty')).toBeNull();
    } finally {
      delete (window as { kimiDesktop?: unknown }).kimiDesktop;
    }
  });

  it('labels a deleted session in neutral wording so the failure stays the only alert', () => {
    mount({
      items: [...fixture(), worktree('hello')],
      removals: [failedRemoval('hello', 'in_use', 'busy')],
      deleted: { '/wt/hello': 'Hello' },
    });
    await nextTick();

    expect(projectToggle('kimi-worktree-demo').getAttribute('aria-expanded')).toBe('true');
    expect(projectToggle('kimi-code-app').getAttribute('aria-expanded')).toBe('true');
    expect(projectToggle('other-project').getAttribute('aria-expanded')).toBe('false');
    expect(rowPaths()).toEqual(['/wt/demo', '/wt/badge', '/wt/login', '/wt/retry', '/wt/task-3']);

    const deleted = within(row('hello')).getByText(msg('worktreeManage.labelDeleted'));
    expect(msg('worktreeManage.labelDeleted')).toBe('Session deleted');
    expect(msg('worktreeManage.labelArchived')).toBe('Session archived');
    expect(translator('zh')('worktreeManage.labelDeleted')).toBe('会话已删除');
    expect(translator('zh')('worktreeManage.labelArchived')).toBe('会话已归档');
    expect(deleted.closest('.status-label')?.classList.contains('status-label--muted')).toBe(true);
  });

  it('renders the failure line and its raw output full width outside the two-column row body', async () => {
    mount({ removals: [failedRemoval('demo', 'in_use', 'Directory not empty')] });
    await expandProject('kimi-worktree-demo');
    const rowEl = row('demo');
    const top = rowEl.querySelector<HTMLElement>('.manage-row__top')!;
    const failure = rowEl.querySelector<HTMLElement>('.manage-row__failure')!;

    expect(top.contains(failure)).toBe(false);
    expect(failure.parentElement).toBe(rowEl);
    expect(failure.querySelector('[data-icon="alert-triangle"]')).not.toBeNull();

    const toggle = rowButton('demo', msg('worktreeManage.viewOutput'))!;
    expect(toggle.querySelector('[data-icon="chevron-down"]')).not.toBeNull();

    toggle.click();
    await nextTick();

    expect(rowButton('demo', msg('worktreeManage.hideOutput'))!.querySelector('[data-icon="chevron-up"]')).not.toBeNull();
    const output = rowEl.querySelector<HTMLElement>('.manage-row__output')!;
    expect(top.contains(output)).toBe(false);
    expect(output.parentElement).toBe(rowEl);
  });

  it('auto-expands groups with failed deletions on open and clears them when the page closes', async () => {
    const { store } = mount({
      items: [...fixture(), worktree('other', { workspaceId: 'ws-other', workspaceName: 'other-project', repoRoot: '/code/other' })],
      removals: [
        failedRemoval('demo', 'in_use', 'busy'),
        failedRemoval('login', 'in_use', 'busy'),
        failedRemoval('gone', 'in_use', 'busy'),
        deletingRemoval('retry'),
      ],
    });
    await nextTick();

    expect(projectToggle('kimi-worktree-demo').getAttribute('aria-expanded')).toBe('true');
    expect(projectToggle('kimi-code-app').getAttribute('aria-expanded')).toBe('true');
    expect(projectToggle('other-project').getAttribute('aria-expanded')).toBe('false');
    expect(rowPaths()).toEqual(['/wt/demo', '/wt/badge', '/wt/login', '/wt/retry', '/wt/task-3']);

    rendered.unmount();

    expect(store.removals.map((entry) => entry.path)).toEqual(['/wt/gone', '/wt/retry']);
  });

  it('keeps a viewed failed group collapsed after the user closes it and expands groups on new failures', async () => {
    const { store } = mount({ removals: [failedRemoval('demo', 'in_use', 'busy')] });
    await nextTick();

    const demoToggle = projectToggle('kimi-worktree-demo');
    const appToggle = projectToggle('kimi-code-app');
    expect(demoToggle.getAttribute('aria-expanded')).toBe('true');
    expect(appToggle.getAttribute('aria-expanded')).toBe('false');

    demoToggle.click();
    await nextTick();
    await settle();
    expect(demoToggle.getAttribute('aria-expanded')).toBe('false');
    await vi.waitFor(() => expect(rowPaths()).toEqual([]), { interval: 1 });

    store.removals = [...store.removals, failedRemoval('login', 'in_use', 'busy')];
    await nextTick();
    expect(appToggle.getAttribute('aria-expanded')).toBe('true');
    expect(demoToggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('re-expands a collapsed group when a retried removal fails again', async () => {
    const retry = Promise.withResolvers<{ removed: boolean; branchDeleted: boolean }>();
    api.removeWorktree.mockReturnValueOnce(retry.promise);
    const { store } = mount({ removals: [failedRemoval('demo', 'in_use', 'first attempt')] });
    await nextTick();

    const demoToggle = projectToggle('kimi-worktree-demo');
    expect(demoToggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(row('demo')).getByText(msg('worktreeManage.failedInUse'))).toBeTruthy();

    store.retryFailedRemovals(['/wt/demo']);
    await nextTick();
    expect(textOf(row('demo'))).toContain(msg('worktreeManage.deleting'));

    demoToggle.click();
    await nextTick();
    await vi.waitFor(() => expect(rowPaths()).toEqual([]), { interval: 1 });
    expect(demoToggle.getAttribute('aria-expanded')).toBe('false');

    retry.reject(new Error('still locked'));
    await vi.waitFor(() => expect(demoToggle.getAttribute('aria-expanded')).toBe('true'), { interval: 1 });
    expect(textOf(row('demo'))).toContain(msg('worktreeManage.failedGeneric'));

    demoToggle.click();
    await nextTick();
    rendered.unmount();
    expect(store.removals).toEqual([]);
  });

  it('states when there is nothing to manage and retries a failed load', async () => {
    const empty = mount({ items: [] });
    expect(view().getByText(msg('worktreeManage.empty'))).toBeTruthy();
    expect(batchButton().disabled).toBe(true);

    empty.store.loaded = false;
    empty.store.loadError = 'offline';
    await nextTick();
    expect(view().getByText(msg('worktreeManage.loadFailed'))).toBeTruthy();
    empty.load.mockClear();
    view().getByRole('button', { name: msg('worktreeManage.retryLoad') }).click();
    expect(empty.load).toHaveBeenCalledOnce();
  });
});

describe('batch mode', () => {
  async function enterBatch(): Promise<void> {
    batchButton().click();
    await nextTick();
  }

  async function hoverBatch(): Promise<string> {
    await nextTick();
    vi.useFakeTimers();
    try {
      const button = batchButton();
      document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
      button.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
      vi.advanceTimersByTime(1000);
      await nextTick();
      return textOf(screen.getByRole('tooltip'));
    } finally {
      vi.useRealTimers();
    }
  }

  it('styles the batch-manage entry as a neutral button and explains how many worktrees it can delete', async () => {
    mount();

    expect(batchButton().classList.contains('ui-button--danger')).toBe(false);
    expect(await hoverBatch()).toBe(msg('worktreeManage.batchDeleteTip', { n: 4 }));
  });

  it('swaps the header and row actions for checkboxes', async () => {
    mount();
    await enterBatch();

    expect(view().getByText(selectedCount(0))).toBeTruthy();
    expect(view().getByRole('button', { name: msg('worktreeManage.cancelBatch') })).toBeTruthy();
    expect(deleteSelectedButton()!.disabled).toBe(true);
    expect(view().queryByRole('button', { name: msg('worktreeManage.batchDelete') })).toBeNull();
    const projectBoxes = ['kimi-worktree-demo', 'kimi-code-app'].map(projectCheckbox);
    expect(view().getAllByRole('checkbox')).toEqual(projectBoxes);
    expect(view().queryAllByRole('button', { name: msg('worktreeManage.delete') })).toEqual([]);
    expect(view().queryAllByRole('button', { name: msg('worktreeManage.openSession') })).toEqual([]);

    await expandProject('kimi-code-app');
    const rowBoxes = ['Sidebar badge', 'Fix login redirect', 'Retry requests', 'task-3'].map(rowCheckbox);
    expect(view().getAllByRole('checkbox')).toEqual([...projectBoxes, ...rowBoxes]);
    expect(rowCheckbox('Sidebar badge').disabled).toBe(true);
  });

  it('selects every deletable worktree of a project from the card header', async () => {
    mount();
    await enterBatch();

    expect(rowPaths()).toEqual([]);
    projectCheckbox('kimi-code-app').click();
    await nextTick();

    expect(view().getByText(selectedCount(3))).toBeTruthy();
    expect(projectCheckbox('kimi-code-app').checked).toBe(true);

    await expandProject('kimi-code-app');
    expect(
      ['Fix login redirect', 'Retry requests', 'task-3', 'Sidebar badge'].map((title) => rowCheckbox(title).checked),
    ).toEqual([true, true, true, false]);

    rowCheckbox('Retry requests').click();
    await nextTick();
    expect(view().getByText(selectedCount(2))).toBeTruthy();
    expect(projectCheckbox('kimi-code-app').checked).toBe(false);

    projectCheckbox('kimi-code-app').click();
    await nextTick();
    expect(view().getByText(selectedCount(3))).toBeTruthy();
    projectCheckbox('kimi-code-app').click();
    await nextTick();
    expect(view().getByText(selectedCount(0))).toBeTruthy();
  });

  it('ignores a click on a worktree whose session is running', async () => {
    mount();
    await enterBatch();
    await expandProject('kimi-code-app');

    rowCheckbox('Sidebar badge').click();
    await nextTick();

    expect(rowCheckbox('Sidebar badge').checked).toBe(false);
    expect(view().getByText(selectedCount(0))).toBeTruthy();
  });

  it('confirms the selection and leaves batch mode once deletion starts', async () => {
    api.removeWorktree.mockReturnValue(new Promise(() => undefined));
    mount();
    await enterBatch();
    await expandProject('kimi-code-app');
    await expandProject('kimi-worktree-demo');
    rowCheckbox('Fix login redirect').click();
    rowCheckbox('Reply hello').click();
    await nextTick();

    deleteSelectedButton()!.click();
    await settle(6);

    expect(api.inspectWorktrees).toHaveBeenCalledExactlyOnceWith(['/wt/login', '/wt/demo']);
    expect(dialogs.deleteDialog.value).toMatchObject({ kind: 'worktrees', phase: 'confirm' });
    expect(deleteSelectedButton()).not.toBeNull();

    dialogs.confirmDeletion();
    await settle(6);

    expect(deleteSelectedButton()).toBeNull();
    expect(batchButton()).toBeTruthy();
    expect(textOf(row('login'))).toContain(msg('worktreeManage.deleting'));
  });

  it('leaves batch mode on Cancel and forgets the selection', async () => {
    mount();
    await enterBatch();
    await expandProject('kimi-code-app');
    rowCheckbox('Fix login redirect').click();
    await nextTick();

    view().getByRole('button', { name: msg('worktreeManage.cancelBatch') }).click();
    await nextTick();
    expect(view().queryAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual([
      msg('worktreeManage.expandAllDefault'),
    ]);

    await enterBatch();
    expect(view().getByText(selectedCount(0))).toBeTruthy();
    expect(rowCheckbox('Fix login redirect').checked).toBe(false);
  });
});
