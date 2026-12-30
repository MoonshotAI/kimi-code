import { beforeEach, expect, it, vi } from 'vitest';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { nextTick, ref } from 'vue';
import {
  openAgentSettings,
  openAllPluginsManager,
  openHostSettings,
  openLoginDialog,
  openPluginSettings,
  useAppDialogs,
} from '../../../src/renderer/client/composables/useAppDialogs';
import {
  getRequestedPluginDetailsFocus,
  getRequestedPluginsInstalledListFocus,
} from '../../../src/renderer/client/composables/plugins/pluginDetailsFocus';
import { openWorktreeSettings } from '../../../src/renderer/client/composables/useWorktreeManageDialogs';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import { useWorkspaceFolderPicker } from '../../../src/renderer/client/composables/useWorkspaceFolderPicker';
import { useComposerDraft } from '../../../src/renderer/client/composables/useComposerDraft';
import { restoreSendDraftAtOrigin } from '../../../src/renderer/client/lib/draftRestore';
import type { PromptEnvelope } from '../../../src/renderer/client/client';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';

const onboardedSource = vi.hoisted(() => ({ read: (): boolean => true }));

const onboarding = vi.hoisted(() => ({
  onboarded: {
    get value(): boolean {
      return onboardedSource.read();
    },
  },
  setOnboarded: vi.fn(),
}));

const client = vi.hoisted(() => ({
  activeSessionId: { value: '' as string },
  startSessionAndSendPrompt: vi.fn(),
  refreshAllProviders: vi.fn(),
  selectSession: vi.fn(),
  load: vi.fn(async () => undefined),
  getOAuthRegion: vi.fn(async () => 'mainland-cn' as const),
}));

const trustState = vi.hoisted(() => ({
  activeWorkspaceTrust: { value: undefined as boolean | undefined },
  ensureWorkspaceTrust: vi.fn(),
}));
const workspaceActions = vi.hoisted(() => ({ addWorkspaceByPath: vi.fn() }));

vi.mock('../../../src/renderer/client/composables/useWorkspaceTrustState', () => ({ useWorkspaceTrustState: () => trustState }));
vi.mock('../../../src/renderer/client/composables/useWorkspaceActions', () => ({ useWorkspaceActions: () => workspaceActions }));
vi.mock('../../../src/renderer/client/composables/useOnboarding', () => ({ useOnboarding: () => onboarding }));
vi.mock('../../../src/renderer/client/composables/useModelProvider', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useModelProvider')>()),
    useModelProvider: () => ({ refreshAllProviders: client.refreshAllProviders, getOAuthRegion: client.getOAuthRegion }),
  };
});
vi.mock('../../../src/renderer/client/composables/usePromptPipeline', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/usePromptPipeline')>()),
    usePromptPipeline: () => ({ startSessionAndSendPrompt: client.startSessionAndSendPrompt }),
  };
});
vi.mock('../../../src/renderer/client/composables/useWorkspaceBoot', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useWorkspaceBoot')>()),
    useWorkspaceBoot: () => ({ load: client.load }),
  };
});
vi.mock('../../../src/renderer/client/composables/useSessionSelection', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useSessionSelection')>()),
    useSessionSelection: () => ({ selectSession: client.selectSession }),
  };
});
vi.mock('../../../src/renderer/client/composables/useActiveSession', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useActiveSession')>()),
    useActiveSession: () => ({ activeSessionId: client.activeSessionId }),
  };
});
vi.mock('../../../src/renderer/client/composables/useIsMobile', () => ({ useIsMobile: () => ref(false) }));

beforeEach(() => {
  vi.resetAllMocks();
  client.load.mockResolvedValue(undefined);
  client.getOAuthRegion.mockResolvedValue('mainland-cn');
  client.activeSessionId.value = '';
  showOnlyWorkspace('workspace:new');
  trustState.activeWorkspaceTrust.value = undefined;
});

