// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';

const clientState = vi.hoisted(() => ({
  activeSessionId: null as null | { value: string | null },
  activity: null as null | { value: string },
  working: null as null | { value: boolean },
  environment: null as null | { value: string },
  searchFiles: null as null | ((query: string) => Promise<unknown[]>),
}));

vi.mock('../../../src/renderer/client/composables/useSessionMentionSearch', async () => {
  const vue = await import('vue');
  return {
    useSessionMentionSearch: () => ({
      sessionMentionsAvailable: vue.ref(false),
      sessionMentionCandidates: vue.ref([]),
      searchSessionMentions: vi.fn(async () => []),
    }),
  };
});
vi.mock('../../../src/renderer/client/composables/useConversationStatus', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useConversationStatus')>()),
    useConversationStatus: () => ({ status: vue.ref({}) }),
  };
});
vi.mock('../../../src/renderer/client/composables/useModelProvider', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useModelProvider')>()),
    useModelProvider: () => ({ models: vue.ref([]), recentModelIds: vue.ref([]) }),
    useChatGate: () => ({ chatGateVerdict: vue.ref(null) }),
  };
});
vi.mock('../../../src/renderer/client/composables/useActiveSkills', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useActiveSkills')>()),
    useActiveSkills: () => ({ skills: vue.ref([]), skillsLoaded: vue.ref(true) }),
  };
});
vi.mock('../../../src/renderer/client/composables/useModelSwitching', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useModelSwitching')>()),
    useModelSwitching: () => ({ setThinking: vi.fn(), selectModel: vi.fn() }),
  };
});
vi.mock('../../../src/renderer/client/composables/usePromptPipeline', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/usePromptPipeline')>()),
    usePromptPipeline: () => ({ uploadImage: vi.fn() }),
  };
});
vi.mock('../../../src/renderer/client/composables/useSessionActivity', async (importOriginal) => {
  const vue = await import('vue');
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables/useSessionActivity')>();
  return {
    ...actual,
    useSessionActivity: () => ({
      ...actual.useSessionActivity(),
      activity: clientState.activity!,
      working: clientState.working!,
      isStartingFirstPrompt: vue.ref(false),
      inFlight: vue.ref(false),
    }),
  };
});
vi.mock('../../../src/renderer/client/composables/useActiveSession', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useActiveSession')>()),
    useActiveSession: () => ({ activeSessionEnvironment: clientState.environment!, activeSessionId: clientState.activeSessionId! }),
  };
});
vi.mock('../../../src/renderer/client/composables/useConversationViews', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useConversationViews')>()),
    useConversationViews: () => ({ goal: vue.ref(null), activationBadges: vue.ref([]) }),
  };
});
vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  clientState.activeSessionId = vue.ref<string | null>('sess-1');
  clientState.activity = vue.ref('idle');
  clientState.working = vue.ref(false);
  clientState.environment = vue.ref('local');
  return {
    ...actual,
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { createComposerSnapshot, textToDoc } from '../../../src/renderer/editor/model';
import '../../../src/renderer/features/composer/Composer.vue';

let app: App | undefined;
let host: HTMLDivElement;
let storage: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, String(value)); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  });
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 8 }) }),
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  vi.resetModules();
});

async function mountFreshComposer(locale: 'zh' | 'en' = 'zh', componentProps: Record<string, unknown> = {}) {
  const { initClientApi } = await import('../../../src/renderer/client/client');
  initClientApi(createFakeKimiWebApi());
  const { modeStore } = await import('../../../src/renderer/client/stores');
  modeStore().thinking = 'high';
  const [{ default: Composer }, { useAppDialogs, useRunningSendMode }, { liveComposerEditorFor }] = await Promise.all([
    import('../../../src/renderer/features/composer/Composer.vue'),
    import('../../../src/renderer/client/composables'),
    import('../../../src/renderer/editor/runtime'),
  ]);
  let composerRef!: InstanceType<typeof Composer>;
  let dialogs!: ReturnType<typeof useAppDialogs>;
  let runningMode!: ReturnType<typeof useRunningSendMode>;
  const submits: Array<Record<string, unknown>> = [];
  const steers: Array<Record<string, unknown>> = [];
  const commands: Array<Record<string, unknown>> = [];
  const interruptArmed = ref(false);
  app = createApp({
    setup() {
      dialogs = useAppDialogs();
      runningMode = useRunningSendMode();
      return () => h(Composer, {
        ref: (value) => { composerRef = value as InstanceType<typeof Composer>; },
        interruptArmed: interruptArmed.value,
        onSubmit: (payload: Record<string, unknown>) => submits.push(payload),
        onSteer: (payload: Record<string, unknown>) => steers.push(payload),
        onCommand: (payload: Record<string, unknown>) => commands.push(payload),
        ...componentProps,
      });
    },
  });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  await nextTick();
  return {
    setDraft: (value: string) => {
      composerRef.loadForEdit(value, createComposerSnapshot(textToDoc(value), [], []));
    },
    interruptArmed,
    submits,
    steers,
    commands,
    dialogs,
    runningMode,
    liveComposerEditorFor,
  };
}

