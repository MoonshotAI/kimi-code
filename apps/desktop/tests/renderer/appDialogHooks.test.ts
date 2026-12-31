// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  activeId: { value: 's1' },
  activeWorkspaceId: { value: 'w1' as string | null },
  isMobile: { value: false },
  turns: { value: [] as { role: string }[] },
  workspacesView: { value: [] as { id: string }[] },
  sessions: { value: [] as { id: string; workspaceId: string }[] },
  skills: { value: [] as { name: string; path: string }[] },
  skillsLoaded: { value: true },
  completeWorkspaceCreation: vi.fn(async () => true),
  dropPendingWorkspaceSubmit: vi.fn(),
  addWorkspace: vi.fn(async (_root: string) => true),
  addWorkspaceByPath: vi.fn(async (_root: string) => true),
  handleCloseAddWorkspace: vi.fn(),
  handleLoginSuccess: vi.fn(async () => {}),
  createWorkspace: vi.fn(),
  saveWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(async (_id: string) => {}),
  openWorkspaceDraft: vi.fn(() => true),
  openMostRecentWorkspaceByRoot: vi.fn(() => false),
  startOAuthLogin: vi.fn(async () => ({})),
  selectModel: vi.fn(async (_id: string) => {}),
  confirm: vi.fn(async (request: { action?: () => Promise<void> }) => { await request.action?.(); return true; }),
  track: vi.fn(),
}));

vi.mock('../../src/renderer/lib/track', () => ({ track: mocks.track }));
vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  const vue = await import('vue');
  mocks.activeId = vue.ref('s1');
  mocks.activeWorkspaceId = vue.ref<string | null>('w1');
  mocks.turns = vue.ref([]);
  mocks.workspacesView = vue.ref([]);
  mocks.sessions = vue.ref([]);
  mocks.skills = vue.ref([]);
  mocks.skillsLoaded = vue.ref(true);
  return {
    ...actual,
    useAppDialogs: () => ({
      ...actual.useAppDialogs(),
      completeWorkspaceCreation: mocks.completeWorkspaceCreation,
      dropPendingWorkspaceSubmit: mocks.dropPendingWorkspaceSubmit,
      addWorkspace: mocks.addWorkspace,
      handleCloseAddWorkspace: mocks.handleCloseAddWorkspace,
      handleLoginSuccess: mocks.handleLoginSuccess,
    }),
    useIsMobile: () => mocks.isMobile,
    useActiveSession: () => ({ activeSessionId: mocks.activeId }),
    useMainTranscript: () => ({ turns: mocks.turns }),
    useSessionViews: () => ({ sessions: mocks.sessions }),
    useWorkspaceViews: () => ({
      activeWorkspaceId: mocks.activeWorkspaceId,
      workspacesView: mocks.workspacesView,
      visibleWorkspace: vue.ref(undefined),
      defaultCreateHostId: () => undefined,
      removeWorkspaceMessage: () => 'remove?',
    }),
    useWorkspaceActions: () => ({ addWorkspaceByPath: mocks.addWorkspaceByPath, createWorkspace: mocks.createWorkspace, saveWorkspace: mocks.saveWorkspace }),
    useWorkspaceLifecycle: () => ({ deleteWorkspace: mocks.deleteWorkspace }),
    useWorkspaceNavigation: () => ({ openWorkspaceDraft: mocks.openWorkspaceDraft, openMostRecentWorkspaceByRoot: mocks.openMostRecentWorkspaceByRoot }),
    useModelProvider: () => ({ startOAuthLogin: mocks.startOAuthLogin, pollOAuthLogin: vi.fn(), cancelOAuthLogin: vi.fn(), getOAuthRegion: vi.fn(async () => undefined) }),
    useActiveSkills: () => ({ skills: mocks.skills, skillsLoaded: mocks.skillsLoaded }),
    useModelSwitching: () => ({ selectModel: mocks.selectModel }),
    useConfirmDialog: () => ({ confirm: mocks.confirm }),
  };
});

import { useAppDialogs } from '../../src/renderer/client/composables';
import { authStore, configStore, hostsStore, sessionShellStore, workspacesStore } from '../../src/renderer/client/stores';
import { useAppLogin } from '../../src/renderer/composables/useAppLogin';
import { useGlobalFeedback } from '../../src/renderer/composables/useGlobalFeedback';
import { useInternalPageNavigation } from '../../src/renderer/composables/useInternalPageNavigation';
import { useSettingsNavigation } from '../../src/renderer/composables/useSettingsNavigation';
import { useWorkspaceDialogs } from '../../src/renderer/composables/useWorkspaceDialogs';

