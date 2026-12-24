// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatHeader from '../../src/renderer/components/chat/ChatHeader.vue';
import MobileAppShell from '../../src/renderer/components/mobile/MobileAppShell.vue';
import MobileChatHeader from '../../src/renderer/components/mobile/MobileChatHeader.vue';
import MobileDeviceDetail from '../../src/renderer/components/mobile/MobileDeviceDetail.vue';
import WorkspaceDirectory from '../../src/renderer/features/sidebar/WorkspaceDirectory.vue';
import { useWorkspaceRename } from '../../src/renderer/features/sidebar/useWorkspaceRename';
import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps, startKimiClient } from '../../src/renderer/client/client';
import { sessionsStore } from '../../src/renderer/client/stores';
import { appSession, appWorkspace, createFakeKimiWebApi, showOnlyWorkspace } from '../../src/renderer/client/testing';
import type { KimiWebApi } from '../../src/renderer/core/api';
import { cleanup, msg, press, render, screen, settle, typeInto } from './features/helpers/dom';

const updateSession = vi.fn<KimiWebApi['updateSession']>(async (id, patch) => ({ session: appSession({ id, workspaceId: 'ws-web', ...patch } as never) }));
const updateWorkspace = vi.fn<KimiWebApi['updateWorkspace']>(async (id, patch) => appWorkspace(id, { root: '/code/web', ...patch }));
let stopClient: () => void;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  initClientApi(createFakeKimiWebApi({ updateSession, updateWorkspace }));
  setKimiClientDeps({ t: msg as never });
  stopClient = startKimiClient();
  showOnlyWorkspace('ws-web', { name: 'web', root: '/code/web' });
  sessionsStore().sessions = [appSession({ id: 's1', title: 'Fix login', workspaceId: 'ws-web', cwd: '/code/web' })];
  sessionsStore().activeSessionId = 's1';
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  stopClient();
  sessionsStore().sessions = [];
  sessionsStore().activeSessionId = undefined;
  showOnlyWorkspace(null);
  resetKimiClientDeps();
  resetClientApi();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
});

const field = () => screen.getAllByRole('textbox').at(-1) as HTMLInputElement;

function composing(key: string): void {
  field().dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true }));
}

async function tap(name: string): Promise<void> {
  screen.getAllByRole('button', { name })[0]!.click();
  await settle();
}

async function renameInChatHeader(): Promise<void> {
  render(ChatHeader);
  await settle();
  await tap(msg('header.options'));
  screen.getByRole('menuitem', { name: msg('header.renameSession') }).click();
  await settle();
}

async function renameInProjectList(): Promise<void> {
  render(WorkspaceDirectory, { wsMenuOpenId: null });
  useWorkspaceRename().startRenameWorkspace('ws-web', 'web');
  await settle();
}

describe('renaming the open session from its header', () => {
  it('keeps the old name when Escape takes the field away', async () => {
    await renameInChatHeader();
    const input = field();
    typeInto(input, 'Half typed na');
    press(input, 'Escape');
    await settle();
    input.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(updateSession).not.toHaveBeenCalled();
  });

  it.each(['Enter', 'a click elsewhere'])('saves the new name once with %s', async (way) => {
    await renameInChatHeader();
    const input = field();
    typeInto(input, 'Sign in');
    if (way === 'Enter') press(input, 'Enter');
    await settle();
    input.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(updateSession.mock.calls).toEqual([['s1', { title: 'Sign in' }]]);
  });
});

describe('an input method that is still composing', () => {
  it.each([
    ['the header of the open session', renameInChatHeader, () => updateSession.mock.calls.map(([, patch]) => patch.title)],
    ['a project in the sidebar', renameInProjectList, () => updateWorkspace.mock.calls.map(([, patch]) => patch.name)],
  ])('uses Escape and Enter for its own choices in %s', async (_place, open, saved) => {
    await open();
    typeInto(field(), 'denglu');
    composing('Escape');
    composing('Enter');
    await settle();
    expect(field().value).toBe('denglu');
    expect(saved()).toEqual([]);
    typeInto(field(), '登录');
    press(field(), 'Enter');
    await settle();
    expect(saved()).toEqual(['登录']);
  });

  const project = {
    workspace: { id: 'ws-web', name: 'web', root: '/code/web', shortPath: '~/web', sessionCount: 1, additionalDirs: [] },
    sessions: [],
    hasMore: false,
    loadingMore: false,
    initialCount: 5,
  };
  const chat = { id: 's1', title: 'Fix login', time: '1h', busy: false, workspaceId: 'ws-web', workspaceName: 'web', updatedAt: '2026-01-02T00:00:00.000Z' };

  function openShell(event: string, sent: (name: string) => void): void {
    render(MobileAppShell, {
      groups: [project],
      flatSessions: [chat],
      pinnedSessions: [],
      activeWorkspaceId: null,
      activeId: '',
      mainView: 'chat',
      status: { model: 'kimi', modelId: 'kimi', ctxUsed: 0, ctxMax: 1000, permission: 'manual', branch: '', cwd: '/code', isGitRepo: false },
      sessionTitle: '',
      addWorkspaces: async () => true,
      browseFs: async () => ({ path: '/code', parent: null, entries: [] }),
      searchFs: async () => [],
      getFsHome: async () => ({ home: '/code', recentRoots: [] }),
      mkdirFs: async () => ({}),
      [event]: (_id: string, name: string) => { sent(name); },
    });
  }

  it.each<[string, (sent: (name: string) => void) => Promise<void>]>([
    ['a chat in the list', async (sent) => {
      openShell('onRenameSession', sent);
      await settle();
      await tap(msg('header.options'));
      await tap(msg('sidebar.rename'));
    }],
    ['a project', async (sent) => {
      openShell('onRenameWorkspace', sent);
      await settle();
      await tap('Projects');
      await tap(msg('header.options'));
      await tap(msg('sidebar.rename'));
    }],
    ['the open chat', async (sent) => {
      render(MobileChatHeader, { title: 'Fix login', canManageSession: true, onRename: sent });
      await tap(msg('header.options'));
      await tap(msg('sidebar.rename'));
    }],
    ['a device', async (sent) => {
      const device = { device_id: 'dev-pc', alias: 'Home PC', status: 'online', platform: 'win32', client_version: '1.2.3', local_base_url: '', created_at: '', updated_at: '', last_remote_access_at: '' };
      const controller = { devices: { value: [device] }, status: { value: null }, relayOrigin: { value: 'https://code-rc.kimi.com' }, loadRelayOrigin: async () => 'https://code-rc.kimi.com', renameDevice: async (_id: string, name: string) => { sent(name); } };
      render(MobileDeviceDetail, { controller, deviceId: 'dev-pc' });
      await settle();
      await tap('Rename device');
    }],
  ])('does not submit half a name when Enter picks a word on a phone: %s', async (_place, open) => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148', maxTouchPoints: 5 });
    const sent = vi.fn<(name: string) => void>();
    await open(sent);
    typeInto(field(), 'denglu');
    composing('Enter');
    await settle();
    expect(field().value).toBe('denglu');
    expect(sent).not.toHaveBeenCalled();
    typeInto(field(), '登录');
    press(field(), 'Enter');
    await settle();
    expect(sent.mock.calls).toEqual([['登录']]);
  });
});
