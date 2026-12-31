// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { createTwoFilesPatch } from 'diff';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { DaemonApiError, type GitStatusEntry, type KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { onToast, type ToastEvent } from '../../../src/renderer/client/client/toast';
import { changesStore } from '../../../src/renderer/client/stores/changes';
import { OpenInServiceKey, type OpenInService } from '../../../src/renderer/client/contracts';
import { useChanges } from '../../../src/renderer/client/composables/useChanges';
import { orderChangeFiles, fuzzyFilterFiles, buildChangeTreeRows, groupChangeFiles } from '../../../src/renderer/features/changes/changesNavigation';
import ChangesPanel from '../../../src/renderer/features/changes/ChangesPanel.vue';
import TurnFilesSummary from '../../../src/renderer/features/chat/TurnFilesSummary.vue';
import { isApplePlatform } from '../../../src/renderer/core/lib';
import { panelApiKey } from '../../../src/renderer/client/panel';
import { nextMillisecond } from './helpers/dom';

const apiMock = {
  getGitStatus: vi.fn(),
  getFileDiff: vi.fn(),
  getTurnFileChanges: vi.fn(),
  readFile: vi.fn(),
};

let app: App | undefined;
let host: HTMLDivElement | undefined;

function statusFixture(): GitStatusEntry {
  return {
    branch: 'feat/changes-panel',
    ahead: 2,
    behind: 0,
    upstream: 'origin/feat/changes-panel',
    entries: { 'src/gitService.ts': 'modified', 'src/gitService.test.ts': 'modified' },
    additions: 6,
    deletions: 2,
    pullRequest: { number: 5352, state: 'draft', url: 'https://example.com/pull/5352' },
    head: 'a41c9e2',
    files: [
      {
        path: 'src/gitService.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        stagedStats: { additions: 2, deletions: 1 },
        unstagedStats: { additions: 1, deletions: 0 },
        uncommittedStats: { additions: 3, deletions: 1 },
      },
      {
        path: 'src/gitService.test.ts',
        indexStatus: 'unchanged',
        worktreeStatus: 'added',
        unstagedStats: { additions: 3, deletions: 1 },
        uncommittedStats: { additions: 3, deletions: 1 },
      },
    ],
    commits: [
      {
        sha: 'a'.repeat(40),
        shortSha: 'a41c9e2',
        parents: ['b'.repeat(40)],
        author: 'Mei Lin',
        email: 'mei@example.com',
        date: '2026-11-25T17:58:12+08:00',
        subject: 'feat(agent-core-v2): count untracked files',
        body: 'Details here',
        local: true,
      },
    ],
    refs: [{ name: 'origin/main', fullName: 'refs/remotes/origin/main', kind: 'remote', sha: 'b'.repeat(40) }],
    defaultBranch: 'origin/main',
  };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  for (const mock of Object.values(apiMock)) mock.mockReset();
  changesStore().$reset();
  changesStore().updatePrefs({ layout: 'unified', wrap: false, showTree: true, testsLast: true, groupByFolder: false });
  apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
    if (input?.revision?.scope === 'commit') {
      return {
        ...statusFixture(),
        revision: {
          files: [{ path: 'src/committed.ts', indexStatus: 'modified', worktreeStatus: 'unchanged', stagedStats: { additions: 1, deletions: 0 } }],
          additions: 1,
          deletions: 0,
          commit: statusFixture().commits![0],
        },
      };
    }
    return statusFixture();
  });
  apiMock.getFileDiff.mockImplementation(async (_sid, path) => ({
    path,
    diff: '@@ -10,1 +10,2 @@\n-old line\n+new line\n+another line\n',
    truncated: false,
  }));
  apiMock.readFile.mockResolvedValue({ size: 10 });
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  resetClientApi();
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
  await nextMillisecond();
}

