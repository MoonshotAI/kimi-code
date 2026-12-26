// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const terminalToggle = vi.hoisted(() => ({ calls: [] as (string | undefined)[] }));

vi.mock('../../src/renderer/markdown', () => import('./features/helpers/plainMarkdown'));
vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({ available: true, open: ref(false), toggle: (cwd?: string) => { terminalToggle.calls.push(cwd); } }),
}));

import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import type { KimiWebApi } from '../../src/renderer/core/api';
import { useActiveSession, useConversationStatus, useSessionNavigation, useSessionSelection, type PanelTab } from '../../src/renderer/client/composables';
import { OpenInServiceKey } from '../../src/renderer/client/contracts';
import { panelTabProps, type PanelAdapterCtx } from '../../src/renderer/components/panel/panelAdapters';
import { addSession, eventually, exchange, openConversation, restoreLayout, stubBrowser } from './features/helpers/conversationRig';
import { cleanup, msg, screen, settle } from './features/helpers/dom';

const openedIn: string[] = [];

const project: Partial<KimiWebApi> = {
  getMeta: async () => ({ ...(await createFakeKimiWebApi().getMeta()), experimentalFlags: { sidebar_multi_tab: true } }),
  listWorkspaces: async () => [
    { id: 'workspace-1', root: '/repo', name: 'repo', kind: 'managed', additionalDirs: ['/shared'], sessionCount: 2 },
  ],
};

const openIn = {
  catalog: async () => [{ id: 'finder', label: 'Finder' }],
  open: async (_app: string, target: { path: string }) => {
    openedIn.push(target.path);
    return true;
  },
  icon: () => '',
};

interface RootsSeen {
  fileTree: { root: string; cwd: string; roots: readonly string[] };
  diffPicker: { cwd: string; roots: readonly string[] };
  terminal: string | undefined;
  openIn: string | undefined;
}

function panelCtx(): PanelAdapterCtx {
  const { activeSessionId } = useActiveSession();
  const { status, changes, gitInfo } = useConversationStatus();
  return {
    panel: { panelTabs: ref([]), detailDiffMode: ref('list'), detailDiffPath: ref(null) },
    client: { activeSessionId, status, changes, gitInfo },
    filePreview: {
      previewFile: ref(null),
      previewLoading: ref(false),
      previewError: ref(null),
      previewDownloadUrl: ref(null),
      previewMediaUrl: ref(null),
      previewAbsolutePath: ref(null),
      previewTarget: ref(null),
      previewExternalActions: ref(false),
      previewNormalizedPath: ref(null),
      previewRefreshing: ref(false),
    },
    previewStale: ref(false),
    diffStale: ref(false),
    onOpenMedia: () => {},
    openFile: () => {},
  } as unknown as PanelAdapterCtx;
}

function startTerminal(expectedButtons = 1): string | undefined {
  const asked = terminalToggle.calls.length;
  const buttons = screen.getAllByRole('button', { name: msg('terminal.open') });
  expect(buttons).toHaveLength(expectedButtons);
  for (const button of buttons) button.click();
  const started = terminalToggle.calls.slice(asked);
  expect(started).toHaveLength(expectedButtons);
  expect(new Set(started).size, `every terminal button starts in the same folder: ${started.join(', ')}`).toBe(1);
  return started[0];
}

async function openInFinder(): Promise<string | undefined> {
  const opened = openedIn.length;
  const buttons = await eventually(() => {
    const found = screen.getAllByRole('button', { name: msg('header.openInApp', { app: 'Finder' }) });
    expect(found.length).toBeGreaterThan(0);
    return found;
  });
  buttons[0]!.click();
  await eventually(() => { expect(openedIn.length).toBe(opened + 1); });
  return openedIn.at(-1);
}

async function rootsSeen(terminalButtons = 1): Promise<RootsSeen> {
  const ctx = panelCtx();
  const fileTab = { id: 'file-1', type: 'file', payload: { path: 'README.md' } } as PanelTab;
  const diffTab = { id: 'diff-1', type: 'diff', payload: {} } as PanelTab;
  const { tree } = panelTabProps(fileTab, ctx) as { tree: RootsSeen['fileTree'] };
  const diff = panelTabProps(diffTab, ctx) as RootsSeen['diffPicker'];
  return {
    fileTree: { root: tree.root, cwd: tree.cwd, roots: tree.roots },
    diffPicker: { cwd: diff.cwd, roots: diff.roots },
    terminal: startTerminal(terminalButtons),
    openIn: await openInFinder(),
  };
}

function sameRootEverywhere(root: string, roots: readonly string[]): RootsSeen {
  return {
    fileTree: { root, cwd: root, roots },
    diffPicker: { cwd: root, roots },
    terminal: root,
    openIn: root,
  };
}

function shownDirs(): string[] {
  return ['/repo-wt', '/repo', '/shared'].filter((dir) => screen.queryByText(dir) !== null);
}

beforeEach(() => {
  stubBrowser();
  terminalToggle.calls.length = 0;
  openedIn.length = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  restoreLayout();
});

describe('session panel roots', () => {
  it('gives the file tree, diff picker, terminal and Open In the same root for each session', async () => {
    const talk = [exchange(0, 'Where am I?', 'In the project.')];
    const main = addSession(talk, { cwd: '/repo' });
    await openConversation({ turns: talk, session: { cwd: '/repo-wt' }, api: project, provide: [[OpenInServiceKey as never, openIn]] });
    expect(await rootsSeen()).toEqual(sameRootEverywhere('/repo-wt', ['/repo-wt', '/shared']));

    await useSessionSelection().selectSession(main);
    await settle();
    expect(await rootsSeen()).toEqual(sameRootEverywhere('/repo', ['/repo', '/shared']));
  });

  it('shows the same root on the project page of a session without turns', async () => {
    const main = addSession([], { cwd: '/repo' });
    const { sessionId } = await openConversation({ turns: [], session: { cwd: '/repo-wt' }, api: project, provide: [[OpenInServiceKey as never, openIn]] });
    useSessionNavigation().openDraft('workspace');
    await useSessionSelection().selectSession(sessionId);
    await settle();
    expect(shownDirs()).toEqual(['/repo-wt', '/shared']);
    expect({ terminal: startTerminal(2), openIn: await openInFinder() }).toEqual({ terminal: '/repo-wt', openIn: '/repo-wt' });

    await useSessionSelection().selectSession(main);
    await settle();
    expect(shownDirs()).toEqual(['/repo', '/shared']);
    expect({ terminal: startTerminal(2), openIn: await openInFinder() }).toEqual({ terminal: '/repo', openIn: '/repo' });

    useSessionNavigation().openDraft('workspace');
    await settle();
    expect(shownDirs()).toEqual(['/repo', '/shared']);
    expect({ terminal: startTerminal(2), openIn: await openInFinder() }).toEqual({ terminal: '/repo', openIn: '/repo' });
  });

  it('gives every panel the project primary directory on the project page before a session exists', async () => {
    await openConversation({ turns: [], session: { cwd: '/repo-wt' }, api: project, provide: [[OpenInServiceKey as never, openIn]] });
    useSessionNavigation().openDraft('workspace');
    await settle();
    expect(await rootsSeen(2)).toEqual(sameRootEverywhere('/repo', ['/repo', '/shared']));
  });
});