it('runs a login continuation only when the login dialog succeeds, not when it is dismissed', async () => {
  const dialogs = useAppDialogs({ restorePendingComposer: () => {} });
  const cancelled = vi.fn();
  openLoginDialog({ onSuccess: cancelled });
  expect(dialogs.showLogin.value).toBe(true);
  dialogs.showLogin.value = false;
  await nextTick();

  const completed = vi.fn();
  openLoginDialog({ onSuccess: completed });
  await dialogs.handleLoginSuccess();
  expect(cancelled).not.toHaveBeenCalled();
  expect(completed).toHaveBeenCalledOnce();
});

it('cancels a pending workspace submission and preserves its text in the original draft', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  const scope = ref<string | undefined>(undefined);
  const composer = useComposerDraft({ sessionId: () => scope.value });
  const restore = vi.fn((pending) => composer.loadForEdit(pending.restoreText));
  const dialogs = useAppDialogs({ restorePendingComposer: restore });
  dialogs.pendingWorkspaceSubmit.value = {
    prompt: { text: 'old prompt', attachments: [] } as unknown as PromptEnvelope,
    restoreText: 'old prompt',
  };
  dialogs.openAddWorkspace();
  dialogs.handleCloseAddWorkspace();
  await nextTick();
  expect(dialogs.showAddWorkspace.value).toBe(false);
  expect(dialogs.pendingWorkspaceSubmit.value).toBeNull();
  expect(restore).toHaveBeenCalledOnce();

  scope.value = 'workspace:new';
  await nextTick();
  expect(composer.text.value).toBe('');
  dialogs.handleCloseAddWorkspace();
  expect(restore).toHaveBeenCalledOnce();

  scope.value = undefined;
  await nextTick();
  expect(composer.text.value).toBe('old prompt');
});

it.each([false, undefined])('preserves the pending prompt when the selected folder trust is %s', async (trusted) => {
  workspaceActions.addWorkspaceByPath.mockResolvedValue(true);
  trustState.ensureWorkspaceTrust.mockResolvedValue(undefined);
  trustState.activeWorkspaceTrust.value = trusted;
  client.startSessionAndSendPrompt.mockClear();
  const restore = vi.fn();
  const dialogs = useAppDialogs({ restorePendingComposer: restore });
  const pending = { prompt: { text: 'hello', attachments: [] } as unknown as PromptEnvelope };
  dialogs.pendingWorkspaceSubmit.value = pending;

  expect(await dialogs.addWorkspace('/project')).toBe(true);

  expect(trustState.ensureWorkspaceTrust).toHaveBeenCalledWith('workspace:new', { background: false });
  expect(client.startSessionAndSendPrompt).not.toHaveBeenCalled();
  expect(restore).toHaveBeenCalledWith(pending);
  expect(dialogs.pendingWorkspaceSubmit.value).toBeNull();
});

it('sends the pending prompt after a project is created and confirmed trusted', async () => {
  trustState.ensureWorkspaceTrust.mockResolvedValue(undefined);
  trustState.activeWorkspaceTrust.value = true;
  client.startSessionAndSendPrompt.mockResolvedValue({ sessionId: 'session:new', promptRejected: false });
  const restore = vi.fn();
  const beforePendingPromptSend = vi.fn();
  const onWorkspaceAdded = vi.fn();
  const dialogs = useAppDialogs({ restorePendingComposer: restore, beforePendingPromptSend, onWorkspaceAdded });
  const prompt = { text: 'hello', attachments: [] } as unknown as PromptEnvelope;
  dialogs.pendingWorkspaceSubmit.value = { prompt };

  expect(await dialogs.completeWorkspaceCreation()).toBe(true);

  expect(workspaceActions.addWorkspaceByPath).not.toHaveBeenCalled();
  expect(onWorkspaceAdded).toHaveBeenCalledOnce();
  expect(beforePendingPromptSend).toHaveBeenCalledOnce();
  expect(client.startSessionAndSendPrompt).toHaveBeenCalledWith('workspace:new', prompt);
  expect(restore).not.toHaveBeenCalled();
});

