// @vitest-environment jsdom
import { createApp, h, nextTick, provide, ref as vueRef, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface PredictionStub {
  sessionId: string;
  turnId: number;
  predictionId: string;
  text: string;
  accepted: boolean;
  acceptedRevision: number;
  parked: boolean;
}

const clientState = vi.hoisted(() => ({
  activeSessionId: null as unknown as Ref<string | null>,
  promptPrediction: null as unknown as Ref<PredictionStub | null>,
  activity: null as unknown as Ref<string>,
  acceptPromptPrediction: vi.fn(),
}));

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useSessionModes: () => ({
      planMode: vue.ref(false),
      planArmed: vue.ref(false),
      swarmMode: vue.ref(false),
      towerMode: vue.ref(false),
      goalMode: vue.ref(false),
      toggleGoalMode: vi.fn(),
      togglePlanMode: vi.fn(),
      toggleSwarmMode: vi.fn(),
      toggleTowerMode: vi.fn(),
    }),
    useSessionPermission: () => ({ setPermission: vi.fn() }),
    useConversationStatus: () => ({ status: vue.ref({}) }),
    useModelProvider: () => ({ models: vue.ref([]), recentModelIds: vue.ref([]) }),
    useActiveSkills: () => ({ skills: vue.ref([]), skillsLoaded: vue.ref(true) }),
    useModelSwitching: () => ({ setThinking: vi.fn(), selectModel: vi.fn() }),
    useQueuedPrompts: () => ({ queued: vue.ref([]) }),
    usePromptPipeline: () => ({ uploadImage: vi.fn() }),
    useChatGate: () => ({ chatGateVerdict: vue.ref(null) }),
    usePromptPrediction: () => ({
      promptPrediction: clientState.promptPrediction,
      promptPredictionHasTurn: vue.ref(true),
      acceptPromptPrediction: clientState.acceptPromptPrediction,
      handlePromptPredictionInput: vi.fn(),
      handlePromptPredictionSubmit: vi.fn(),
    }),
    useSessionActivity: () => ({
      activity: clientState.activity,
      working: vue.ref(false),
      isStartingFirstPrompt: vue.ref(false),
      inFlight: vue.ref(false),
    }),
    useActiveSession: () => ({ activeSessionEnvironment: vue.ref('local'), activeSessionId: clientState.activeSessionId }),
    useConversationViews: () => ({ goal: vue.ref(null), activationBadges: vue.ref([]) }),
  };
});
vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ experimentalFlags: vue.ref({ prompt_prediction: true }) }),
    warningsStore: () => vue.reactive({ pushWarning: vi.fn() }),
    modeStore: () => vue.reactive({ thinking: vue.ref('high') }),
  };
});
vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  clientState.activeSessionId = vue.ref<string | null>(null);
  clientState.promptPrediction = vue.ref<PredictionStub | null>(null);
  clientState.activity = vue.ref('idle');
  return {
    ...actual,
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { MobilePredictionHostKey } from '../../../src/renderer/client/contracts';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi, showOnlyWorkspace } from '../../../src/renderer/client/testing';
import Composer from '../../../src/renderer/features/composer/Composer.vue';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const originalUserAgent = window.navigator.userAgent;

let app: App | undefined;
let host: HTMLDivElement;
let mobileViewport = false;
let submits: string[] = [];
let sessionSeq = 0;
let currentSid = '';

function makePrediction(text: string, predictionId = 'pred-1'): PredictionStub {
  return {
    sessionId: currentSid,
    turnId: 1,
    predictionId,
    text,
    accepted: false,
    acceptedRevision: 0,
    parked: false,
  };
}

function mountComposer(): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: mobileViewport ? IPHONE_UA : originalUserAgent,
  });
  app = createApp({
    render: () => h(Composer, {
      onSubmit: (payload: { text: string }) => { submits.push(payload.text); },
    }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
}

function chip(): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>('.m-pred-chip');
}

function editorDom(): HTMLElement {
  return host.querySelector<HTMLElement>('[aria-label="消息输入框"]')!;
}

beforeEach(() => {
  showOnlyWorkspace('ws-1');
  mobileViewport = false;
  submits = [];
  currentSid = `sess-pred-${++sessionSeq}`;
  clientState.activeSessionId.value = currentSid;
  clientState.promptPrediction.value = null;
  clientState.activity.value = 'idle';
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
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
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => ({ length: 0 }),
  });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 8 }) }),
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: mobileViewport && query.includes('max-width'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  clientState.acceptPromptPrediction.mockReset();
  clientState.acceptPromptPrediction.mockImplementation(() => {
    const current = clientState.promptPrediction.value;
    if (current === null) return null;
    clientState.promptPrediction.value = {
      ...current,
      accepted: true,
      acceptedRevision: current.acceptedRevision + 1,
    };
    return current.text;
  });
  initClientApi(createFakeKimiWebApi());
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  vi.unstubAllGlobals();
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: originalUserAgent,
  });
  resetClientApi();
});