function stubPanelWidth(width: number): void {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(): void {
      this.callback([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve(): void {}
    disconnect(): void {}
  });
}

function menuLabels(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.ctb-display-menu .ui-menu-item, .ctb-display-menu .cp-mh')].map((el) => el.textContent!.trim());
}

async function openDisplayMenu(el: HTMLElement): Promise<void> {
  el.querySelector<HTMLButtonElement>('.ctb-more')!.click();
  await flush();
}

function mountPanel(turnNumber: number | null = 4, over: Record<string, unknown> = {}, openIn?: unknown) {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'], turnNumber, ...over });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
  if (openIn !== undefined) app.provide(OpenInServiceKey, openIn as OpenInService);
  app.mount(host);
  return host;
}

describe('changesNavigation', () => {
  it('orders source files before tests and fuzzy-matches file basenames', () => {
    const files = [
      { path: 'src/gitService.test.ts', status: 'added', stagedState: 'none', additions: 1, deletions: 0, generated: false },
      { path: 'pnpm-lock.yaml', status: 'modified', stagedState: 'none', additions: 1, deletions: 0, generated: true },
      { path: 'src/gitService.ts', status: 'modified', stagedState: 'none', additions: 1, deletions: 0, generated: false },
    ] as const;
    expect(orderChangeFiles(files, { testsLast: true, groupByFolder: false }).map((f) => f.path)).toEqual([
      'src/gitService.ts',
      'src/gitService.test.ts',
      'pnpm-lock.yaml',
    ]);
    expect(fuzzyFilterFiles(files, 'gitserv')[0]?.file.path).toBe('src/gitService.ts');
    const folder = { ...files[0], path: 'docs/notes/' };
    expect(buildChangeTreeRows([folder], '').map((r) => [r.kind, r.label])).toEqual([['dir', 'docs'], ['file', 'notes/']]);
    const tree = buildChangeTreeRows(files, '');
    expect(tree.filter((r) => r.kind === 'file').map((r) => r.label)).toEqual(['gitService.test.ts', 'gitService.ts', 'pnpm-lock.yaml']);
  });

  it('keeps each folder in one group with its tests and generated files last', () => {
    const files = ['b/one.test.ts', 'b/two.ts', 'a/z.ts', 'a/a.test.ts', 'a/gen.snap'].map((path) => ({
      path, status: 'modified' as const, stagedState: 'none' as const, additions: 1, deletions: 0, generated: path.endsWith('.snap'),
    }));
    const ordered = orderChangeFiles(files, { testsLast: true, groupByFolder: true });
    expect(groupChangeFiles(ordered, true, 'root').map((section) => [section.label, section.files.map((file) => file.path)])).toEqual([
      ['a/', ['a/z.ts', 'a/a.test.ts', 'a/gen.snap']],
      ['b/', ['b/two.ts', 'b/one.test.ts']],
    ]);
  });
});

describe('ChangesPanel', () => {
  it('selects a different workspace root from the panel header', async () => {
    const selectRoot = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(ChangesPanel, { roots: ['/a', '/b'], cwd: '/b', onSelectRoot: selectRoot });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    await nextTick();

    expect(host.querySelector('.files-root-select-name')?.textContent).toBe('b');
    host.querySelector<HTMLButtonElement>('.files-root-select')!.click();
    await nextTick();
    const options = document.body.querySelectorAll<HTMLButtonElement>('.files-root-menu-name');
    expect([...options].map((option) => option.textContent)).toEqual(['a', 'b']);
    options[0]!.click();
    expect(selectRoot).toHaveBeenCalledExactlyOnceWith('/a');
  });

  it('renders branch, PR, scoped file cards and switches to commit scope', async () => {
    const el = mountPanel();
    await flush();

    expect(el.querySelector('.chdr-scope')?.textContent).toContain('Uncommitted');
    expect(el.querySelector('.chdr-scope')?.textContent).toContain('+6');
    expect(el.querySelector('.chdr-bn')?.textContent).toBe('feat/changes-panel');
    expect(el.querySelector('.chdr-pr')?.textContent).toContain('#5352');

    const cards = el.querySelectorAll<HTMLElement>('.cfc');
    expect(cards).toHaveLength(2);
    expect(cards[0]!.dataset.path).toBe('src/gitService.ts');
    expect(cards[0]!.textContent).toContain('Partially staged');
    expect(cards[0]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(0);

    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    const menuItems = [...document.querySelectorAll<HTMLButtonElement>('.csm .ui-menu-item')];
    menuItems.find((b) => b.textContent?.includes('Commit'))!.click();
    await flush();
    const searchInput = document.querySelector<HTMLInputElement>('.csm .ui-menu-search__input')!;
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(document.querySelector('.csm .ui-menu-search__input')).toBeNull();
    expect(document.querySelector('.csm [aria-checked="true"]')?.textContent).toContain('Uncommitted');

    [...document.querySelectorAll<HTMLButtonElement>('.csm .ui-menu-item')].find((b) => b.textContent?.includes('Commit'))!.click();
    await flush();
    const commitItem = [...document.querySelectorAll<HTMLButtonElement>('.csm .ui-menu-item')].find((b) => b.textContent?.includes('a41c9e2'))!;
    commitItem.click();
    await flush();

    expect(el.querySelector('.chdr-scope')?.textContent).toContain('a41c9e2');
    expect(el.querySelector('.ccm-subj')?.textContent).toContain('count untracked files');
    expect(el.querySelector('.cfc')?.getAttribute('data-path')).toBe('src/committed.ts');
  });

  it('puts scope checkmarks on the left and keeps descriptions only for working-tree scopes', async () => {
    const el = mountPanel();
    await flush();
    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    const rows = [...document.querySelectorAll<HTMLElement>('.csm .csm-row')];
    expect(rows.map((row) => row.querySelector('.csm-label')?.textContent?.trim())).toEqual(['Last turn', 'Uncommitted', 'Staged', 'Unstaged', 'Commit…', 'Branch']);
    expect(rows.map((row) => row.querySelector('.csm-desc') !== null)).toEqual([false, true, true, true, false, false]);
    for (const row of rows) expect(row.firstElementChild?.classList.contains('csm-check-slot')).toBe(true);
    const checked = rows.find((row) => row.getAttribute('aria-checked') === 'true')!;
    expect(checked.querySelector('.csm-check-slot svg')).not.toBeNull();
    expect(checked.lastElementChild?.classList.contains('csm-right')).toBe(true);

    rows.find((row) => row.textContent?.includes('Commit…'))!.click();
    await flush();
    const commit = document.querySelector<HTMLElement>('.csm-list [role="option"]')!;
    expect(commit.firstElementChild?.classList.contains('csm-check-slot')).toBe(true);
    expect(commit.getAttribute('aria-selected')).toBe('false');
    commit.click();
    await flush();
    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    [...document.querySelectorAll<HTMLElement>('.csm .csm-row')].find((row) => row.textContent?.includes('Commit…'))!.click();
    await flush();
    const picked = document.querySelector<HTMLElement>('.csm-list [role="option"]')!;
    expect(picked.getAttribute('aria-selected')).toBe('true');
    expect(picked.querySelector('.csm-check-slot svg')).not.toBeNull();
    expect(picked.querySelectorAll('[data-icon="check"]')).toHaveLength(1);
  });

  async function pickScope(el: HTMLElement, label: string): Promise<void> {
    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>('.csm .csm-row')].find((row) => row.querySelector('.csm-label')?.textContent === label)!.click();
    await flush();
  }

  describe('on a host whose kimi does not know the file details', () => {
    const older = (): GitStatusEntry => {
      const { files: _files, commits: _commits, refs: _refs, defaultBranch: _base, ...rest } = statusFixture();
      return { ...rest, entries: { 'src/gitService.ts': 'modified', 'notes/': 'untracked' } };
    };
    const labels = (): string[] => [...document.querySelectorAll('.csm .csm-row .csm-label')].map((label) => label.textContent!.trim());
    const openMenu = async (el: HTMLElement): Promise<void> => {
      el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
      await flush();
    };

    it('offers Last turn and Uncommitted with a note on how to get the rest', async () => {
      apiMock.getGitStatus.mockResolvedValue(older());
      apiMock.getTurnFileChanges.mockResolvedValue([]);
      const el = mountPanel();
      await flush();
      await openMenu(el);
      expect(labels()).toEqual(['Last turn', 'Uncommitted']);
      expect(document.querySelector('.csm-note')!.textContent).toBe('kimi on this host is too old for the other views. To add them, run kimi upgrade on the host, then reconnect.');

      document.querySelector<HTMLElement>('.csm .csm-row')!.click();
      await flush();
      expect(el.querySelector('.chdr-scope b')!.textContent).toBe('Last turn');
      await openMenu(el);
      expect([...document.querySelectorAll('.csm .csm-right')].at(-1)!.textContent).toBe('2 files');
    });

    it('falls back from a requested Branch view without showing it empty, and has no totals or dead buttons', async () => {
      let answer!: (status: GitStatusEntry) => void;
      apiMock.getGitStatus.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      changesStore().setScope('s1\0/repo', 'branch');
      const el = mountPanel();
      await flush();
      expect(el.querySelector('.cp-body')!.textContent!.trim()).toBe('Loading diff…');
      answer(older());
      await flush();
      expect(el.querySelector('.chdr-scope b')!.textContent).toBe('Uncommitted');
      expect(el.querySelector('.chdr-base')).toBeNull();
      expect(el.querySelector('.chdr-tot')).toBeNull();
      expect([...el.querySelectorAll('.cfc-name')].map((name) => name.textContent)).toEqual(['notes/', 'gitService.ts']);
      expect(el.querySelector('.cfc-gap')!.textContent).toBe('9 unchanged lines');
      expect(el.querySelector('.cfc-exp')).toBeNull();
      expect(el.querySelector('.cp-dock')!.textContent!.trim()).toBe('2 files');
    });

    it('leaves the commit list when the host turns out to be older', async () => {
      const el = mountPanel();
      await flush();
      await openMenu(el);
      [...document.querySelectorAll<HTMLElement>('.csm .csm-row')].find((row) => row.textContent?.includes('Commit…'))!.click();
      await flush();
      expect(document.querySelector('.csm-list')).not.toBeNull();
      apiMock.getGitStatus.mockResolvedValue(older());
      await useChanges().loadChanges('s1', { root: '/repo' });
      await flush();
      expect(document.querySelector('.csm-list')).toBeNull();
      expect(labels()).toEqual(['Last turn', 'Uncommitted']);
    });

    it('offers every view and no note for a folder that is not a git repository', async () => {
      apiMock.getGitStatus.mockRejectedValue(new Error('git unavailable at /repo: fatal: not a git repository'));
      const el = mountPanel();
      await flush();
      await openMenu(el);
      expect(labels()).toEqual(['Last turn', 'Uncommitted', 'Staged', 'Unstaged', 'Commit…', 'Branch']);
      expect(document.querySelector('.csm-note')).toBeNull();
    });
  });

  it('settles the header totals in the Branch scope when an untracked file has no line count', async () => {
    let finish!: (value: unknown) => void;
    const revision = {
      files: [
        { path: 'fresh.ts', indexStatus: 'unchanged', worktreeStatus: 'untracked', unstagedStats: { additions: 7, deletions: 0 } },
        { path: 'huge.log', indexStatus: 'unchanged', worktreeStatus: 'untracked' },
      ],
      additions: 7,
      deletions: 0,
    };
    apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
      if (input?.revision === undefined) return statusFixture();
      await new Promise((resolve) => { finish = resolve; });
      return { ...statusFixture(), revision };
    });
    const el = mountPanel();
    await flush();
    await pickScope(el, 'Branch');
    finish(undefined);
    await flush();
    expect(el.querySelector('.chdr')!.textContent).not.toContain('Counting');
    expect(el.querySelector('.chdr-tot')!.textContent).toContain('+7');
    expect([...el.querySelectorAll('.cfc-stg')].map((badge) => badge.textContent)).toEqual(['A', 'A']);
  });

  it('confirms copying a SHA or a path on the control itself without a toast', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const events: ToastEvent[] = [];
    const off = onToast((event) => { events.push(event); });
    const el = mountPanel();
    await flush();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      el.querySelector<HTMLButtonElement>('.cfc [aria-label="More"]')!.click();
      await flush();
      const copyPath = (): HTMLElement | null => document.querySelector('.cp-copy-path');
      expect(copyPath()!.textContent!.trim()).toBe('Copy path');
      copyPath()!.click();
      await flush();
      expect(writeText).toHaveBeenLastCalledWith('src/gitService.ts');
      expect(copyPath()!.textContent!.trim()).toBe('Copied');
      expect(copyPath()!.querySelector('[data-icon="check"]')).not.toBeNull();
      vi.advanceTimersByTime(1500);
      await vi.waitFor(() => { expect(copyPath()).toBeNull(); });

      el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
      await flush();
      [...document.querySelectorAll<HTMLElement>('.csm .csm-row')].find((row) => row.textContent?.includes('Commit…'))!.click();
      await flush();
      document.querySelector<HTMLElement>('.csm-list [role="option"]')!.click();
      await flush();
      el.querySelector<HTMLButtonElement>('.ccm-head')!.click();
      await flush();
      el.querySelector<HTMLButtonElement>('.ccm-copy')!.click();
      await flush();
      expect(writeText).toHaveBeenLastCalledWith('a'.repeat(40));
      expect(el.querySelector('.ccm-sha')!.textContent).toContain('Copied');
      expect(el.querySelector('.ccm-copy [data-icon="check"]')).not.toBeNull();
      vi.advanceTimersByTime(1500);
      await flush();
      expect(el.querySelector('.ccm-sha')!.textContent).not.toContain('Copied');
      expect(events).toEqual([]);
    } finally {
      vi.useRealTimers();
      off();
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('opens the tree overlay over the whole commit card and closes it only after a press on a card button', async () => {
    stubPanelWidth(585);
    changesStore().setScope('s1\0/repo', 'commit', { commitSha: 'a'.repeat(40) });
    const el = mountPanel();
    await flush();
    el.querySelector<HTMLButtonElement>('.ccm-head')!.click();
    await flush();
    el.querySelector<HTMLButtonElement>('.ctb-tree')!.click();
    await flush();
    const overlay = (): HTMLElement | null => el.querySelector<HTMLElement>('.cp-tree-frame.is-overlay');
    expect(overlay()!.style.top).toBe('');

    const copy = el.querySelector<HTMLButtonElement>('.ccm-copy')!;
    copy.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(overlay()).not.toBeNull();
    copy.click();
    await flush();
    expect(overlay()).toBeNull();
  });

  it('collapses and expands tree folders by mouse and keyboard and expands them while filtering', async () => {
    stubPanelWidth(1200);
    const el = mountPanel();
    await flush();
    const dir = (): HTMLButtonElement => el.querySelector<HTMLButtonElement>('.ctree-row.is-dir')!;
    const fileRows = (): number => el.querySelectorAll('.ctree-row.is-file').length;
    const press = async (key: string): Promise<void> => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await flush();
    };
    expect(dir().getAttribute('aria-expanded')).toBe('true');
    expect(fileRows()).toBe(2);

    dir().click();
    await flush();
    expect(dir().getAttribute('aria-expanded')).toBe('false');
    expect(fileRows()).toBe(0);

    const filter = el.querySelector<HTMLInputElement>('.ctree-filter input')!;
    filter.value = 'service';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(dir().getAttribute('aria-expanded')).toBe('true');
    expect(fileRows()).toBe(2);
    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(fileRows()).toBe(0);

    dir().focus();
    await press('ArrowRight');
    expect(fileRows()).toBe(2);
    await press('ArrowDown');
    expect(document.activeElement?.classList.contains('is-file')).toBe(true);
    await press('ArrowLeft');
    expect(document.activeElement).toBe(dir());
    await press('ArrowLeft');
    expect(fileRows()).toBe(0);
  });

  it('counts staged files in the footer only in the Uncommitted scope', async () => {
    const el = mountPanel();
    await flush();
    const footer = (): string => el.querySelector('.cp-dock')!.textContent!.replace(/\s+/g, ' ').trim();
    expect(footer()).toBe('2 files · 1 staged');
    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>('.csm .csm-row')].find((row) => row.querySelector('.csm-label')?.textContent === 'Unstaged')!.click();
    await flush();
    expect(footer()).toBe('2 files');
  });

  it('describes the last turn as the agent’s work', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([]);
    const el = mountPanel();
    await flush();
    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>('.csm .csm-row')].find((row) => row.textContent?.includes('Last turn'))!.click();
    await flush();
    expect(el.textContent).toContain('The agent did not change any files in its last reply.');
    expect(el.textContent).not.toContain('Kimi');
  });

  it('filters files in the jump box and toggles split layout', async () => {
    const el = mountPanel();
    await flush();

    const input = el.querySelector<HTMLInputElement>('.ctb-jump input')!;
    input.focus();
    input.value = 'test';
    input.dispatchEvent(new Event('input'));
    await flush();
    const options = el.querySelectorAll<HTMLButtonElement>('.ctb-qi');
    expect(options).toHaveLength(1);
    expect(options[0]!.textContent).toContain('gitService.test.ts');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(el.querySelector('.ctb-qo')).toBeNull();

    const treeToggle = el.querySelector<HTMLButtonElement>('.ctb-actions button[aria-label="File tree"]')!;
    expect(treeToggle.disabled).toBe(false);
    expect(el.querySelector('.ctree')).not.toBeNull();
    treeToggle.click();
    await flush();
    expect(el.querySelector('.ctree')).toBeNull();
    treeToggle.click();
    await flush();
    expect(el.querySelector('.ctree')).not.toBeNull();

    [...el.querySelectorAll<HTMLButtonElement>('.ctb-seg button')].find((b) => b.textContent?.includes('Side by side'))!.click();
    await flush();
    expect(changesStore().prefs.layout).toBe('split');
    const firstRow = el.querySelector<HTMLElement>('.cdl-srow')!;
    expect(firstRow.hasAttribute('data-line')).toBe(false);
    expect(firstRow.querySelector('.cdl-left')?.getAttribute('data-line')).toBe('10');
    expect(firstRow.querySelector('.cdl-code:not(.cdl-left)')?.getAttribute('data-line')).toBe('10');
  });

  it('updates Last turn to the latest turn when reselected from the scope menu', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([{ path: 'src/turn.ts', status: 'modified', additions: 1, deletions: 0 }]);
    const el = mountPanel();
    await flush();
    await useChanges().selectScope('s1', 'turn', { root: '/repo', turnNumber: 2 });
    await flush();
    expect(changesStore().viewOf('s1\0/repo').turnNumber).toBe(2);

    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>('.csm .ui-menu-item')]
      .find((b) => b.textContent?.includes('Last turn'))!
      .click();
    await flush();
    expect(changesStore().viewOf('s1\0/repo').turnNumber).toBe(4);
  });

  it('toggles individual file cards and reloads reused cards when switching to Last turn', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([{ path: 'src/gitService.ts', status: 'modified', additions: 1, deletions: 1 }]);
    apiMock.getTurnFileContent = vi.fn().mockImplementation(async (_sid: string, _turn: number, _path: string, phase: string) => ({
      version: 1,
      content: phase === 'start' ? 'turn before\n' : 'turn after\n',
    }));
    initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
    const el = mountPanel();
    await flush();

    const firstCard = el.querySelector<HTMLElement>('.cfc[data-path="src/gitService.ts"]')!;
    expect(firstCard.classList.contains('is-open')).toBe(true);
    firstCard.querySelector<HTMLButtonElement>('.cfc-tw')!.click();
    await flush();
    expect(firstCard.classList.contains('is-open')).toBe(false);
    firstCard.querySelector<HTMLButtonElement>('.cfc-tw')!.click();
    await flush();
    expect(firstCard.classList.contains('is-open')).toBe(true);

    await useChanges().selectScope('s1', 'turn', { root: '/repo', turnNumber: 5 });
    await flush();
    const turnCard = el.querySelector<HTMLElement>('.cfc[data-path="src/gitService.ts"]')!;
    expect(turnCard.textContent).toContain('turn after');
  });

  it('shows a revision error banner even when repository status is already loaded', async () => {
    const el = mountPanel();
    await flush();
    apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
      if (input?.revision?.scope === 'branch') throw new Error('unknown revision: no-such-branch');
      return statusFixture();
    });

    await useChanges().selectScope('s1', 'branch', { root: '/repo', baseRef: 'no-such-branch' });
    await flush();

    expect(el.querySelector('.cp-banner.is-error')?.textContent).toContain('no-such-branch');
  });

  it.each(['unified', 'split'] as const)('puts away a comment with Cancel in the %s layout without sending it', async (layout) => {
    changesStore().updatePrefs({ layout });
    const onAttachComment = vi.fn();
    const el = mountPanel(4, { onAttachComment });
    await flush();
    el.querySelector<HTMLButtonElement>('.cdl-plus:not(.cdl-plus-left)')!.click();
    await flush();
    const text = el.querySelector<HTMLTextAreaElement>('.ccb textarea')!;
    text.value = 'Never mind';
    text.dispatchEvent(new Event('input'));
    await flush();
    [...el.querySelectorAll<HTMLButtonElement>('.ccb-actions button')].find((button) => button.textContent?.trim() === 'Cancel')!.click();
    await vi.waitFor(() => expect(el.querySelector('.ccb')).toBeNull());
    expect(onAttachComment).not.toHaveBeenCalled();
  });

  it('emits attachComment when submitting an inline line comment', async () => {
    const attachComment = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(ChangesPanel, {
      sessionId: 's1',
      cwd: '/repo',
      root: '/repo',
      roots: ['/repo'],
      onAttachComment: attachComment,
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await flush();

    const plus = host.querySelector<HTMLButtonElement>('.cdl-row.is-add .cdl-plus')!;
    plus.click();
    await flush();
    const textarea = host.querySelector<HTMLTextAreaElement>('.ccb textarea')!;
    const submitBtn = host.querySelector<HTMLButtonElement>('.ccb-actions button:last-child')!;
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.querySelector('.ui-kbd')).not.toBeNull();
    textarea.value = 'Please rename this';
    textarea.dispatchEvent(new Event('input'));
    await flush();
    expect(submitBtn.disabled).toBe(false);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();

    expect(attachComment).toHaveBeenCalledTimes(1);
    expect(attachComment.mock.calls[0]![0]).toMatchObject({
      path: 'src/gitService.ts',
      line: 10,
      side: 'new',
      code: 'new line',
      comment: 'Please rename this',
    });
  });

  describe('while the working tree changes', () => {
    const FILE = 'src/gitService.ts';
    const card = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>(`.cfc[data-path="${FILE}"]`)!;
    const gaps = (el: HTMLElement): string[] => [...card(el).querySelectorAll('.cfc-exp')].map((gap) => gap.textContent!.trim());

    function serveFile(before: readonly string[], after: () => readonly string[]): void {
      apiMock.getFileDiff.mockImplementation(async (_sid, path, input) => ({
        path,
        diff: createTwoFilesPatch('a', 'b', `${before.join('\n')}\n`, `${after().join('\n')}\n`, '', '', { context: input.contextLines ?? 3 }),
        truncated: false,
      }));
    }

    function mountCommenting(onAttachComment = vi.fn()): HTMLElement {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'], onAttachComment });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      return host;
    }

    async function reload(): Promise<void> {
      await useChanges().loadChanges('s1', { root: '/repo' });
      await flush();
    }

    async function commentOn(el: HTMLElement, row: string, text: string): Promise<void> {
      [...card(el).querySelectorAll<HTMLElement>('.cdl-row')].find((item) => item.querySelector('.cdl-code')!.textContent === row)!.querySelector<HTMLButtonElement>('.cdl-plus')!.click();
      await flush();
      const input = el.querySelector<HTMLTextAreaElement>('.ccb textarea')!;
      input.value = text;
      input.dispatchEvent(new Event('input'));
      await flush();
    }

    const OLD = Array.from({ length: 90 }, (_, i) => `line ${i + 1}`);
    const EDITED = OLD.with(19, 'twenty').with(49, 'fifty').with(79, 'eighty');

    it('expands one gap of a file and leaves the others closed, also after a live refresh', async () => {
      let after: readonly string[] = EDITED;
      serveFile(OLD, () => after);
      const el = mountPanel();
      await flush();
      expect(gaps(el)).toEqual(['16 unchanged lines', '23 unchanged lines', '23 unchanged lines']);

      card(el).querySelectorAll<HTMLButtonElement>('.cfc-exp')[1]!.click();
      await flush();
      expect(gaps(el)).toEqual(['16 unchanged lines', '23 unchanged lines']);
      expect(card(el).textContent).toContain('line 35');
      expect(card(el).textContent).not.toContain('line 65');

      after = ['top', ...EDITED];
      await reload();
      expect(gaps(el)).toEqual(['13 unchanged lines', '23 unchanged lines']);
      expect(card(el).textContent).toContain('line 35');
    });

    it('keeps a half-written comment, its caret and its line through live edits, and says when the line is gone', async () => {
      const attach = vi.fn();
      let after: readonly string[] = EDITED;
      serveFile(OLD, () => after);
      const el = mountCommenting(attach);
      await flush();
      await commentOn(el, 'fifty', 'half written');
      el.querySelector<HTMLTextAreaElement>('.ccb textarea')!.setSelectionRange(4, 4);

      after = ['top', 'fifty', ...EDITED.with(47, 'forty-eight')];
      await reload();
      const box = (): HTMLElement => el.querySelector<HTMLElement>('.ccb')!;
      const input = (): HTMLTextAreaElement => box().querySelector('textarea')!;
      expect(box().previousElementSibling!.textContent).toContain('fifty');
      expect(box().querySelector('.ccb-head')!.textContent).toBe('Comment on gitService.ts:52');
      expect([input().value, document.activeElement === input(), input().selectionStart]).toEqual(['half written', true, 4]);

      after = ['top', ...EDITED.with(49, 'rewritten')];
      await reload();
      expect(card(el).querySelector('.ccb')).toBeNull();
      expect(box().textContent).toContain('This line is no longer in the diff. Your comment is kept.');
      expect(box().querySelector('.ccb-lost-code')!.textContent).toBe('fifty');
      expect([input().value, document.activeElement === input()]).toEqual(['half written', true]);

      box().querySelector<HTMLButtonElement>('.ccb-actions button:last-child')!.click();
      await flush();
      expect(attach).toHaveBeenCalledExactlyOnceWith({ path: FILE, line: 50, side: 'new', code: 'fifty', comment: 'half written', outdated: true });
      expect(el.querySelector('.ccb')).toBeNull();
    });

    it('slides the comment box open once, and not again when a live refresh moves it', async () => {
      const slid: string[] = [];
      Element.prototype.animate = function (this: Element) {
        if (this.classList.contains('ccb')) slid.push(this.querySelector('.ccb-head')!.textContent!);
        const animation = Object.assign(new EventTarget(), { cancel: vi.fn(), effect: null });
        queueMicrotask(() => animation.dispatchEvent(new Event('finish')));
        return animation as unknown as Animation;
      };
      document.documentElement.style.setProperty('--duration-slow', '260ms');
      try {
        let after: readonly string[] = EDITED;
        serveFile(OLD, () => after);
        const el = mountCommenting();
        await flush();
        await commentOn(el, 'fifty', 'half written');
        for (const next of [['top', 'fifty', ...EDITED.with(47, 'forty-eight')], EDITED.with(49, 'rewritten'), EDITED]) {
          after = next;
          await reload();
          expect(el.querySelectorAll('.ccb')).toHaveLength(1);
        }
        expect(card(el).querySelector('.ccb')).not.toBeNull();
        expect(slid).toEqual(['Comment on gitService.ts:50']);
      } finally {
        Reflect.deleteProperty(Element.prototype, 'animate');
        document.documentElement.style.removeProperty('--duration-slow');
      }
    });

    it('keeps the comment when the file leaves the list and puts it back on its line when the file returns', async () => {
      serveFile(OLD, () => EDITED);
      const el = mountCommenting();
      await flush();
      await commentOn(el, 'fifty', 'half written');
      apiMock.getGitStatus.mockResolvedValue({ ...statusFixture(), files: [] });
      await reload();
      expect(card(el)).toBeNull();
      expect(el.querySelector<HTMLTextAreaElement>('.ccb textarea')!.value).toBe('half written');
      apiMock.getGitStatus.mockResolvedValue(statusFixture());
      await reload();
      expect(card(el).querySelector<HTMLTextAreaElement>('.ccb textarea')!.value).toBe('half written');
      expect(el.querySelector('.ccb-lost')).toBeNull();
    });

    it('does not swap the diff under an input method that is composing', async () => {
      let after: readonly string[] = EDITED;
      serveFile(OLD, () => after);
      const el = mountCommenting();
      await flush();
      await commentOn(el, 'fifty', 'ni');
      const input = el.querySelector<HTMLTextAreaElement>('.ccb textarea')!;
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      after = ['top', ...EDITED.with(47, 'forty-eight')];
      await reload();
      expect(el.querySelector('.ccb textarea')).toBe(input);
      expect(card(el).textContent).not.toContain('forty-eight');
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      await flush();
      expect(card(el).textContent).toContain('forty-eight');
      expect(el.querySelector('.ccb-head')!.textContent).toBe('Comment on gitService.ts:51');
    });

    it('attaches a comment on a deleted line to the old side', async () => {
      const attach = vi.fn();
      serveFile(OLD, () => ['top', ...OLD.toSpliced(49, 1)]);
      const el = mountCommenting(attach);
      await flush();
      await commentOn(el, 'line 50', 'why?');
      expect(el.querySelector('.ccb-head')!.textContent).toBe('Comment on gitService.ts:50 (deleted line)');
      el.querySelector<HTMLButtonElement>('.ccb-actions button:last-child')!.click();
      expect(attach).toHaveBeenCalledExactlyOnceWith({ path: FILE, line: 50, side: 'old', code: 'line 50', comment: 'why?' });
    });
  });

  async function refresh(el: HTMLElement): Promise<void> {
    el.querySelector<HTMLButtonElement>('.ctb-actions [aria-label="Refresh"]')!.click();
    await flush();
  }

  function refreshNote(el: HTMLElement): string {
    const done = el.querySelector('.ctb-refresh.is-done') !== null;
    const note = el.querySelector('.ctb-actions [role="status"]')!.textContent!;
    expect(done).toBe(note !== '');
    return note;
  }

  it('shows a check mark on the refresh button for a moment after each refresh, and no toast', async () => {
    const events: ToastEvent[] = [];
    const off = onToast((event) => { events.push(event); });
    const el = mountPanel();
    await flush();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(refreshNote(el)).toBe('');
      await refresh(el);
      expect(refreshNote(el)).toBe('Changes refreshed');
      vi.advanceTimersByTime(1000);
      await refresh(el);
      vi.advanceTimersByTime(1000);
      await flush();
      expect(refreshNote(el)).toBe('Changes refreshed');
      vi.advanceTimersByTime(500);
      await flush();
      expect(refreshNote(el)).toBe('');
      expect(events).toEqual([]);
    } finally {
      vi.useRealTimers();
      off();
    }
  });

  it('opens Jump to file with the exact find shortcut only', async () => {
    const el = mountPanel();
    await flush();
    const press = async (target: EventTarget, init: KeyboardEventInit): Promise<boolean> => {
      const event = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      await flush();
      return event.defaultPrevented;
    };
    const find = isApplePlatform() ? { metaKey: true } : { ctrlKey: true };
    const panel = el.querySelector<HTMLElement>('.cp')!;
    panel.dispatchEvent(new MouseEvent('mouseenter'));
    for (const target of [panel, document.body]) {
      for (const extra of [{ shiftKey: true, key: 'F' }, { altKey: true }, { metaKey: true, ctrlKey: true }]) {
        expect(await press(target, { ...find, ...extra })).toBe(false);
        expect(el.querySelector('#changes-jump-list')).toBeNull();
      }
      expect(await press(target, find)).toBe(true);
      expect(el.querySelector('#changes-jump-list')).not.toBeNull();
      el.querySelector('.ctb-jump input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flush();
    }
  });

  describe('when git fails', () => {
    const gitError = (reason?: string) => new DaemonApiError({
      code: 40908, msg: 'git unavailable at /repo: fatal: broken', requestId: 'r', details: reason === undefined ? null : { reason },
    });

    it('says the first read failed, not that the folder is no repository, and reads again on retry', async () => {
      apiMock.getGitStatus.mockRejectedValue(gitError('git_failed'));
      const el = mountPanel();
      expect(el.textContent).not.toContain('0 files');
      await flush();
      expect(el.textContent).toContain('Couldn’t read git changes');
      expect(el.textContent).not.toContain('This folder is not a git repository.');
      expect(el.textContent).not.toContain('0 files');

      apiMock.getGitStatus.mockResolvedValue(statusFixture());
      [...el.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Retry')!.click();
      await flush();
      expect(el.querySelector('.cfc')).not.toBeNull();
      expect(el.textContent).not.toContain('Couldn’t read git changes');
    });

    it.each(['not_a_repository', undefined])('says the folder is no repository and offers no retry when the reason is %s', async (reason) => {
      apiMock.getGitStatus.mockRejectedValue(gitError(reason));
      const el = mountPanel();
      await flush();
      expect(el.textContent).toContain('This folder is not a git repository.');
      expect(el.textContent).toContain('0 files');
      expect([...el.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Retry')).toBe(false);
    });

    it.each([
      ['the status', () => apiMock.getGitStatus.mockRejectedValue(new Error('git unavailable at /repo: fatal: bad index')), 'fatal: bad index'],
      ['the line counts', () => apiMock.getGitStatus.mockResolvedValue({ ...statusFixture(), statsError: 'git diff-files: fatal' }), 'git diff-files: fatal'],
    ])('warns instead of confirming when %s cannot be read, until a refresh works', async (_name, breakGit, reason) => {
      const el = mountPanel();
      await flush();
      breakGit();
      await refresh(el);
      expect(refreshNote(el)).toBe('');
      const banner = el.querySelector('.cp-banner')!;
      expect(banner.querySelector('.cp-banner-text')!.firstElementChild!.textContent).toBe('Could not update. These changes may be out of date.');
      expect(banner.querySelector('.cp-banner-reason')!.textContent).toBe(reason);
      expect(el.querySelector('.cfc')).not.toBeNull();

      apiMock.getGitStatus.mockResolvedValue(statusFixture());
      await refresh(el);
      expect(el.querySelector('.cp-banner')).toBeNull();
      expect(refreshNote(el)).toBe('Changes refreshed');
    });

    it('marks a file whose diff could not be updated and shows no check mark', async () => {
      const el = mountPanel();
      await flush();
      apiMock.getFileDiff.mockRejectedValue(new Error('fatal: bad object'));
      await refresh(el);
      expect(refreshNote(el)).toBe('');
      expect(el.querySelector('.cfc-stale')!.textContent).toContain('Could not update this diff. It may be out of date.');
      expect(el.querySelector('.cfc')!.textContent).toContain('new line');
    });

    it.each([
      { when: 'could not be loaded', failsFirst: true, note: '.cfc-placeholder' },
      { when: 'could not be updated', failsFirst: false, note: '.cfc-stale' },
    ])('loads a diff that $when again on Retry', async ({ failsFirst, note }) => {
      const diffs = apiMock.getFileDiff.getMockImplementation()!;
      const fail = () => apiMock.getFileDiff.mockRejectedValue(new Error('fatal: bad object'));
      if (failsFirst) fail();
      const el = mountPanel();
      await flush();
      if (!failsFirst) {
        fail();
        await refresh(el);
      }
      await vi.waitFor(() => expect(el.querySelector(`.cfc ${note} .cfc-link`)).not.toBeNull());

      apiMock.getFileDiff.mockImplementation(diffs);
      await nextMillisecond();
      el.querySelector<HTMLButtonElement>(`.cfc ${note} .cfc-link`)!.click();
      await vi.waitFor(() => {
        expect(el.querySelector('.cfc')!.querySelector(note)).toBeNull();
        expect(el.querySelector('.cfc')!.textContent).toContain('new line');
      });
    });

    it('shows no check mark in Last turn while git is broken', async () => {
      apiMock.getTurnFileChanges.mockResolvedValue([]);
      const el = mountPanel();
      await flush();
      apiMock.getGitStatus.mockRejectedValue(new Error('fatal: bad index'));
      await pickScope(el, 'Last turn');
      await refresh(el);
      expect(refreshNote(el)).toBe('');
      expect(el.querySelector('.cp-banner')).not.toBeNull();
    });
  });

  it('counts the commits of a branch without an upstream in the footer and the scope menu', async () => {
    const commits = ['3', '2', '1', '0'].map((n) => ({
      ...statusFixture().commits![0]!, sha: n.repeat(40), parents: n === '0' ? [] : [String(Number(n) - 1).repeat(40)], local: false,
    }));
    const status = { ...statusFixture(), ahead: 0, upstream: undefined, commits, refs: [{ ...statusFixture().refs![0]!, sha: '0'.repeat(40) }] };
    apiMock.getGitStatus.mockImplementation(async (_sid, input) => ({
      ...status,
      ...(input?.revision ? { revision: { files: status.files, additions: 0, deletions: 0, base: 'origin/main', mergeBase: '0'.repeat(40) } } : {}),
    }));
    const el = mountPanel();
    await flush();
    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    expect([...document.querySelectorAll('.csm .csm-row')].at(-1)!.querySelector('.csm-right')!.textContent).toBe('3 commits');
    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    await pickScope(el, 'Branch');
    expect(el.querySelector('.cp-dock')!.textContent!.trim()).toBe('3 commits and uncommitted work, compared with origin/main');
  });

  it('opens the Changes panel on the turn scope from the turn files summary card, at the file when one is clicked', async () => {
    const openDiff = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(TurnFilesSummary, {
      changes: [
        { path: '/repo/src/a.ts', added: 3, removed: 1, status: 'modified', daemonTurnId: 7 },
        { path: '/repo/src/b.ts', added: 1, removed: 0, status: 'added', daemonTurnId: 7 },
      ],
      daemonTurnId: 7,
      cwd: '/repo',
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(panelApiKey, { openDiff } as never);
    app.mount(host);
    await nextTick();

    const button = host.querySelector<HTMLButtonElement>('.tf-review')!;
    expect(button.textContent).toBe('Review changes');
    button.click();
    expect(openDiff).toHaveBeenCalledExactlyOnceWith({ scope: 'turn', turnNumber: 7, turnNumbers: [7] });
    expect(openDiff.mock.calls[0]![0].path).toBeUndefined();

    host.querySelector<HTMLButtonElement>('button.tf-file[data-file-path="/repo/src/b.ts"]')!.click();
    expect(openDiff).toHaveBeenLastCalledWith({ scope: 'turn', turnNumber: 7, turnNumbers: [7], path: '/repo/src/b.ts' });
  });

  it('reviews all continuation segments when a turn spans multiple daemon turns', async () => {
    const openDiff = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(TurnFilesSummary, {
      changes: [
        { path: '/repo/src/early.ts', added: 2, removed: 0, status: 'added', daemonTurnId: 5 },
        { path: '/repo/src/late.ts', added: 1, removed: 0, status: 'added', daemonTurnId: 7 },
      ],
      daemonTurnId: 7,
      cwd: '/repo',
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(panelApiKey, { openDiff } as never);
    app.mount(host);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.tf-review')!.click();
    expect(openDiff).toHaveBeenLastCalledWith({ scope: 'turn', turnNumber: 7, turnNumbers: [5, 7] });
    host.querySelector<HTMLButtonElement>('button.tf-file[data-file-path="/repo/src/early.ts"]')!.click();
    expect(openDiff).toHaveBeenLastCalledWith({ scope: 'turn', turnNumber: 7, turnNumbers: [5, 7], path: '/repo/src/early.ts' });

    apiMock.getTurnFileChanges.mockImplementation(async (_sid: string, turn: number) =>
      turn === 5
        ? [{ path: '/repo/src/early.ts', status: 'added', additions: 2, deletions: 0 }]
        : [{ path: '/repo/src/late.ts', status: 'added', additions: 1, deletions: 0 }],
    );
    apiMock.getTurnFileContent = vi.fn().mockResolvedValue({ version: 1, content: 'line\n' });
    initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
    await useChanges().selectScope('s1', 'turn', { root: '/repo', turnNumber: 7 });
    changesStore().setScope('s1\0/repo', 'turn', { turnNumber: 7, turnNumbers: [5, 7] });
    await useChanges().loadChanges('s1', { root: '/repo' });
    const files = useChanges().changeFilesOf('s1\0/repo', '/repo');
    expect(files.map((f) => [f.path, f.turnNumber]).toSorted()).toEqual([
      ['src/early.ts', 5],
      ['src/late.ts', 7],
    ]);
  });

  it('reacts when the store scope is set externally via openDiff options', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([{ path: '/repo/src/turn-edit.ts', status: 'modified', additions: 2, deletions: 1 }]);
    const el = mountPanel();
    await flush();

    changesStore().setScope('s1\0/repo', 'turn', { turnNumber: 3 });
    await flush();

    expect(apiMock.getTurnFileChanges).toHaveBeenCalledWith('s1', 3, expect.anything());
    expect(el.querySelector('.chdr-scope')?.textContent).toContain('Last turn');
    expect(el.querySelector('.cfc')?.getAttribute('data-path')).toBe('src/turn-edit.ts');
  });

  it('scrolls to the file requested through openDiff options and keeps it in place while diffs above it load', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([
      { path: '/repo/src/a.ts', status: 'modified', additions: 1, deletions: 1 },
      { path: '/repo/src/b.ts', status: 'modified', additions: 1, deletions: 1 },
    ]);
    const contents: Array<() => void> = [];
    let held = true;
    apiMock.getTurnFileContent = vi.fn().mockImplementation((_sid: string, _turn: number, _path: string, phase: string) =>
      new Promise((resolve) => {
        const finish = () => resolve({ version: 1, content: phase === 'start' ? 'before\n' : 'after\n' });
        if (held) contents.push(finish);
        else finish();
      }),
    );
    initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
    let targetTop = 900;
    const offsetTop = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset['path'] === 'src/b.ts' ? targetTop : 0;
    });
    try {
      const el = mountPanel();
      await flush();
      const list = el.querySelector<HTMLElement>('.cp-list')!;
      expect(list.scrollTop).toBe(0);

      changesStore().setScope('s1\0/repo', 'turn', { turnNumber: 7, turnNumbers: [7] });
      changesStore().panelStateOf('s1\0/repo').revealPath = '/repo/src/b.ts';
      await flush();

      expect(el.querySelector('.cfc.is-current')?.getAttribute('data-path')).toBe('src/b.ts');
      expect(changesStore().panelStateOf('s1\0/repo').revealPath).toBeNull();
      expect(list.scrollTop).toBe(888);

      targetTop = 1500;
      held = false;
      for (const finish of contents) finish();
      await flush();
      expect(el.querySelector('.cfc[data-path="src/a.ts"]')!.textContent).toContain('after');
      expect(list.scrollTop).toBe(1488);

      list.dispatchEvent(new WheelEvent('wheel'));
      targetTop = 2000;
      await useChanges().loadChangeDiff('s1', 'src/a.ts', { root: '/repo', cwd: '/repo', sourcePath: '/repo/src/a.ts', turnNumber: 7, force: true });
      await flush();
      expect(list.scrollTop).toBe(1488);
    } finally {
      offsetTop.mockRestore();
    }
  });

  it('drops a requested file that the loaded changes do not contain', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([{ path: '/repo/src/a.ts', status: 'modified', additions: 1, deletions: 1 }]);
    apiMock.getTurnFileContent = vi.fn().mockResolvedValue({ version: 1, content: 'line\n' });
    initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
    const el = mountPanel();
    await flush();

    changesStore().setScope('s1\0/repo', 'turn', { turnNumber: 7, turnNumbers: [7] });
    changesStore().panelStateOf('s1\0/repo').revealPath = '/repo/src/gone.ts';
    await flush();

    expect(el.querySelector('.cfc')?.getAttribute('data-path')).toBe('src/a.ts');
    expect(el.querySelector('.cfc.is-current')).toBeNull();
    expect(changesStore().panelStateOf('s1\0/repo').revealPath).toBeNull();
  });

  it('keeps only options the wide toolbar does not show in the display menu, grouped with radios and checkboxes', async () => {
    stubPanelWidth(1200);
    const el = mountPanel();
    await flush();
    expect(el.querySelector('.ctb-seg')).not.toBeNull();
    expect(el.querySelector('.ctb-actions button[aria-label="Word wrap"]')).not.toBeNull();
    expect(el.querySelector('.cp-tree-frame:not(.is-overlay)')).not.toBeNull();

    await openDisplayMenu(el);
    expect(menuLabels()).toEqual([
      'Layout',
      'Auto (currently: Unified)',
      'Display',
      'Highlight changed words',
      'Hide whitespace changes',
      'Files',
      'Group by folder',
      'Put tests and generated files last',
    ]);
    const menu = document.querySelector<HTMLElement>('.ctb-display-menu')!;
    expect(menu.querySelectorAll('[role="menuitemradio"] .cm-mark')).toHaveLength(1);
    expect(menu.querySelectorAll('[role="menuitemcheckbox"] .cm-box')).toHaveLength(4);
    expect(menu.querySelectorAll('.ui-menu-sep')).toHaveLength(2);
    const highlight = [...menu.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((item) => item.textContent?.includes('Highlight'))!;
    expect(highlight.getAttribute('aria-checked')).toBe('true');
    expect(highlight.firstElementChild?.classList.contains('cm-box')).toBe(true);
  });

  it('collapses layout, wrap and tree into the display menu and opens the tree as a dismissible overlay when narrow', async () => {
    stubPanelWidth(420);
    const el = mountPanel();
    await flush();
    expect(el.querySelector('.ctb-seg')).toBeNull();
    expect(el.querySelector('.ctb-actions button[aria-label="Word wrap"]')).toBeNull();
    expect(el.querySelector('.ctb-tree')).toBeNull();
    expect(el.querySelector('.cp-tree-frame')).toBeNull();

    await openDisplayMenu(el);
    expect(menuLabels()).toEqual([
      'Layout',
      'Auto (currently: Unified)',
      'Unified',
      'Side by side',
      'Display',
      'Word wrap',
      'Highlight changed words',
      'Hide whitespace changes',
      'Files',
      'Show file tree',
      'Group by folder',
      'Put tests and generated files last',
    ]);
    const unified = [...document.querySelectorAll<HTMLElement>('.ctb-display-menu [role="menuitemradio"]')].find((item) => item.textContent?.trim() === 'Unified')!;
    expect(unified.getAttribute('aria-checked')).toBe('true');
    [...document.querySelectorAll<HTMLButtonElement>('.ctb-display-menu .ui-menu-item')].find((item) => item.textContent?.includes('Show file tree'))!.click();
    await flush();
    expect(el.querySelector('.ctb-more')!.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('.cp-tree-frame.is-overlay .ctree')).not.toBeNull();

    el.querySelector<HTMLButtonElement>('.ctree-row.is-file')!.click();
    await flush();
    expect(el.querySelector('.cp-tree-frame')).toBeNull();
    expect(changesStore().prefs.showTree).toBe(true);
  });

  it('shows the changes the way each display option says, and back again', async () => {
    apiMock.getFileDiff.mockImplementation(async (_sid, path) => ({
      path,
      diff: '@@ -1,2 +1,2 @@\n-const port = 80;\n-  run();\n+const port = 90;\n+    run();\n',
      truncated: false,
    }));
    stubPanelWidth(420);
    const el = mountPanel();
    await flush();
    const option = async (label: string) => {
      if (document.querySelector('.ctb-display-menu') === null) await openDisplayMenu(el);
      return [...document.querySelectorAll<HTMLElement>('.ctb-display-menu .ui-menu-item')].find((item) => item.textContent?.trim().startsWith(label))!;
    };
    const choose = async (label: string) => {
      (await option(label)).click();
      await flush();
    };
    const checked = async (label: string) => (await option(label)).getAttribute('aria-checked') === 'true';
    const startsOn = ['Highlight changed words', 'Put tests and generated files last'];
    const shown = {
      'Hide whitespace changes': () => el.querySelector('.cfc')!.querySelectorAll('.cdl-row.is-del').length,
      'Highlight changed words': () => el.querySelector('.cfc')!.querySelectorAll('mark').length > 0,
      'Word wrap': () => el.querySelector('.cdl-wrap') !== null,
      'Group by folder': () => [...el.querySelectorAll('.cp-group-name')].map((group) => group.textContent),
      'Put tests and generated files last': () => [...el.querySelectorAll('.cfc-name')].map((name) => name.textContent),
    };
    const expected: Record<keyof typeof shown, [unknown, unknown]> = {
      'Hide whitespace changes': [2, 1],
      'Highlight changed words': [true, false],
      'Word wrap': [false, true],
      'Group by folder': [[], ['src/']],
      'Put tests and generated files last': [['gitService.ts', 'gitService.test.ts'], ['gitService.test.ts', 'gitService.ts']],
    };
    for (const [label, read] of Object.entries(shown)) {
      const [before, after] = expected[label as keyof typeof shown];
      const on = startsOn.includes(label);
      expect([read(), await checked(label)], label).toEqual([before, on]);
      await choose(label);
      expect([read(), await checked(label)], label).toEqual([after, !on]);
      await choose(label);
      expect([read(), await checked(label)], label).toEqual([before, on]);
    }

    const split = () => el.querySelector('.cdl-split') !== null;
    await choose('Side by side');
    expect(split()).toBe(true);
    await choose('Auto');
    expect([split(), changesStore().prefs.layout]).toEqual([false, 'auto']);
    await choose('Side by side');
    await choose('Unified');
    expect([split(), changesStore().prefs.layout]).toEqual([false, 'unified']);
  });

  it('goes to a found file by mouse and clears what was typed with its button', async () => {
    const el = mountPanel();
    await flush();
    const input = el.querySelector<HTMLInputElement>('.ctb-jump input')!;
    const search = async () => {
      input.focus();
      input.value = 'test';
      input.dispatchEvent(new Event('input'));
      await flush();
    };
    await search();
    input.blur();
    el.querySelector<HTMLButtonElement>('.ctb-jump button[aria-label="Dismiss"]')!.click();
    await flush();
    expect([input.value, document.activeElement === input]).toEqual(['', true]);

    const list = el.querySelector<HTMLElement>('.cp-list')!;
    const file = () => el.querySelectorAll<HTMLElement>('.cfc')[1]!;
    Object.defineProperty(list, 'scrollHeight', { value: 2000 });
    Object.defineProperty(file(), 'offsetTop', { value: 900 });
    file().querySelector<HTMLButtonElement>('.cfc-path')!.click();
    await flush();
    expect(file().querySelector('[aria-expanded="false"]')).not.toBeNull();
    await search();
    el.querySelector<HTMLElement>('.ctb-qi')!.click();
    await flush();
    expect(el.querySelector('.ctb-qo')).toBeNull();
    expect(file().textContent).toContain('gitService.test.ts');
    expect(file().querySelector('[aria-expanded="true"]')).not.toBeNull();
    expect(list.scrollTop).toBeGreaterThan(800);
  });

  it('selects the first found file again when the user types on after moving down', async () => {
    const el = mountPanel();
    await flush();
    const input = el.querySelector<HTMLInputElement>('.ctb-jump input')!;
    const type = async (text: string) => {
      input.value = text;
      input.dispatchEvent(new Event('input'));
      await flush();
    };
    const selected = () => [...el.querySelectorAll('.ctb-qi')].map((item) => item.getAttribute('aria-selected'));
    input.focus();
    await type('gitS');
    expect(selected()).toEqual(['true', 'false']);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    await flush();
    expect(selected()).toEqual(['false', 'true']);
    await type('gitSe');
    expect(selected()).toEqual(['true', 'false']);
  });

  it('opens a file of the list in the chosen application', async () => {
    const open = vi.fn(async () => {});
    const el = mountPanel(4, {}, { catalog: async () => [{ id: 'zed', label: 'Zed' }], icon: () => undefined, open });
    await flush();
    el.querySelector<HTMLButtonElement>('.cfc button[aria-label="More"]')!.click();
    await flush();
    [...document.querySelectorAll<HTMLElement>('.cp-file-menu .ui-menu-item')].find((item) => item.textContent?.includes('Zed'))!.click();
    await flush();
    expect(open.mock.calls).toEqual([['zed', { path: '/repo/src/gitService.ts' }]]);
    await vi.waitFor(() => expect(document.querySelector('.cp-file-menu')).toBeNull());
  });

  it('wraps long lines from the wide toolbar', async () => {
    stubPanelWidth(1200);
    const el = mountPanel();
    await flush();
    const wrap = el.querySelector<HTMLButtonElement>('.ctb-actions button[aria-label="Word wrap"]')!;
    for (const wrapped of [true, false]) {
      wrap.click();
      await flush();
      expect(el.querySelector('.cdl-wrap') !== null).toBe(wrapped);
    }
  });

  it('collapses and expands all files at once', async () => {
    const el = mountPanel();
    await flush();
    const open = () => [...el.querySelectorAll('.cfc [aria-expanded]')].map((toggle) => toggle.getAttribute('aria-expanded'));
    expect(open()).toEqual(['true', 'true']);
    el.querySelector<HTMLButtonElement>('.ctb-actions button[aria-label="Collapse all"]')!.click();
    await flush();
    expect(open()).toEqual(['false', 'false']);
    el.querySelector<HTMLButtonElement>('.ctb-actions button[aria-label="Expand all"]')!.click();
    await flush();
    expect(open()).toEqual(['true', 'true']);
  });

  it('starts the narrow tree closed and dismisses its overlay on Esc and outside clicks', async () => {
    stubPanelWidth(585);
    const el = mountPanel();
    await flush();
    const treeButton = el.querySelector<HTMLButtonElement>('.ctb-tree')!;
    expect(el.querySelector('.cp-tree-frame')).toBeNull();
    expect(treeButton.getAttribute('aria-pressed')).toBe('false');

    treeButton.click();
    await flush();
    expect(el.querySelector('.cp-tree-frame.is-overlay')).not.toBeNull();
    expect(treeButton.getAttribute('aria-pressed')).toBe('true');
    el.querySelector<HTMLElement>('.cp')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(el.querySelector('.cp-tree-frame')).toBeNull();

    treeButton.click();
    await flush();
    el.querySelector<HTMLElement>('.ctree')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    el.querySelector<HTMLElement>('.ctb-more')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(el.querySelector('.cp-tree-frame')).not.toBeNull();
    el.querySelector<HTMLElement>('.cfc')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();
    expect(el.querySelector('.cp-tree-frame')).toBeNull();
  });

  it('focuses the tree overlay when it opens so Esc reaches it, and re-docks a hidden tree in Auto layout', async () => {
    stubPanelWidth(585);
    const narrow = mountPanel();
    await flush();
    narrow.querySelector<HTMLButtonElement>('.ctb-tree')!.click();
    await flush();
    expect(narrow.querySelector('.ctree')!.contains(document.activeElement)).toBe(true);
    app!.unmount();
    host!.remove();

    changesStore().updatePrefs({ layout: 'auto', showTree: true });
    stubPanelWidth(850);
    const el = mountPanel();
    await flush();
    const treeButton = el.querySelector<HTMLButtonElement>('.ctb-tree')!;
    expect(el.querySelector('.cp-tree-frame:not(.is-overlay)')).not.toBeNull();
    treeButton.click();
    await flush();
    expect(el.querySelector('.cp-tree-frame')).toBeNull();
    expect(el.querySelector('.cdl-srow')).not.toBeNull();
    treeButton.click();
    await flush();
    expect(el.querySelector('.cp-tree-frame:not(.is-overlay)')).not.toBeNull();
    expect(el.querySelector('.cdl-srow')).toBeNull();
    expect(changesStore().prefs.showTree).toBe(true);
  });

  it('picks split or unified by width in Auto layout and switches to an explicit layout from the toolbar', async () => {
    changesStore().updatePrefs({ layout: 'auto' });
    stubPanelWidth(1200);
    const el = mountPanel();
    await flush();
    expect(el.querySelector('.cdl-srow')).not.toBeNull();
    const seg = el.querySelector<HTMLElement>('.ctb-seg')!;
    expect(seg.classList.contains('is-auto')).toBe(true);
    expect(seg.querySelectorAll('button')).toHaveLength(2);
    expect(seg.querySelector('[aria-selected="true"]')?.textContent).toContain('Side by side');
    expect(seg.getAttribute('aria-label')).toContain('Auto by width, currently Side by side');
    await openDisplayMenu(el);
    expect(menuLabels()).toContain('Auto (currently: Side by side)');
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flush();

    [...seg.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Unified'))!.click();
    await flush();
    expect(changesStore().prefs.layout).toBe('unified');
    expect(el.querySelector('.cdl-srow')).toBeNull();
    expect(el.querySelector<HTMLElement>('.ctb-seg')!.classList.contains('is-auto')).toBe(false);

    app!.unmount();
    host!.remove();
    changesStore().updatePrefs({ layout: 'auto' });
    stubPanelWidth(900);
    const narrow = mountPanel();
    await flush();
    expect(narrow.querySelector('.cdl-srow')).toBeNull();
    expect(narrow.querySelector('.cp-tree-frame:not(.is-overlay)')).not.toBeNull();
  });

  it('keeps rendered diffs and restores scroll position when remounted across tab switches', async () => {
    let resolveDiff!: (value: { path: string; diff: string; truncated: boolean }) => void;
    const el = mountPanel();
    await flush();
    const list = el.querySelector<HTMLElement>('.cp-list')!;
    list.scrollTop = 180;
    list.dispatchEvent(new Event('scroll'));

    app!.unmount();
    host.remove();
    apiMock.getFileDiff.mockImplementationOnce(
      () => new Promise((resolve) => { resolveDiff = resolve; }),
    );

    const remounted = mountPanel();
    await nextTick();
    await nextTick();
    expect(remounted.querySelector('.cfc-loading')).toBeNull();
    expect(remounted.querySelectorAll('.cdl-row').length).toBeGreaterThan(0);
    await flush();
    expect(remounted.querySelector('.cfc-refresh-spinner')).not.toBeNull();
    expect(remounted.querySelector('.cp-list')!.scrollTop).toBe(180);

    resolveDiff({ path: 'src/gitService.ts', diff: '@@ -10,1 +10,2 @@\n-old line\n+new line\n+another line\n', truncated: false });
    await flush();
    expect(remounted.querySelector('.cp-list')!.scrollTop).toBe(180);
  });

  it('checks a typed base before using it and ignores an answer for older text', async () => {
    const answers = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    apiMock.getGitStatus.mockImplementation((_sid, input) => {
      const revision = input?.revision;
      if (revision?.scope === 'commit') return new Promise((resolve, reject) => answers.set(revision.ref, { resolve, reject }));
      return Promise.resolve({ ...statusFixture(), ...(revision ? { revision: { files: statusFixture().files, additions: 6, deletions: 2 } } : {}) });
    });
    changesStore().setScope('s1\u0000/repo', 'branch', { baseRef: 'origin/main' });
    const el = mountPanel();
    await flush();
    el.querySelector<HTMLButtonElement>('.chdr-base')!.click();
    await flush();
    const input = document.querySelector<HTMLInputElement>('.csm input')!;
    const type = async (text: string): Promise<void> => {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
    };
    const submit = async (text: string): Promise<void> => {
      await type(text);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await flush();
    };
    const problem = (): string => document.querySelector('.csm-problem')!.textContent!.trim();
    const base = (): string => el.querySelector('.chdr-base')!.textContent!;

    await submit('test');
    expect(document.querySelector('.csm [aria-busy="true"]')).not.toBeNull();
    answers.get('test')!.reject(new DaemonApiError({ code: 40409, msg: 'unknown commit: test', requestId: 'r' }));
    await flush();
    expect(problem()).toBe('No branch, tag or commit named “test”.');
    expect(input.value).toBe('test');
    expect(base()).toContain('origin/main');
    expect(el.querySelectorAll('.cfc')).toHaveLength(2);

    await submit('slow');
    expect(problem()).toBe('');
    await type('slower');
    answers.get('slow')!.resolve(statusFixture());
    await flush();
    expect(base()).toContain('origin/main');
    expect(document.querySelector('.csm')).not.toBeNull();

    await submit('offline');
    answers.get('offline')!.reject(new Error('socket closed'));
    await flush();
    expect(problem()).toBe('Couldn’t check “offline” just now. Try again.');

    await submit('v1');
    answers.get('v1')!.resolve(statusFixture());
    await flush();
    expect(base()).toContain('v1');
    expect(changesStore().viewOf('s1\u0000/repo').baseRef).toBe('v1');
  });

  describe('while another base loads', () => {
    interface Held { readonly base: string; readonly path: string; readonly answer: (line: string) => void; readonly fail: () => void }
    let held: Held[];
    let holding: boolean;

    beforeEach(() => {
      held = [];
      holding = false;
      apiMock.getGitStatus.mockImplementation(async () => ({ ...statusFixture(), revision: { files: statusFixture().files, additions: 6, deletions: 2 } }));
      apiMock.getFileDiff.mockImplementation((_sid: string, path: string, input: { base: string }, options: { signal: AbortSignal }) => {
        const answerOf = (line: string) => ({ path, diff: `@@ -10,1 +10,1 @@\n-old line\n+${line}\n`, truncated: false });
        if (!holding) return Promise.resolve(answerOf(`from ${input.base}`));
        return new Promise((done, fail) => {
          options.signal.addEventListener('abort', () => fail(Object.assign(new Error('aborted'), { name: 'AbortError' })));
          held.push({ base: input.base, path, answer: (line) => done(answerOf(line)), fail: () => fail(new Error('git broke')) });
        });
      });
    });

    const cardOf = (el: HTMLElement): HTMLElement => el.querySelector<HTMLElement>('.cfc[data-path="src/gitService.ts"]')!;
    const last = (base: string): Held => held.findLast((one) => one.base === base && one.path === 'src/gitService.ts')!;
    const compareWith = async (baseRef: string): Promise<void> => {
      changesStore().setScope('s1\0/repo', 'branch', { baseRef });
      await flush();
    };
    const openOn = async (baseRef: string): Promise<HTMLElement> => {
      const el = mountPanel();
      await flush();
      await compareWith(baseRef);
      expect(cardOf(el).textContent).toContain(`from ${baseRef}`);
      holding = true;
      return el;
    };

    it('keeps the lines on screen, marked as loading and closed to comments, until the new ones arrive', async () => {
      const el = await openOn('main');
      await compareWith('older');
      expect(cardOf(el).querySelector('.cfc-loading')).toBeNull();
      expect(cardOf(el).textContent).toContain('from main');
      expect(cardOf(el).querySelector('.cfc-pending')?.textContent).toContain('Loading');
      expect(cardOf(el).querySelector('.cfc-body')?.hasAttribute('inert')).toBe(true);

      last('older').answer('from older');
      await flush();
      expect(cardOf(el).textContent).toContain('from older');
      expect(cardOf(el).textContent).not.toContain('from main');
      expect(cardOf(el).querySelector('.cfc-pending')).toBeNull();
      expect(cardOf(el).querySelector('.cfc-body')?.hasAttribute('inert')).toBe(false);
    });

    it('leaves the lines alone when the new base has the same ones', async () => {
      const el = await openOn('main');
      const store = changesStore();
      const linesFor = (base: string): unknown => store.diffOf(store.diffCacheKey('s1\0/repo', `branch:${base}`, 'src/gitService.ts'))!.lines;
      await compareWith('older');
      last('older').answer('from main');
      await flush();
      expect(linesFor('older')).toBe(linesFor('main'));
      expect(cardOf(el).querySelector('.cfc-pending')).toBeNull();
    });

    it('ends on the base chosen last when bases are changed quickly and answers come late', async () => {
      const el = await openOn('main');
      await compareWith('older');
      const older = last('older');
      await compareWith('oldest');
      expect(cardOf(el).querySelector('.cfc-loading')).toBeNull();
      expect(cardOf(el).textContent).toContain('from main');

      last('oldest').answer('from oldest');
      await flush();
      older.answer('from older');
      await flush();
      expect(cardOf(el).textContent).toContain('from oldest');
      expect(cardOf(el).textContent).not.toMatch(/from (main|older)/);
      expect(cardOf(el).querySelector('.cfc-pending')).toBeNull();
    });

    it('says that the new lines could not be loaded instead of leaving the old ones, also while it tries again', async () => {
      const el = await openOn('main');
      await compareWith('older');
      last('older').fail();
      await flush();
      expect(cardOf(el).textContent).toContain('Could not load diff');
      expect(cardOf(el).textContent).not.toContain('from main');

      cardOf(el).querySelector<HTMLButtonElement>('.cfc-link')!.click();
      await flush();
      expect(cardOf(el).querySelector('.cfc-loading')).not.toBeNull();
      expect(cardOf(el).textContent).not.toContain('from main');
    });

    it('keeps the hidden lines that were opened open until the new ones arrive', async () => {
      const el = await openOn('main');
      const store = changesStore();
      store.revealLines(store.diffCacheKey('s1\0/repo', 'branch:main', 'src/gitService.ts'), [1, 9]);
      await flush();
      const before = cardOf(el).querySelector('.cfc-body')!.textContent;
      await compareWith('older');
      expect(cardOf(el).querySelector('.cfc-body')!.textContent).toBe(before);
    });

    it('leaves the hidden lines that were opened as they are after going to another base and back', async () => {
      const store = changesStore();
      const linesOf = { main: [10, 'from main'], older: [7, 'from older'] } as const;
      apiMock.getFileDiff.mockImplementation(async (_sid: string, path: string, input: { base: 'main' | 'older' }) => {
        const [at, line] = linesOf[input.base];
        return { path, diff: `@@ -${at},4 +${at},4 @@\n-old line\n+${line}\n one\n two\n three\n`, truncated: false };
      });
      const keyOf = (base: string): string => store.diffCacheKey('s1\0/repo', `branch:${base}`, 'src/gitService.ts');
      mountPanel();
      await flush();
      await compareWith('older');
      store.revealLines(keyOf('older'), [4, 12]);
      await compareWith('main');
      store.revealLines(keyOf('main'), [1, 9]);
      for (const base of ['older', 'main', 'older', 'main']) await compareWith(base);
      expect(store.revealedLinesOf(keyOf('main'))).toEqual([[1, 9]]);
      expect(store.revealedLinesOf(keyOf('older'))).toEqual([[4, 12]]);
    });

    it('keeps the lines while the answer for a base chosen before comes in', async () => {
      const el = await openOn('main');
      await compareWith('older');
      const older = last('older');
      await compareWith('oldest');
      older.answer('from older');
      await flush();
      expect(cardOf(el).querySelector('.cfc-loading')).toBeNull();
      expect(cardOf(el).textContent).toContain('from main');
    });

    it('does not keep lines that could not be updated', async () => {
      const el = await openOn('main');
      const refreshed = useChanges().refreshChanges('s1', { root: '/repo' });
      await flush();
      last('main').fail();
      await refreshed;
      await flush();
      expect(cardOf(el).querySelector('.cfc-stale')).not.toBeNull();
      await compareWith('older');
      expect(cardOf(el).querySelector('.cfc-loading')).not.toBeNull();
      expect(cardOf(el).textContent).not.toContain('from main');
    });

    it('does not bring old lines back for a file that the other base only lists later', async () => {
      const el = await openOn('main');
      const listing = (files: unknown[]) => async () => ({ ...statusFixture(), revision: { files, additions: 6, deletions: 2 } });
      apiMock.getGitStatus.mockImplementation(listing(statusFixture().files!.slice(1)));
      await compareWith('older');
      expect(cardOf(el)).toBeNull();

      apiMock.getGitStatus.mockImplementation(listing(statusFixture().files!));
      await useChanges().refreshChanges('s1', { root: '/repo' });
      await flush();
      expect(cardOf(el).querySelector('.cfc-loading')).not.toBeNull();
      expect(cardOf(el).textContent).not.toContain('from main');
    });

    it('shows the placeholder for a file that was closed, and for another view', async () => {
      const el = await openOn('main');
      const store = changesStore();
      store.setFileCollapsed('s1\0/repo', 'src/gitService.ts', true);
      await compareWith('older');
      expect(cardOf(el).querySelector('.cfc-loading')).not.toBeNull();
      expect(cardOf(el).textContent).not.toContain('from main');

      await compareWith('main');
      store.setFileCollapsed('s1\0/repo', 'src/gitService.ts', false);
      await compareWith('oldest');
      store.setScope('s1\0/repo', 'staged');
      await flush();
      expect(cardOf(el).querySelector('.cfc-loading')).not.toBeNull();
      expect(cardOf(el).textContent).not.toContain('from main');
    });

    it('never shows lines of another session or folder', async () => {
      const el = await openOn('main');
      const store = changesStore();
      await compareWith('older');
      expect(cardOf(el).textContent).toContain('from main');
      app!.unmount();
      el.remove();
      for (const over of [{ sessionId: 's2' }, { root: '/other', roots: ['/other'], cwd: '/other' }]) {
        const key = `${over.sessionId ?? 's1'}\0${over.root ?? '/repo'}`;
        store.setScope(key, 'branch', { baseRef: 'older' });
        const other = mountPanel(4, over);
        await flush();
        expect(cardOf(other).querySelector('.cfc-loading')).not.toBeNull();
        expect(cardOf(other).textContent).not.toContain('from main');
        app!.unmount();
        other.remove();
      }
      app = undefined;
    });
  });

  it('names a base that disappeared and offers another one instead of old files', async () => {
    apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
      if (input?.revision) throw new DaemonApiError({ code: 40409, msg: 'unknown commit: gone', requestId: 'r' });
      return statusFixture();
    });
    changesStore().setScope('s1\u0000/repo', 'branch', { baseRef: 'gone' });
    const el = mountPanel();
    await flush();
    expect(el.querySelector('.cp-empty')!.textContent).toContain('“gone” no longer exists');
    expect(el.querySelector('.cfc')).toBeNull();
    expect(el.querySelector('.chdr-tot')).toBeNull();
    expect(el.querySelector('.cp-banner')).toBeNull();
    el.querySelector<HTMLButtonElement>('.cp-choose-base')!.click();
    await flush();
    expect(document.querySelector('.csm input')).not.toBeNull();
  });

  it('comments on a range from the keyboard, keeps it across tabs and sends all of it', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const attached = vi.fn();
    let el = mountPanel(4, { onAttachComment: attached });
    await flush();
    el.querySelector<HTMLButtonElement>('.ctb-tree')!.click();
    await flush();
    const plus = [...el.querySelector('.cfc')!.querySelectorAll<HTMLButtonElement>('.cdl-plus')];
    const press = async (key: string, shiftKey = false): Promise<void> => {
      plus[0]!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
      await flush();
    };
    await press('ArrowDown', true);
    await press('ArrowDown', true);
    expect(el.querySelectorAll('[data-marking]')).toHaveLength(3);
    await press('Escape');
    expect(el.querySelectorAll('[data-marking]')).toHaveLength(0);
    await press('ArrowDown', true);
    await press('ArrowDown', true);
    plus[0]!.click();
    await flush();
    expect(el.querySelector('.ccb-head')!.textContent).toContain('Lines −10 to +11');
    const box = el.querySelector<HTMLTextAreaElement>('.ccb textarea')!;
    box.value = 'why?';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    app!.unmount();
    host!.remove();
    el = mountPanel(4, { sessionId: 's2' });
    await flush();
    expect(el.querySelector('.ccb')).toBeNull();
    app!.unmount();
    host!.remove();

    el = mountPanel(4, { onAttachComment: attached });
    await nextTick();
    expect(el.querySelector<HTMLTextAreaElement>('.ccb textarea')!.value).toBe('why?');
    expect(el.querySelectorAll('.cdl-row.is-marked')).toHaveLength(3);
    expect(el.querySelector('.cp-tree-frame')).toBeNull();
    el.querySelector<HTMLTextAreaElement>('.ccb textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    expect(attached).toHaveBeenCalledExactlyOnceWith({
      path: 'src/gitService.ts',
      line: 11,
      side: 'new',
      code: '-old line\n+new line\n+another line',
      comment: 'why?',
      range: { side: 'both', oldLines: [10, 10], newLines: [10, 11] },
    });
  });
});