function pressKey(el: Element, init: KeyboardEventInit): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
}

describe('Composer running send mode and first-time steer tip', () => {
  it('steers by default while running, shows the tip once, and deep-links Settings to agent tab', async () => {
    const warnSpy = vi.spyOn(console, 'warn');
    const { setDraft, submits, steers, dialogs } = await mountFreshComposer('zh');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();
    dialogs.showSettings.value = false;
    dialogs.settingsInitialTab.value = undefined;

    const input = host.querySelector('[aria-label="消息输入框"]')!;
    expect(input.getAttribute('aria-placeholder')).toContain('输入会立即插入运行中的回合');
    expect(host.querySelector('.composer-tip')).toBeNull();

    setDraft('改成用 TypeScript');
    await nextTick();
    pressKey(input, { key: 'Enter' });
    await nextTick();

    expect(steers).toHaveLength(1);
    expect(steers[0]?.text).toBe('改成用 TypeScript');
    expect(submits).toHaveLength(0);

    const tip = host.querySelector('.composer-tip');
    expect(tip).not.toBeNull();
    expect(tip?.textContent).toContain('运行中发送现默认立即插入当前回合');
    expect(storage.get('kimi-web.running-send-steer-tip-seen')).toBe('1');

    const settingsBtn = tip!.querySelector<HTMLButtonElement>('.composer-tip-link')!;
    expect(settingsBtn.textContent).toBe('设置');
    settingsBtn.click();
    await nextTick();

    expect(host.querySelector('.composer-tip')).toBeNull();
    expect(dialogs.showSettings.value).toBe(true);
    expect(dialogs.settingsInitialTab.value).toBe('agent');
    expect(dialogs.settingsHighlightKey.value).toBe('running-send-mode');
    expect(warnSpy).not.toHaveBeenCalled();

    dialogs.showSettings.value = false;
    await nextTick();
    expect(dialogs.settingsHighlightKey.value).toBeUndefined();

    setDraft('第二条引导');
    await nextTick();
    pressKey(input, { key: 'Enter' });
    await nextTick();

    expect(steers).toHaveLength(2);
    expect(host.querySelector('.composer-tip')).toBeNull();
  });

  it('queues with Mod+Enter while running in steer mode without triggering the tip', async () => {
    const { setDraft, submits, steers } = await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    const input = host.querySelector('[aria-label="Message input"]')!;
    setDraft('Queue this for the next turn');
    await nextTick();
    pressKey(input, { key: 'Enter', metaKey: true });
    await nextTick();

    expect(steers).toHaveLength(0);
    expect(submits).toHaveLength(1);
    expect(submits[0]).toMatchObject({
      text: 'Queue this for the next turn',
      forceQueue: true,
    });
    expect(host.querySelector('.composer-tip')).toBeNull();
  });

  it('queues on Enter and steers on Mod+Enter when set to queue mode', async () => {
    storage.set('kimi-web.running-send-mode', 'queue');
    const { setDraft, submits, steers } = await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    const input = host.querySelector('[aria-label="Message input"]')!;
    expect(input.getAttribute('aria-placeholder')).toContain('Press Enter to queue');

    setDraft('First queued item');
    await nextTick();
    pressKey(input, { key: 'Enter' });
    await nextTick();

    expect(submits).toHaveLength(1);
    expect(submits[0]).toMatchObject({
      text: 'First queued item',
      forceQueue: true,
    });
    expect(steers).toHaveLength(0);
    expect(host.querySelector('.composer-tip')).toBeNull();

    setDraft('Immediate steer item');
    await nextTick();
    pressKey(input, { key: 'Enter', ctrlKey: true });
    await nextTick();

    expect(steers).toHaveLength(1);
    expect(steers[0]?.text).toBe('Immediate steer item');
  });

  it('formats the running steer placeholder Mod key as ⌘ on macOS and Ctrl on other platforms', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    const macInput = host.querySelector('[aria-label="Message input"]')!;
    expect(macInput.getAttribute('aria-placeholder')).toContain('⌘+Enter to queue');

    app?.unmount();
    app = undefined;
    host.innerHTML = '';
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    const winInput = host.querySelector('[aria-label="Message input"]')!;
    expect(winInput.getAttribute('aria-placeholder')).toContain('Ctrl+Enter to queue');
  });

  it('routes main-session prompt commands through running steer/queue modes while keeping /btw side-scoped', async () => {
    const { setDraft, submits, steers, commands, runningMode } = await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    const input = host.querySelector('[aria-label="Message input"]')!;

    setDraft('/swarm inspect parallel');
    await nextTick();
    pressKey(input, { key: 'Enter' });
    await nextTick();

    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      cmd: '/swarm inspect parallel',
      delivery: 'steer',
    });
    expect(host.querySelector('.composer-tip')).not.toBeNull();

    setDraft('/goal ship release');
    await nextTick();
    pressKey(input, { key: 'Enter', metaKey: true });
    await nextTick();

    expect(commands).toHaveLength(2);
    expect(commands[1]).toMatchObject({
      cmd: '/goal ship release',
      delivery: 'queue',
    });

    setDraft('/btw check logs');
    await nextTick();
    pressKey(input, { key: 'Enter', metaKey: true });
    await nextTick();
    expect(commands).toHaveLength(2);

    pressKey(input, { key: 'Enter' });
    await nextTick();
    expect(commands).toHaveLength(3);
    expect(commands[2]).toMatchObject({ cmd: '/btw check logs' });
    expect(commands[2]?.delivery).toBeUndefined();

    runningMode.setRunningSendMode('queue');
    await nextTick();

    setDraft('/swarm queued swarm');
    await nextTick();
    pressKey(input, { key: 'Enter' });
    await nextTick();

    expect(commands).toHaveLength(4);
    expect(commands[3]).toMatchObject({
      cmd: '/swarm queued swarm',
      delivery: 'queue',
    });

    setDraft('/goal steered goal');
    await nextTick();
    pressKey(input, { key: 'Enter', ctrlKey: true });
    await nextTick();

    expect(commands).toHaveLength(5);
    expect(commands[4]).toMatchObject({
      cmd: '/goal steered goal',
      delivery: 'steer',
    });
    expect(submits).toHaveLength(0);
    expect(steers).toHaveLength(0);
  });

  it('offers stop while the session worktree is being set up and still submits new messages', async () => {
    const { setDraft, submits, steers } = await mountFreshComposer('en');
    clientState.activity!.value = 'idle';
    clientState.working!.value = false;
    clientState.environment!.value = 'local';
    await nextTick();
    expect(host.querySelector('button.stop')).toBeNull();

    clientState.environment!.value = 'settingUp';
    await nextTick();
    expect(host.querySelector('button.stop')?.getAttribute('aria-label')).toBe('Interrupt');

    const input = host.querySelector('[aria-label="Message input"]')!;
    setDraft('one more thing');
    await nextTick();
    pressKey(input, { key: 'Enter' });
    await nextTick();
    expect(steers).toHaveLength(0);
    expect(submits).toHaveLength(1);
    expect(submits[0]).toMatchObject({ text: 'one more thing' });
    expect(submits[0]?.forceQueue).toBeUndefined();

    clientState.environment!.value = 'local';
    await nextTick();
    expect(host.querySelector('button.stop')).toBeNull();
  });

  it('shows the host model setup pill and gates submit when the ready SSH host has no models', async () => {
    const { hostsStore } = await import('../../../src/renderer/client/stores');
    const { showOnlyWorkspace } = await import('../../../src/renderer/client/testing');
    const { initClientApi } = await import('../../../src/renderer/client/client/api');
    const hostApi = createFakeKimiWebApi({ listModels: async () => [], getConfig: async () => ({ providers: {} }) } as never);
    initClientApi(createFakeKimiWebApi({ deviceApi: () => hostApi } as never));
    const { setDraft, submits, dialogs } = await mountFreshComposer('en');
    hostsStore().loaded = true;
    hostsStore().byId = { devbox: { id: 'devbox', host: 'dev.example.test', name: 'Build box', status: 'ready' } };
    hostsStore().accounts = { devbox: { status: 'signedOut', modelsReady: false } };
    showOnlyWorkspace('ws-1', { hostId: 'devbox' });
    await nextTick();

    const input = host.querySelector('[aria-label="Message input"]')!;
    setDraft('hello remote');
    await nextTick();
    pressKey(input, { key: 'Enter' });
    await nextTick();

    expect(submits).toHaveLength(0);
    expect(dialogs.showSettings.value).toBe(true);
    expect(dialogs.settingsInitialTab.value).toBe('hosts');
    expect(hostsStore().focusHostId).toBe('devbox');
  });

  it('shows the compact ESC stop label when interruptArmed is active', async () => {
    const { interruptArmed } = await mountFreshComposer('zh');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    expect(host.querySelector('.stop-esc')).toBeNull();

    interruptArmed.value = true;
    await nextTick();

    const stopEsc = host.querySelector('.stop-esc');
    expect(stopEsc?.textContent).toBe('ESC');
  });

  it('submits /compact via Mod+Enter and Mod+S while running without steering or leaving commands', async () => {
    const { setDraft, submits, steers, commands } = await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    const input = host.querySelector('[aria-label="Message input"]')!;
    setDraft('/compact keep decisions');
    await nextTick();
    pressKey(input, { key: 'Enter', metaKey: true });
    await nextTick();

    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ cmd: '/compact keep decisions' });
    expect(steers).toHaveLength(0);
    expect(submits).toHaveLength(0);

    setDraft('/compact');
    await nextTick();
    pressKey(input, { key: 's', metaKey: true });
    await nextTick();

    expect(commands).toHaveLength(2);
    expect(commands[1]).toMatchObject({ cmd: '/compact' });

    setDraft('/new');
    await nextTick();
    pressKey(input, { key: 'Enter', metaKey: true });
    await nextTick();

    expect(commands).toHaveLength(2);
  });

  it('submits /compact via Mod+Enter while running in queue mode', async () => {
    storage.set('kimi-web.running-send-mode', 'queue');
    const { setDraft, submits, steers, commands } = await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    const input = host.querySelector('[aria-label="Message input"]')!;
    setDraft('/compact');
    await nextTick();
    pressKey(input, { key: 'Enter', metaKey: true });
    await nextTick();

    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ cmd: '/compact' });
    expect(steers).toHaveLength(0);
    expect(submits).toHaveLength(0);
  });

  it('submits /compact on the first Mod+Enter even while the slash menu is open', async () => {
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [new DOMRect(0, 0, 10, 20)],
    });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => new DOMRect(0, 0, 10, 20),
    });
    const { submits, steers, commands, liveComposerEditorFor } = await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    await vi.waitFor(() => expect(liveComposerEditorFor('sess-1')).toBeDefined());
    liveComposerEditorFor('sess-1')!.insertTextAt(0, '/compact');
    await nextTick();
    expect(host.querySelector('#composer-slash-menu')).not.toBeNull();

    const input = host.querySelector('[aria-label="Message input"]')!;
    pressKey(input, { key: 'Enter', metaKey: true });
    await nextTick();

    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ cmd: '/compact' });
    expect(steers).toHaveLength(0);
    expect(submits).toHaveLength(0);
    expect(host.querySelector('#composer-slash-menu')).toBeNull();
  });

  it('clears the /compact draft after queueing it while running with deferSubmitReset', async () => {
    const { setDraft, commands, liveComposerEditorFor } = await mountFreshComposer('en', { deferSubmitReset: true });
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();

    const input = host.querySelector('[aria-label="Message input"]')!;
    setDraft('/compact');
    await nextTick();
    pressKey(input, { key: 'Enter', metaKey: true });
    await nextTick();

    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ cmd: '/compact' });
    expect(liveComposerEditorFor('sess-1')?.getText()).toBe('');
  });
});