describe('mobile prompt prediction', () => {
  it('keeps placeholder prediction without a chip on desktop', async () => {
    clientState.promptPrediction.value = makePrediction('跑一下测试');
    mountComposer();
    await nextTick();

    expect(chip()).toBeNull();
    expect(editorDom().getAttribute('aria-placeholder')).toContain('跑一下测试');
  });

  it('renders a chip above the card and keeps the plain placeholder on mobile', async () => {
    mobileViewport = true;
    clientState.promptPrediction.value = makePrediction('跑一下测试看看有没有挂');
    mountComposer();
    await nextTick();

    const el = chip();
    expect(el).not.toBeNull();
    expect(el!.querySelector('.m-pred-text')?.textContent).toBe('跑一下测试看看有没有挂');
    expect(el!.getAttribute('aria-label')).toBe('填入建议：跑一下测试看看有没有挂');
    expect(el!.nextElementSibling?.classList.contains('composer-card')).toBe(true);
    expect(editorDom().getAttribute('aria-placeholder')).toBe('输入消息…');
  });

  it('teleports the chip into the dock host above the workbar when provided', async () => {
    mobileViewport = true;
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: IPHONE_UA,
    });
    clientState.promptPrediction.value = makePrediction('合了吧');
    const outer = document.createElement('div');
    const hostEl = document.createElement('div');
    hostEl.className = 'dock-pred-host';
    const workbar = document.createElement('div');
    workbar.className = 'dock-workbar';
    outer.append(hostEl, workbar);
    document.body.append(outer);

    app = createApp({
      setup() {
        provide(MobilePredictionHostKey, vueRef(hostEl));
        return () => h(Composer, {
          onSubmit: (payload: { text: string }) => { submits.push(payload.text); },
        });
      },
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    await nextTick();

    expect(hostEl.querySelector('.m-pred-chip')?.textContent).toContain('合了吧');
    expect(hostEl.nextElementSibling).toBe(workbar);

    app.unmount();
    app = undefined;
    outer.remove();
  });

  it('fills the editor without submitting when the chip is clicked', async () => {
    mobileViewport = true;
    clientState.promptPrediction.value = makePrediction('跑一下测试');
    mountComposer();
    await nextTick();

    chip()!.click();
    await nextTick();
    await nextTick();

    expect(clientState.acceptPromptPrediction).toHaveBeenCalledTimes(1);
    expect(clientState.acceptPromptPrediction).toHaveBeenCalledWith('tab');
    expect(editorDom().textContent).toBe('跑一下测试');
    expect(chip()).toBeNull();
    expect(submits).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it('stops showing a dismissed prediction when the editor gains focus, and shows the next prediction', async () => {
    mobileViewport = true;
    clientState.promptPrediction.value = makePrediction('第一条建议', 'pred-a');
    mountComposer();
    await nextTick();
    expect(chip()).not.toBeNull();

    editorDom().focus();
    await nextTick();

    expect(chip()).toBeNull();

    editorDom().blur();
    await nextTick();
    expect(chip()).toBeNull();

    clientState.promptPrediction.value = makePrediction('第二条建议', 'pred-b');
    await nextTick();

    expect(chip()).not.toBeNull();
    expect(chip()!.querySelector('.m-pred-text')?.textContent).toBe('第二条建议');
  });

  it('hides the chip while the session is running', async () => {
    mobileViewport = true;
    clientState.promptPrediction.value = makePrediction('继续执行');
    mountComposer();
    await nextTick();
    expect(chip()).not.toBeNull();

    clientState.activity.value = 'running';
    await nextTick();

    expect(chip()).toBeNull();
  });
});