it.each(['trust', 'send'] as const)('restores to the original draft after switching sessions during %s', async (stage) => {
  workspaceActions.addWorkspaceByPath.mockResolvedValue(true);
  trustState.activeWorkspaceTrust.value = true;
  let release!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  trustState.ensureWorkspaceTrust.mockImplementation(() => stage === 'trust' ? paused : Promise.resolve());
  client.startSessionAndSendPrompt.mockImplementation(async () => {
    await paused;
    return { sessionId: 'created', promptRejected: true };
  });
  const loadRecoveredDraft = vi.fn();
  const persistDraft = vi.fn();
  const dialogs = useAppDialogs({
    restorePendingComposer: (pending, sessionId) => {
      restoreSendDraftAtOrigin(sessionId, { text: pending.prompt.text }, {
        activeSessionId: () => client.activeSessionId.value || undefined,
        composer: () => ({ isComposerEmpty: () => true, loadRecoveredDraft }),
        persistDraft,
        hasPersistedDraft: () => false,
      });
    },
  });
  dialogs.pendingWorkspaceSubmit.value = { prompt: { text: 'original', attachments: [] } as unknown as PromptEnvelope };
  const adding = dialogs.addWorkspace('/project');
  await vi.waitFor(() => {
    expect(stage === 'trust' ? trustState.ensureWorkspaceTrust : client.startSessionAndSendPrompt).toHaveBeenCalledOnce();
  });
  client.activeSessionId.value = 'unrelated';
  release();
  await adding;

  expect(loadRecoveredDraft).not.toHaveBeenCalled();
  expect(persistDraft).toHaveBeenCalledWith(stage === 'trust' ? undefined : 'created', 'original', [], undefined);
  if (stage === 'trust') expect(client.startSessionAndSendPrompt).not.toHaveBeenCalled();
});

it('returns every selected workspace folder and clears the picker', async () => {
  const picker = useWorkspaceFolderPicker();
  const pending = picker.pickWorkspaceFolders();

  picker.completeWorkspaceFolderPicker(['/project/a', '/project/b']);

  await expect(pending).resolves.toEqual(['/project/a', '/project/b']);
  expect(picker.folderPickerResolve.value).toBeNull();
});

it('returns an empty path list when the workspace folder picker is cancelled', async () => {
  const picker = useWorkspaceFolderPicker();
  const pending = picker.pickWorkspaceFolders();

  picker.cancelWorkspaceFolderPicker();

  await expect(pending).resolves.toEqual([]);
  expect(picker.folderPickerResolve.value).toBeNull();
});

it('delegates opening the quick model menu without navigating to a background session or double-refreshing', async () => {
  client.activeSessionId.value = 'active-session';
  const openQuickModelMenu = vi.fn();
  const dialogs = useAppDialogs({ restorePendingComposer: vi.fn(), openQuickModelMenu });

  await dialogs.openModelPicker('background-session');

  expect(client.refreshAllProviders).not.toHaveBeenCalled();
  expect(client.selectSession).not.toHaveBeenCalled();
  expect(client.activeSessionId.value).toBe('active-session');
  expect(openQuickModelMenu).toHaveBeenCalledWith('background-session');
});

it('refreshes provider catalogs when no quick model menu handler is registered', async () => {
  const dialogs = useAppDialogs({ restorePendingComposer: vi.fn() });

  await dialogs.openModelPicker();

  expect(client.refreshAllProviders).toHaveBeenCalledOnce();
});

it('sets and clears settingsHighlightKey across desktop and mobile agent settings deep links', async () => {
  const dialogs = useAppDialogs();
  dialogs.showSettings.value = false;
  dialogs.showMobileSettings.value = false;
  await nextTick();

  openAgentSettings(false);
  expect(dialogs.showSettings.value).toBe(true);
  expect(dialogs.settingsInitialTab.value).toBe('agent');
  expect(dialogs.settingsHighlightKey.value).toBe('running-send-mode');

  dialogs.openProviderSettings();
  expect(dialogs.settingsHighlightKey.value).toBeUndefined();

  openAgentSettings(true);
  await nextTick();
  expect(dialogs.showSettings.value).toBe(false);
  expect(dialogs.showMobileSettings.value).toBe(true);
  expect(dialogs.settingsHighlightKey.value).toBe('running-send-mode');

  dialogs.showMobileSettings.value = false;
  await nextTick();
  expect(dialogs.settingsHighlightKey.value).toBeUndefined();
});

