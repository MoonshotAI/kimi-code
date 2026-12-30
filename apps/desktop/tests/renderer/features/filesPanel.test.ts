// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps, startKimiClient } from '../../../src/renderer/client/client';
import * as composables from '../../../src/renderer/client/composables';
import { filesStore, hostsStore, sessionsStore, workspacesStore } from '../../../src/renderer/client/stores';
import { appSession, appWorkspace, createFakeKimiWebApi, sessionWorktree } from '../../../src/renderer/client/testing';
import type { FsEntry } from '../../../src/renderer/core/api';
import FilesPanel from '../../../src/renderer/features/FilesPanel.vue';
import { cleanup, msg, render, screen, settle, within } from './helpers/dom';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

const entry = (name: string): FsEntry => ({ name, path: name, kind: 'file', modifiedAt: '2026-11-01T00:00:00Z' });
const file = (path: string, content: string) => ({
  path, content, encoding: 'utf-8' as const, mime: 'text/csv', isBinary: false, size: content.length, truncated: false, etag: '1',
});
const contents = new Map([
  ['local:/repo/alpha.csv', 'April budget'],
  ['local:/repo/beta.csv', 'May budget'],
  ['local:/extra-a/alpha.csv', 'Extra totals'],
  ['local:/extra-a/beta.csv', 'Extra invoices'],
  ['local:/repo/legacy.csv', 'Saved draft'],
  ['devbox:/home/devbox/notes.csv', 'Server notes'],
]);
const reads: string[] = [];
const listings: [string, string][] = [];
let stop: () => void;

