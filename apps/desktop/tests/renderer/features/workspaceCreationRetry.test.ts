// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps, startKimiClient, useKimiWebClient } from '../../../src/renderer/client/client';
import { sessionViewsStore } from '../../../src/renderer/client/stores';
import { useWorkspaceActions, useWorkspaceViews } from '../../../src/renderer/client/composables';
import { appWorkspace, createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { AppWorkspace, KimiWebApi } from '../../../src/renderer/core/api';
import { createKimiI18n } from '../../../src/renderer/i18n';
import AddWorkspaceDialog from '../../../src/renderer/features/dialogs/AddWorkspaceDialog.vue';
import WorkspaceEditDialog from '../../../src/renderer/features/dialogs/WorkspaceEditDialog.vue';

type Entry = 'folder picker' | 'project dialog';

type CreationResult = AppWorkspace | boolean | undefined;

async function clickButton(label: string) {
  const button = await vi.waitFor(() => {
    const enabled = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === label && !item.disabled);
    expect(enabled, label).toBeDefined();
    return enabled!;
  });
  button.click();
}

async function withDirectoryDialog(entry: Entry, root: string, run: (confirm: () => Promise<CreationResult>) => Promise<void>) {
  const { addWorkspaceByPath, createWorkspace } = useWorkspaceActions();
  let submitted: Promise<CreationResult> | undefined;
  let dialog: App;
  if (entry === 'folder picker') {
    dialog = createApp(() => h(AddWorkspaceDialog, {
      defaultPath: root,
      getFsHome: async () => ({ home: root, recentRoots: [] }),
      browseFs: async () => ({ path: root, parent: '/', entries: [] }),
      searchFs: async () => [],
      onAdd: (path) => { submitted = addWorkspaceByPath(path); },
    }));
  } else {
    dialog = createApp(() => h(WorkspaceEditDialog, {
      mode: 'create',
      initialName: 'Team',
      pick: async () => [root],
      onSubmit: ({ name, dirs }) => { submitted = createWorkspace({ name, paths: dirs }); },
    }));
  }
  const host = document.createElement('div');
  document.body.append(host);
  dialog.use(createKimiI18n({ locale: 'en' }));
  dialog.mount(host);
  try {
    if (entry === 'project dialog') await clickButton('Click to add folders you can read and write');
    const label = entry === 'folder picker' ? 'Open this folder' : 'Create';
    await run(async () => {
      submitted = undefined;
      await clickButton(label);
      await vi.waitFor(() => expect(submitted).toBeDefined());
      return submitted;
    });
  } finally {
    dialog.unmount();
    host.remove();
  }
}

let stopClient: () => void;

beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  stopClient = startKimiClient();
});
afterEach(() => {
  stopClient();
  sessionViewsStore().stopSessionTimeClock();
  resetClientApi();
  resetKimiClientDeps();
});

it.each<Entry>(['folder picker', 'project dialog'])('retries the same unfinished workspace creation from the %s', async (entry) => {
  const prefix = entry === 'folder picker' ? 'picked' : 'named';
  const first = appWorkspace(`${prefix}-first`, { root: '/first' });
  const second = appWorkspace(`${prefix}-second`, { root: '/second' });
  const addWorkspace = vi.fn<KimiWebApi['addWorkspace']>()
    .mockRejectedValueOnce(new Error('response lost'))
    .mockImplementation(async ({ root }) => root === first.root ? first : second);
  initClientApi(createFakeKimiWebApi({ addWorkspace, lookupWorktree: async () => null }));
  const client = useKimiWebClient();
  const { activeWorkspaceId } = useWorkspaceViews();

  async function expectCreated(confirm: () => Promise<CreationResult>, workspace: AppWorkspace) {
    const previousDraft = client.draftEntryNonce.value;
    expect(await confirm()).toEqual(entry === 'folder picker' ? true : workspace);
    expect(activeWorkspaceId.value).toBe(workspace.id);
    expect(client.draftEntry.value).toBe('workspace');
    expect(client.draftEntryNonce.value).toBeGreaterThan(previousDraft);
    expect(client.activeSessionId.value).toBe('');
  }

  async function expectLostResponse(confirm: () => Promise<CreationResult>) {
    const initialWorkspace = activeWorkspaceId.value;
    const initialDraft = client.draftEntryNonce.value;
    expect(await confirm()).toEqual(entry === 'folder picker' ? false : undefined);
    expect(activeWorkspaceId.value).toBe(initialWorkspace);
    expect(client.draftEntryNonce.value).toBe(initialDraft);
  }

  await withDirectoryDialog(entry, first.root, async (confirm) => {
    await expectLostResponse(confirm);
    await expectCreated(confirm, first);
  });
  for (const workspace of [second, first, first]) {
    await withDirectoryDialog(entry, workspace.root, (confirm) => expectCreated(confirm, workspace));
  }

  addWorkspace.mockRejectedValueOnce(new Error('response lost'));
  await withDirectoryDialog(entry, second.root, expectLostResponse);
  await withDirectoryDialog(entry, first.root, (confirm) => expectCreated(confirm, first));

  const requests = addWorkspace.mock.calls.map(([input]) => input);
  expect(requests).toEqual([first, first, second, first, first, second, first].map(({ root }) => ({
    root,
    ...(entry === 'project dialog' ? { name: 'Team' } : {}),
    idempotencyKey: expect.any(String),
  })));
  const keys = requests.map((request) => request.idempotencyKey);
  expect(keys[1]).toBe(keys[0]);
  expect(new Set(keys.slice(1)).size).toBe(keys.length - 1);
});