async function openedDialogs() {
  const dialogs = useAppDialogs();
  dialogs.showSettings.value = false;
  dialogs.showMobileSettings.value = false;
  await nextTick();
  dialogs.openArchivedSettings();
  expect(dialogs.settingsInitialTab.value).toBe('archived');
  return dialogs;
}

it.each([
  ['agent', () => openAgentSettings(false)],
  ['worktrees', () => openWorktreeSettings()],
  ['hosts', () => openHostSettings('host-2')],
  ['providers', () => useAppDialogs().openProviderSettings()],
] as const)('reopens settings that are already open on the %s page', async (tab, open) => {
  const dialogs = await openedDialogs();
  dialogs.showMobileSettings.value = true;

  open();
  expect(dialogs.showSettings.value).toBe(false);
  await nextTick();

  expect(dialogs.showSettings.value).toBe(true);
  expect(dialogs.showMobileSettings.value).toBe(false);
  expect(dialogs.settingsInitialTab.value).toBe(tab);
  expect(dialogs.settingsHighlightKey.value).toBe(tab === 'agent' ? 'running-send-mode' : undefined);
  expect(hostsStore().focusHostId).toBe(tab === 'hosts' ? 'host-2' : null);

  await nextTick();
  dialogs.showSettings.value = false;
  await nextTick();
  expect(hostsStore().focusHostId).toBeNull();
  dialogs.openArchivedSettings();
  dialogs.showSettings.value = false;
  await nextTick();
  open();
  expect(dialogs.showSettings.value).toBe(true);
  expect(dialogs.settingsInitialTab.value).toBe(tab);
});

it.each([
  ['worktrees', () => openWorktreeSettings()],
  ['hosts', () => openHostSettings('host-2')],
  ['archived', () => useAppDialogs().openArchivedSettings()],
  ['providers', () => useAppDialogs().handleWizardAddProvider()],
] as const)('no longer points at the send mode once the %s page is asked for', async (tab, open) => {
  const dialogs = await openedDialogs();
  openAgentSettings(false);
  await nextTick();
  expect(dialogs.settingsHighlightKey.value).toBe('running-send-mode');

  open();
  await nextTick();
  expect(dialogs.settingsInitialTab.value).toBe(tab);
  expect(dialogs.settingsHighlightKey.value).toBeUndefined();
});

it.each([
  ['agent', () => openAgentSettings(false)],
  ['worktrees', () => openWorktreeSettings()],
  ['hosts', () => openHostSettings('host-2')],
  ['providers', () => useAppDialogs().openProviderSettings()],
] as const)('lets the page asked for last win over the %s page', async (_tab, open) => {
  const dialogs = await openedDialogs();

  open();
  dialogs.openArchivedSettings();
  await nextTick();

  expect(dialogs.showSettings.value).toBe(true);
  expect(dialogs.settingsInitialTab.value).toBe('archived');
  expect(dialogs.settingsHighlightKey.value).toBeUndefined();
});

it('reopens the phone settings on the chat page and forgets it once they are closed', async () => {
  const dialogs = await openedDialogs();
  dialogs.showMobileSettings.value = true;

  openAgentSettings(true);
  expect(dialogs.showMobileSettings.value).toBe(false);
  await nextTick();
  expect(dialogs.showSettings.value).toBe(false);
  expect(dialogs.showMobileSettings.value).toBe(true);
  expect(dialogs.settingsHighlightKey.value).toBe('running-send-mode');

  await nextTick();
  dialogs.showMobileSettings.value = false;
  await nextTick();
  expect(dialogs.settingsHighlightKey.value).toBeUndefined();
});