function device(label: string) {
  return createFakeKimiWebApi({
    getFsHome: async () => ({ home: '/home/' + label, recentRoots: [] }),
    readHostFileContent: async (path) => {
      const key = label + ':' + path;
      reads.push(key);
      return file(path, contents.get(key) ?? 'Unexpected file');
    },
  });
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

  reads.length = 0;
  listings.length = 0;
  const local = device('local');
  const remote = device('devbox');
  initClientApi(createFakeKimiWebApi({
    deviceApi: id => id === 'devbox' ? remote : local,
    listWorkspaceDirectory: async (id, input) => {
      listings.push([id, input.path ?? '.']);
      return { items: [entry('alpha.csv'), entry('beta.csv')], truncated: false };
    },
    listDirectory: async (id, input) => {
      listings.push([id, input.path ?? '.']);
      return { items: [entry('work.csv')], truncated: false };
    },
    getFileDownloadUrl: (id, path) => 'https://example.test/' + id + '/' + path,
    readFile: async (id, input) => {
      reads.push(id + ':' + input.path);
      return file(input.path, 'worktree body');
    },
  }));
  setKimiClientDeps({ t: msg, locale: () => 'en' });
  stop = startKimiClient();
  workspacesStore().workspaces = [
    appWorkspace('w1', { root: '/repo', name: 'A', additionalDirs: ['/extra-a'] }),
    appWorkspace('w2', { root: '/repo', name: 'B', additionalDirs: ['/extra-b'] }),
  ];
  workspacesStore().selectWorkspace('w1');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  stop();
  hostsStore().applySnapshot([]);
  sessionsStore().activeSessionId = undefined;
  sessionsStore().sessions = [];
  workspacesStore().workspaces = [];
  for (const key of Object.keys(filesStore().fileTreeBySession)) filesStore().clearSessionFileTree(key);
  filesStore().fileTreeRootByWorkspace = {};
  for (const id of ['w1', 'w2', 'remote', '/repo']) filesStore().setFilePreviewTarget('workspace:' + id, null);
  resetClientApi();
  resetKimiClientDeps();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function click(name: string) {
  screen.getByRole('button', { name: text => text === name || text.startsWith(name + ' ') }).click();
  await settle();
}

async function selectRoot(name: string) {
  await click('Switch file tree root');
  screen.getByRole('menuitemradio', { name }).click();
  await settle();
}

function observeClose() {
  const createPreview = composables.useFilePreview;
  const closed = vi.fn();
  vi.spyOn(composables, 'useFilePreview').mockImplementation(options => {
    const preview = createPreview(options);
    return {
      ...preview,
      closeFilePreview() {
        closed();
        preview.closeFilePreview();
      },
    };
  });
  return closed;
}

it('restores the right preview after switching between projects sharing a root', async () => {
  const closed = observeClose();
  render(FilesPanel);
  await settle();
  await click('alpha.csv');
  screen.getByText('April budget');
  workspacesStore().selectWorkspace('w2');
  await settle();
  expect(screen.queryByText('April budget')).toBeNull();
  expect(closed).toHaveBeenCalledOnce();
  await click('beta.csv');
  screen.getByText('May budget');
  expect(reads).toEqual(['local:/repo/alpha.csv', 'local:/repo/beta.csv']);

  closed.mockClear();
  workspacesStore().selectWorkspace('w1');
  await settle();
  expect(closed).toHaveBeenCalledOnce();
  screen.getByText('April budget');
  expect(screen.queryByText('May budget')).toBeNull();
  const beforeReturn = reads.length;
  workspacesStore().selectWorkspace('w2');
  await settle();
  screen.getByText('May budget');
  expect(screen.queryByText('April budget')).toBeNull();
  expect(reads.slice(beforeReturn)).not.toContain('local:/repo/alpha.csv');
  expect(filesStore().filePreviewTargetOf('workspace:w2')).toMatchObject({ path: 'beta.csv' });

  cleanup();
  render(FilesPanel);
  await settle();
  screen.getByText('May budget');
});

it('retains the cwd preview key when no workspace ID is available', async () => {
  const views = composables.useWorkspaceViews();
  vi.spyOn(views.activeWorkspaceId, 'value', 'get').mockReturnValue(null);
  vi.spyOn(views.activePanelRoots, 'value', 'get').mockReturnValue({ root: '/repo', roots: ['/repo'] });
  filesStore().setFilePreviewTarget('workspace:/repo', { path: 'legacy.csv' });
  render(FilesPanel);
  await settle();
  expect(reads).toEqual(['local:/repo/legacy.csv']);
  screen.getByText('Saved draft');
});

it('closes the current preview when switching the file tree root', async () => {
  const closed = observeClose();
  render(FilesPanel);
  await settle();
  await click('alpha.csv');
  screen.getByText('April budget');
  await selectRoot('extra-a');
  expect(screen.queryByText('April budget')).toBeNull();
  expect(closed).toHaveBeenCalledOnce();
  expect(filesStore().filePreviewTargetOf('workspace:w1')).toBeNull();
});

it('closes the current preview when its root is removed from the project', async () => {
  const closed = observeClose();
  render(FilesPanel);
  await settle();
  await selectRoot('extra-a');
  await click('beta.csv');
  screen.getByText('Extra invoices');
  closed.mockClear();
  workspacesStore().workspaces = [appWorkspace('w1', { root: '/repo' })];
  await settle();
  expect(screen.queryByText('Extra invoices')).toBeNull();
  expect(closed).toHaveBeenCalledOnce();
  expect(filesStore().filePreviewTargetOf('workspace:w1')).toBeNull();
});

it('passes the registered workspace ID and selected root to the sidebar', async () => {
  render(FilesPanel);
  await settle();
  expect(listings).toEqual([['w1', '.']]);
  await selectRoot('extra-a');
  expect(listings.at(-1)).toEqual(['w1', '/extra-a']);
  await click('alpha.csv');
  expect(reads).toEqual(['local:/extra-a/alpha.csv']);
  screen.getByText('Extra totals');
});

it('resolves the home directory and reads the saved file on the active project host', async () => {
  hostsStore().applySnapshot([{ id: 'devbox', host: 'dev.example.test', status: 'ready' }]);
  workspacesStore().workspaces.push(appWorkspace('remote', { root: '/srv/app', hostId: 'devbox' }));
  workspacesStore().selectWorkspace('remote');
  filesStore().setFilePreviewTarget('workspace:remote', { path: '~/notes.csv' });
  render(FilesPanel);
  await settle();
  screen.getByText('Server notes');
  expect(reads).toEqual(['devbox:/home/devbox/notes.csv']);
});

it('does not treat a derived workspace ID as registered', async () => {
  sessionsStore().sessions = [appSession({ workspaceId: 'derived', cwd: '/other' })];
  workspacesStore().selectWorkspace('derived');
  render(FilesPanel);
  await settle();
  expect(listings).toEqual([['/other', '.']]);
});

it('browses the session worktree and lists only its additional root alongside it', async () => {
  const resolveRoot = vi.spyOn(filesStore(), 'resolveFileTreeRoot');
  sessionsStore().sessions = [appSession({ id: 's1', workspaceId: 'w1', cwd: '/repo', worktree: sessionWorktree('ready', { path: '/repo-wt' }) })];
  sessionsStore().activeSessionId = 's1';
  render(FilesPanel);
  await settle();
  const root = screen.getByRole('button', { name: 'Switch file tree root' });
  expect(root.textContent?.trim()).toBe('repo-wt');
  expect(listings).toEqual([['s1', '.']]);
  expect(resolveRoot).toHaveBeenLastCalledWith('w1', ['/repo-wt', '/extra-a'], '/repo-wt');
  await click('work.csv');
  screen.getByText('worktree body');
  expect(reads).toEqual(['s1:work.csv']);
  await click('Switch file tree root');
  const roots = within(screen.getByRole('menu')).getAllByRole('menuitemradio');
  expect(roots.map(item => item.textContent?.trim())).toEqual(['repo-wt', 'extra-a']);
  screen.getByRole('menuitemradio', { name: 'extra-a' }).click();
  await settle();
  expect(listings.at(-1)).toEqual(['s1', '/extra-a']);
});
