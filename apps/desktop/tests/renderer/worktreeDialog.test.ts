// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';

import WorktreeDialog from '../../src/renderer/components/dialogs/WorktreeDialog.vue';

vi.mock('@moonshot-ai/app-client/composables', () => ({
  useWorktrees: () =>
    (globalThis as { __worktreeFake?: unknown }).__worktreeFake,
}));

interface FakeWorktrees {
  listing: ReturnType<typeof ref<unknown>>;
  loading: ReturnType<typeof ref<boolean>>;
  creating: ReturnType<typeof ref<boolean>>;
  error: ReturnType<typeof ref<string | null>>;
  refresh: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  inspectRemoval: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  openSessionAt: ReturnType<typeof vi.fn>;
  moveCurrentSession: ReturnType<typeof vi.fn>;
}

let fake: FakeWorktrees;
let app: App | undefined;
let host: HTMLDivElement | undefined;

function listingWithTwo() {
  return {
    repoRoot: '/repo',
    currentCheckoutRoot: '/repo',
    bare: false,
    repoBranch: 'main',
    worktrees: [
      { path: '/repo/wt-a', name: 'wt-a', branch: 'a', missing: false, managed: true },
      { path: '/repo/wt-b', name: 'wt-b', branch: 'b', missing: false, managed: true },
    ],
  };
}

function makeFake(): FakeWorktrees {
  return {
    listing: ref(listingWithTwo()),
    loading: ref(false),
    creating: ref(false),
    error: ref<string | null>(null),
    refresh: vi.fn<(workspaceId: string) => Promise<void>>(async () => {}),
    create: vi.fn<(...args: unknown[]) => unknown>(),
    inspectRemoval: vi.fn<(...args: unknown[]) => unknown>(),
    remove: vi.fn<(...args: unknown[]) => unknown>(),
    openSessionAt: vi.fn<(...args: unknown[]) => unknown>(),
    moveCurrentSession: vi.fn<(...args: unknown[]) => unknown>(),
  };
}