let app: App | undefined;

function mountHook<T>(setup: () => T): T {
  let result!: T;
  app = createApp(defineComponent({ setup() { result = setup(); return () => h('div'); } }));
  app.mount(document.createElement('div'));
  return result;
}

beforeEach(() => {
  setActivePinia(createPinia());
  sessionShellStore().mainView = 'chat';
  mocks.isMobile.value = false;
  mocks.activeId.value = 's1';
  mocks.activeWorkspaceId.value = 'w1';
  mocks.turns.value = [];
  mocks.workspacesView.value = [];
  mocks.sessions.value = [];
  mocks.skillsLoaded.value = true;
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  const dialogs = useAppDialogs();
  dialogs.showSettings.value = false;
  dialogs.showMobileSettings.value = false;
  dialogs.showLogin.value = false;
  dialogs.showAddWorkspace.value = false;
  dialogs.settingsInitialTab.value = undefined;
  dialogs.addWorkspaceError.value = null;
  authStore().resetAuth();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('settings', () => {
  function mountSettings() {
    const host = { confirmDiscard: vi.fn(async () => true), openBrowserUrl: vi.fn(async () => {}) };
    const settings = mountHook(() => useSettingsNavigation(host));
    return { host, settings, dialogs: useAppDialogs() };
  }

  it('opens on the browser page when asked and forgets that once closed', async () => {
    const { settings, dialogs } = mountSettings();
    dialogs.settingsInitialTab.value = 'agent';
    settings.openBrowserSettings('settings');
    await nextTick();
    expect(settings.settingsTab.value).toBe('browser');
    settings.closeSettings();
    await nextTick();
    dialogs.showSettings.value = true;
    expect(settings.settingsTab.value).toBeUndefined();
  });

  it('keeps settings open when unsaved changes are not discarded', async () => {
    const { host, settings, dialogs } = mountSettings();
    settings.toggleSettings();
    expect(dialogs.showSettings.value).toBe(true);
    host.confirmDiscard.mockResolvedValueOnce(false);
    settings.toggleSettings();
    await nextTick();
    await nextTick();
    expect(dialogs.showSettings.value).toBe(true);
    settings.toggleSettings();
    await vi.waitFor(() => expect(dialogs.showSettings.value).toBe(false));
  });

  it('closes settings before opening a link from them', async () => {
    const { host, settings, dialogs } = mountSettings();
    settings.toggleSettings();
    host.openBrowserUrl.mockImplementationOnce(async () => { expect(dialogs.showSettings.value).toBe(false); });
    await settings.openBrowserUrlFromSettings('https://example.com/');
    expect(host.openBrowserUrl).toHaveBeenCalledWith('https://example.com/');
  });

  it('rechecks the account only after a saved change and always clears the saving state', async () => {
    const update = vi.spyOn(configStore(), 'updateConfig');
    const checkAuth = vi.spyOn(authStore(), 'checkAuth').mockResolvedValue(undefined as never);
    const { settings, dialogs } = mountSettings();
    update.mockResolvedValueOnce(false as never);
    await settings.handleUpdateConfig({});
    expect(checkAuth).not.toHaveBeenCalled();
    update.mockRejectedValueOnce(new Error('offline'));
    await expect(settings.handleUpdateConfig({})).rejects.toThrow('offline');
    expect(dialogs.configSaving.value).toBe(false);
    update.mockResolvedValueOnce(true as never);
    await settings.handleUpdateConfig({});
    expect(checkAuth).toHaveBeenCalledTimes(1);
  });
});

describe('sign-in', () => {
  it('sends the dialog to the SSH host while one is signing in, and to Kimi otherwise', async () => {
    const onHostLogin = vi.fn();
    const startLogin = vi.spyOn(hostsStore(), 'startLogin').mockResolvedValue({} as never);
    const login = mountHook(() => useAppLogin({ t: key => key, onHostLogin }));
    expect(login.loginDialogOpen.value).toBe(false);
    useAppDialogs().showLogin.value = true;
    await login.loginFlow.value.start();
    expect(mocks.startOAuthLogin).toHaveBeenCalledTimes(1);
    await login.onLoginSuccess();
    expect(mocks.handleLoginSuccess).toHaveBeenCalledTimes(1);

    const finishLogin = vi.spyOn(hostsStore(), 'finishLogin').mockImplementation(() => {});
    hostsStore().loginHostId = 'box';
    await login.loginFlow.value.start();
    expect(startLogin).toHaveBeenCalledTimes(1);
    await login.onLoginSuccess();
    expect(onHostLogin).toHaveBeenCalledWith('box');
    expect(finishLogin).toHaveBeenCalledTimes(1);
    login.closeLoginDialog();
    expect(hostsStore().loginHostId).toBeNull();
    expect(useAppDialogs().showLogin.value).toBe(true);
    login.closeLoginDialog();
    expect(login.loginDialogOpen.value).toBe(false);
  });
});

describe('feedback', () => {
  it('asks for sign-in first, then attaches the session only when it has a conversation', () => {
    const feedback = mountHook(() => useGlobalFeedback());
    feedback.openGlobalFeedback('command');
    expect(feedback.globalFeedbackTarget.value).toBeNull();
    expect(useAppDialogs().showLogin.value).toBe(true);
    expect(mocks.track).toHaveBeenCalledWith('global_feedback_dialog', { action: 'blocked', source: 'command', host_kind: 'none' });

    vi.spyOn(feedback.desktopFeedback, 'requireLogin').mockReturnValue(true);
    feedback.openGlobalFeedback('menu');
    expect(feedback.globalFeedbackTarget.value).toEqual({ source: 'menu', sessionId: undefined });
    feedback.openGlobalFeedback('command');
    expect(feedback.globalFeedbackTarget.value?.source).toBe('menu');
    feedback.closeGlobalFeedback();
    mocks.turns.value = [{ role: 'user' }];
    feedback.openGlobalFeedback('command');
    expect(feedback.globalFeedbackTarget.value).toEqual({ source: 'command', sessionId: 's1' });
  });

  it('closes an open reply rating when the feedback dialog, another dialog, another session or another view takes over', async () => {
    authStore().managedProviderStatus = 'authenticated';
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    const overlay = ref(false);
    const { desktopFeedback, openGlobalFeedback } = mountHook(() => {
      const feedback = useGlobalFeedback();
      feedback.closeReplyPopoverOnNavigation(overlay);
      return feedback;
    });
    const takeovers = [
      ['opened_dialog', () => openGlobalFeedback('command')],
      ['opened_dialog', () => { overlay.value = true; }],
      ['switched_session', () => { mocks.activeId.value = 's2'; }],
      ['left_chat', () => { sessionShellStore().mainView = 'sessionAdmin'; }],
    ] as const;
    for (const [index, [reason, takeOver]] of takeovers.entries()) {
      overlay.value = false;
      await nextTick();
      const reply = { sessionId: 's1', turnId: `turn-${index}`, replyId: `reply-${index}` };
      void desktopFeedback.chooseRating(reply, 'down');
      expect(desktopFeedback.isPopoverOpen(reply)).toBe(true);
      takeOver();
      await nextTick();
      expect(desktopFeedback.isPopoverOpen(reply)).toBe(false);
      expect(desktopFeedback.consumePopoverClose(reply).reason).toBe(reason);
    }
  });
});

describe('workspace dialogs', () => {
  const payload = { name: 'Repo', dirs: ['/repo', '/docs'], projectConfigDirs: [] };

  function mountWorkspaces() {
    const terminal = { destroySession: vi.fn() };
    const focusComposerAfterDraft = vi.fn();
    const hook = mountHook(() => useWorkspaceDialogs({ terminal, focusComposerAfterDraft, t: key => key }));
    return { terminal, focusComposerAfterDraft, hook };
  }

  it('stays open when creating fails and closes once the project exists', async () => {
    const { hook } = mountWorkspaces();
    hook.requestWorkspaceDialog();
    mocks.createWorkspace.mockResolvedValueOnce(undefined);
    await hook.onWorkspaceDialogSubmit(payload);
    expect(hook.workspaceDialog.value?.mode).toBe('create');
    expect(hook.workspaceDialogBusy.value).toBe(false);
    expect(mocks.completeWorkspaceCreation).not.toHaveBeenCalled();
    mocks.createWorkspace.mockResolvedValueOnce({ id: 'w2' });
    await hook.onWorkspaceDialogSubmit(payload);
    expect(mocks.completeWorkspaceCreation).toHaveBeenCalledTimes(1);
    expect(hook.workspaceDialog.value).toBeNull();
  });

  it('gives a waiting message back only when creating is cancelled', () => {
    const { hook } = mountWorkspaces();
    hook.openWorkspaceEditor({ id: 'w1', name: 'Repo', root: '/repo' } as never);
    hook.closeWorkspaceDialog();
    expect(mocks.dropPendingWorkspaceSubmit).not.toHaveBeenCalled();
    hook.requestWorkspaceDialog();
    hook.closeWorkspaceDialog();
    expect(mocks.dropPendingWorkspaceSubmit).toHaveBeenCalledTimes(1);
  });

  it('sends a new name only when it changed', async () => {
    const { hook } = mountWorkspaces();
    mocks.saveWorkspace.mockResolvedValue(true);
    hook.openWorkspaceEditor({ id: 'w1', name: 'Repo', root: '/repo' } as never);
    await hook.onWorkspaceDialogSubmit(payload);
    expect(mocks.saveWorkspace).toHaveBeenLastCalledWith({ id: 'w1', additionalDirs: ['/docs'], primary: '/repo', projectConfigDirs: [] });
    hook.openWorkspaceEditor({ id: 'w1', name: 'Repo', root: '/repo' } as never);
    await hook.onWorkspaceDialogSubmit({ ...payload, name: 'Renamed' });
    expect(mocks.saveWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Renamed' }));
  });

  it('stops at the first dropped folder that cannot be added and shows why', async () => {
    const { hook } = mountWorkspaces();
    mocks.addWorkspace.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await hook.handleDropWorkspacePaths(['/a', '/b', '/c']);
    expect(mocks.addWorkspace.mock.calls).toEqual([['/a'], ['/b']]);
    expect(useAppDialogs().showAddWorkspace.value).toBe(true);
    expect(useAppDialogs().addWorkspaceError.value).toBe('workspace.addFailed');
  });

  it('closes the terminals of a removed project, but not when removing it failed', async () => {
    const { hook, terminal } = mountWorkspaces();
    vi.spyOn(workspacesStore(), 'sessionBelongsToWorkspace').mockImplementation(((session: { workspaceId: string }, id: string) => session.workspaceId === id) as never);
    mocks.sessions.value = [{ id: 's1', workspaceId: 'w1' }, { id: 's2', workspaceId: 'w2' }];
    mocks.workspacesView.value = [{ id: 'w1' }];
    await hook.confirmDeleteWorkspace('w1');
    expect(mocks.deleteWorkspace).toHaveBeenCalledWith('w1');
    expect(terminal.destroySession).not.toHaveBeenCalled();
    mocks.workspacesView.value = [];
    await hook.confirmDeleteWorkspace('w1');
    expect(terminal.destroySession).toHaveBeenCalledTimes(2);
    expect(terminal.destroySession).toHaveBeenCalledWith('s1');
    expect(terminal.destroySession).not.toHaveBeenCalledWith('s2');
  });

  it('opens a new chat in a folder, adding it when it is new', async () => {
    const { hook, focusComposerAfterDraft } = mountWorkspaces();
    await hook.openWorkspaceByRoot('/repo', true);
    expect(mocks.addWorkspaceByPath).toHaveBeenCalledWith('/repo');
    expect(mocks.openWorkspaceDraft).toHaveBeenCalledWith('w1', { entry: 'newChat' });
    expect(focusComposerAfterDraft).toHaveBeenCalledTimes(1);
    mocks.openMostRecentWorkspaceByRoot.mockReturnValueOnce(true);
    await hook.openWorkspaceByRoot('/repo');
    expect(mocks.addWorkspace).not.toHaveBeenCalled();
  });
});

describe('links to pages inside the app', () => {
  it('opens a settings page and fills a new session once its skill has loaded', async () => {
    const composer = { loadComposerForEdit: vi.fn(), focusComposer: vi.fn() };
    const createSession = vi.fn();
    const { page } = mountHook(() => {
      const { openSettingsAt } = useSettingsNavigation({ confirmDiscard: () => true, openBrowserUrl: () => undefined });
      return { page: useInternalPageNavigation({ composer: () => composer, createSession, openSettingsAt }) };
    });
    page.open('/settings/providers');
    await vi.waitFor(() => expect(useAppDialogs().showSettings.value).toBe(true));
    expect(useAppDialogs().settingsInitialTab.value).toBe('providers');

    mocks.skillsLoaded.value = false;
    page.open('/sessions/new?prompt=Hello&skill_id=haiku');
    expect(createSession).toHaveBeenCalledTimes(1);
    await nextTick();
    await nextTick();
    expect(composer.loadComposerForEdit).not.toHaveBeenCalled();
    mocks.skills.value = [{ name: 'haiku', path: '/skills/haiku' }];
    mocks.skillsLoaded.value = true;
    await vi.waitFor(() => expect(composer.focusComposer).toHaveBeenCalledTimes(1));
    expect(composer.loadComposerForEdit).toHaveBeenCalledWith(expect.stringMatching(/haiku.*Hello/));
  });
});