describe('Composer mention menu while file results are pending', () => {
  afterEach(() => {
    clientState.searchFiles = null;
  });

  it('keeps Enter from sending the unfinished token until results arrive', async () => {
    let resolveSearch!: (files: unknown[]) => void;
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    clientState.searchFiles = () => {
      notifyStarted();
      return new Promise((resolve) => {
        resolveSearch = resolve;
      });
    };
    const { initClientApi } = await import('../../../src/renderer/client/client/api');
    initClientApi(createFakeKimiWebApi({
      suggestFiles: async (_workspaceId: string, input: { query: string }) => ({ items: await clientState.searchFiles!(input.query) }),
    } as never));
    const { showOnlyWorkspace } = await import('../../../src/renderer/client/testing');
    showOnlyWorkspace('ws-1');
    const { setDraft, steers } = await mountFreshComposer('en');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();
    const input = host.querySelector('[aria-label="Message input"]')!;

    setDraft('@read');
    await nextTick();
    await nextTick();
    expect(host.querySelector('.mention-searching')).not.toBeNull();
    expect(host.querySelectorAll('.mention-item')).toHaveLength(0);

    pressKey(input, { key: 'Enter' });
    await nextTick();
    expect(steers).toHaveLength(0);

    await started;
    pressKey(input, { key: 'Enter' });
    await nextTick();
    expect(steers).toHaveLength(0);

    resolveSearch([]);
    await vi.waitFor(() => expect(host.querySelector('.mention-searching')).toBeNull());
    pressKey(input, { key: 'Enter' });
    await nextTick();
    expect(steers).toHaveLength(1);
  });
});