it('leaves the settings for the extensions and marks the plugin to show', async () => {
  const dialogs = await openedDialogs();
  dialogs.showMobileSettings.value = true;

  openPluginSettings('plugin-2');
  expect(getRequestedPluginDetailsFocus().value).toBe('plugin-2');
  expect(getRequestedPluginsInstalledListFocus().value).toBe(false);
  expect(dialogs.showSettings.value).toBe(false);
  expect(dialogs.showMobileSettings.value).toBe(false);
  expect(dialogs.settingsInitialTab.value).toBeUndefined();

  openAgentSettings(false);
  await nextTick();
  openAgentSettings(false);
  openPluginSettings();
  await nextTick();
  expect(dialogs.showSettings.value).toBe(false);
  expect(dialogs.settingsHighlightKey.value).toBeUndefined();
  expect(getRequestedPluginDetailsFocus().value).toBeNull();
  expect(getRequestedPluginsInstalledListFocus().value).toBe(true);
  openPluginSettings('plugin-2');
  openAllPluginsManager();
  expect(getRequestedPluginDetailsFocus().value).toBeNull();
});

it('goes from the first-run guide to the provider page and remembers that the guide is done', async () => {
  const dialogs = await openedDialogs();
  dialogs.showSettings.value = false;
  dialogs.showOnboarding.value = true;

  dialogs.handleWizardAddProvider();

  expect(onboarding.setOnboarded.mock.calls).toEqual([[true]]);
  expect(dialogs.showOnboarding.value).toBe(false);
  expect(dialogs.showSettings.value).toBe(true);
  expect(dialogs.settingsInitialTab.value).toBe('providers');
});

async function dialogsOnFreshServer(serverValues: Record<string, unknown>) {
  vi.resetModules();
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  const lib = await import('../../../src/renderer/core/lib');
  lib.uiPreferences.bind('http://127.0.0.1:58627');
  onboardedSource.read = () => lib.loadOnboarded();
  const clientApi = await import('../../../src/renderer/client/client/api');
  clientApi.initClientApi(createFakeKimiWebApi({ getUiPreferences: async () => ({ revision: 3, values: serverValues }) } as never));
  const { useAppDialogs: freshAppDialogs } = await import('../../../src/renderer/client/composables/useAppDialogs');
  const { uiPreferencesStore } = await import('../../../src/renderer/client/stores/uiPreferences');
  return { dialogs: freshAppDialogs(), sync: () => uiPreferencesStore().refresh(), done: () => clientApi.resetClientApi() };
}

it('does not show onboarding to a new browser when this server says it was completed elsewhere', async () => {
  const { dialogs, sync, done } = await dialogsOnFreshServer({ 'onboarding.completed': true });
  try {
    expect(dialogs.showOnboarding.value).toBe(false);
    await sync();
    await nextTick();
    expect(dialogs.showOnboarding.value).toBe(false);
  } finally {
    done();
    onboardedSource.read = () => true;
  }
});

it('shows onboarding once the server confirms it was never completed', async () => {
  const { dialogs, sync, done } = await dialogsOnFreshServer({});
  try {
    expect(dialogs.showOnboarding.value).toBe(false);
    await sync();
    await nextTick();
    expect(dialogs.showOnboarding.value).toBe(true);
  } finally {
    done();
    onboardedSource.read = () => true;
  }
});

it('saves the first input before clearing it in a newly trusted workspace', async () => {
  const { createComposerSnapshot, textToDoc } = await import('../../../src/renderer/editor/model');
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  try {
    trustState.activeWorkspaceTrust.value = true;
    trustState.ensureWorkspaceTrust.mockResolvedValue(undefined);
    const before = vi.fn(() => {
      expect([...data.values()].some(value => value.includes('Please check this'))).toBe(true);
    });
    const dialogs = useAppDialogs({ restorePendingComposer: vi.fn(), beforePendingPromptSend: before });
    const text = 'Please check this';
    const snapshot = createComposerSnapshot(textToDoc(text), [], []);
    dialogs.pendingWorkspaceSubmit.value = { prompt: { text, snapshot, attachments: [], skills: [] } };
    client.startSessionAndSendPrompt.mockImplementation(async (ws, _prompt, first) => {
      expect(before).toHaveBeenCalledOnce();
      expect(ws).toBe('workspace:new');
      expect(first).toMatchObject({ status: 'pending', original: { text }, workspace: 'workspace:new' });
      return { sessionId: 'created', promptRejected: false };
    });
    await dialogs.completeWorkspaceCreation();
    expect(client.startSessionAndSendPrompt).toHaveBeenCalledOnce();
    expect(data.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