function mount(props: Record<string, unknown>) {
  host = document.createElement('div');
  document.body.append(host);
  const onClose = vi.fn<() => void>();
  const onOpened = vi.fn<(sessionId: string) => void>();
  const onMoved = vi.fn<(sessionId: string) => void>();
  app = createApp({
    render: () =>
      h(WorktreeDialog, {
        open: true,
        workspace: { id: 'ws_1', name: 'repo', root: '/repo', shortPath: '/repo', additionalDirs: [], sessionCount: 1 },
        activeSessionId: 's1',
        sessionBusy: false,
        ...props,
        onClose,
        onSessionOpened: onOpened,
        onSessionMoved: onMoved,
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return { onClose, onOpened, onMoved };
}

function button(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((el) =>
    el.textContent?.trim().includes(text),
  );
  if (found === undefined) throw new Error(`button ${text} not found`);
  return found;
}

function checkboxAt(index: number): HTMLInputElement {
  const box = document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[index];
  if (box === undefined) throw new Error(`checkbox ${String(index)} not found`);
  return box;
}

async function click(text: string): Promise<void> {
  button(text).click();
  await nextTick();
  await nextTick();
}

describe('WorktreeDialog', () => {
  beforeEach(() => {
    fake = makeFake();
    (globalThis as { __worktreeFake?: FakeWorktrees }).__worktreeFake = fake;
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    app = undefined;
    host = undefined;
    document.body.innerHTML = '';
    delete (globalThis as { __worktreeFake?: FakeWorktrees }).__worktreeFake;
  });

  it('renders the worktree list and refreshes on open', () => {
    mount({});
    expect(document.body.textContent).toContain('wt-a');
    expect(document.body.textContent).toContain('wt-b');
    expect(fake.refresh).toHaveBeenCalledWith('ws_1');
  });

  it('creates a worktree from the form and renders the third row', async () => {
    fake.create.mockImplementation(() => {
      const listing = listingWithTwo();
      fake.listing.value = {
        ...listing,
        worktrees: [
          ...listing.worktrees,
          { path: '/repo/wt-c', name: 'wt-c', branch: 'c', missing: false, managed: true },
        ],
      };
      return { cwd: '/repo/wt-c' };
    });
    mount({});
    const input = document.querySelector<HTMLInputElement>('input')!;
    input.value = 'wt-c';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    await click('Create');
    expect(fake.create).toHaveBeenCalledWith('ws_1', {
      name: 'wt-c',
      base: undefined,
      branch: undefined,
    });
    expect(document.body.textContent).toContain('wt-c');
    expect(document.body.textContent).toContain('managed');
  });

  it('marks the current checkout and shows the repository checkout root', () => {
    fake.listing.value = {
      repoRoot: '/repo',
      currentCheckoutRoot: '/repo',
      bare: false,
      repoBranch: 'main',
      worktrees: [{ path: '/repo', name: 'repo', branch: 'main', missing: false, managed: false }],
    };
    mount({});
    expect(document.body.textContent).toContain('Current checkout: /repo');
    expect(document.body.textContent).toContain('current');
  });

  it('opens and moves a session', async () => {
    fake.openSessionAt.mockResolvedValue({ id: 'new-session' });
    fake.moveCurrentSession.mockResolvedValue({ id: 's1' });
    const { onOpened, onMoved } = mount({});
    await click('Open session');
    expect(fake.openSessionAt).toHaveBeenCalledWith('ws_1', '/repo/wt-a');
    expect(onOpened).toHaveBeenCalledWith('new-session');
    await click('Move current session');
    expect(fake.moveCurrentSession).toHaveBeenCalledWith('s1', '/repo/wt-a');
    expect(onMoved).toHaveBeenCalledWith('s1');
  });

  it('disables the move action while the session is busy', () => {
    mount({ sessionBusy: true });
    expect(button('Move current session').disabled).toBe(true);
  });

  it('inspects and removes a worktree with discard and force', async () => {
    fake.inspectRemoval.mockResolvedValue({
      path: '/repo/wt-a',
      missing: false,
      uncommittedFiles: 2,
      uniqueCommits: 1,
      openSessionIds: [],
      closedSessionCount: 0,
      hasSubmodules: false,
      locked: false,
    });
    fake.remove.mockResolvedValue(true);
    mount({});
    await click('Delete');
    expect(fake.inspectRemoval).toHaveBeenCalledWith('ws_1', { path: '/repo/wt-a' });
    expect(document.body.textContent).toContain('2');
    await click('Remove worktree');
    expect(fake.remove).toHaveBeenCalledWith('ws_1', {
      path: '/repo/wt-a',
      discard: { uncommittedFiles: 2, uniqueCommits: 1 },
      force: false,
    });
  });

  it('sends discard all and force when both checkboxes are chosen', async () => {
    fake.inspectRemoval.mockResolvedValue({
      path: '/repo/wt-a',
      missing: false,
      uncommittedFiles: 2,
      uniqueCommits: 1,
      openSessionIds: ['s1'],
      closedSessionCount: 0,
      hasSubmodules: true,
      locked: true,
    });
    fake.remove.mockResolvedValue(true);
    mount({});
    await click('Delete');
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(boxes).toHaveLength(2);
    checkboxAt(0).checked = true;
    checkboxAt(0).dispatchEvent(new Event('change', { bubbles: true }));
    checkboxAt(1).checked = true;
    checkboxAt(1).dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(document.body.textContent).toContain('has submodules');
    expect(document.body.textContent).toContain('locked');
    await click('Remove worktree');
    expect(fake.remove).toHaveBeenCalledWith('ws_1', {
      path: '/repo/wt-a',
      discard: 'all',
      force: true,
    });
  });

  it('disables the dialog for a remote workspace', () => {
    mount({ workspace: { id: 'ws_r', name: 'remote', root: '/remote', hostId: 'host-1' } });
    expect(document.body.textContent).toContain('only available for local workspaces');
    expect(document.body.textContent).not.toContain('wt-a');
    expect(document.body.textContent).not.toContain('Create');
    expect(document.body.textContent).not.toContain('Refresh');
    expect(button('Close').disabled).toBe(false);
  });

  it('shows an empty state without a workspace', () => {
    mount({ workspace: null });
    expect(document.body.textContent).toContain('Select a workspace');
  });
});