describe('Drafting the next message during the first send', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  async function start() {
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    sessionStorage.clear();
    const view = await mountFreshComposer('en');
    const { workspacesStore, promptStore } = await import('../../../src/renderer/client/stores');
    const drafts = await import('../../../src/renderer/client/lib/firstPromptDrafts');
    workspacesStore().workspaces = [{ id: 'ws', name: 'workspace', root: '/project', kind: 'implicit', sessionCount: 1, additionalDirs: [] }];
    clientState.activeSessionId!.value = '';
    clientState.working!.value = false;
    clientState.activity!.value = 'idle';
    await nextTick();
    const first = drafts.beginFirstPrompt('ws', promptStore().draftEntryNonce, { text: 'first question' })!;
    await nextTick();
    const input = host.querySelector<HTMLElement>('[aria-label="Message input"]')!;
    return { ...view, drafts, first, input };
  }

  it('keeps the follow-up editable but never sends it on Enter until the first submission settles', async () => {
    const { first, drafts, setDraft, input, submits, steers } = await start();
    setDraft('second question');
    await nextTick();
    pressKey(input, { key: 'Enter' });
    expect(submits).toHaveLength(0);
    expect(steers).toHaveLength(0);
    expect(input.textContent).toContain('second question');
    drafts.bindFirstPrompt(first, 'created');
    clientState.activeSessionId!.value = 'created';
    await nextTick();
    drafts.settleFirstPrompt(first, 'accepted');
    await nextTick();
    expect(input.textContent).toContain('second question');
    pressKey(input, { key: 'Enter' });
    expect(submits.map(s => s.text)).toEqual(['second question']);
    expect(host.textContent).not.toContain('first question');
  });

  it('preserves both inputs on failure, without replacing an existing draft on restore', async () => {
    const { first, drafts, setDraft, input } = await start();
    setDraft('another thought');
    await nextTick();
    drafts.settleFirstPrompt(first, 'failed');
    await nextTick();
    expect(input.textContent).toContain('another thought');
    expect(host.textContent).toContain('first question');
    const restore = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Restore')!;
    expect(restore().disabled).toBe(true);
    setDraft('');
    await nextTick();
    restore().click();
    await nextTick();
    expect(input.textContent).toContain('first question');
    expect(first.original).toBeUndefined();
  });

  it('returns a failed first message directly to an empty input', async () => {
    const { first, drafts, input } = await start();
    drafts.settleFirstPrompt(first, 'failed');
    await nextTick();
    expect(input.textContent).toContain('first question');
    expect(first.original).toBeUndefined();
  });
});
