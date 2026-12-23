// @vitest-environment jsdom
import { createApp, h, nextTick, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSkill } from '../../../src/renderer/core/api';

const clientState = vi.hoisted(() => ({
  activeSessionId: null as null | Ref<string | null>,
  skills: null as null | Ref<AppSkill[]>,
}));

vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  clientState.activeSessionId = vue.ref<string | null>('sess-ime-trigger');
  clientState.skills = vue.ref<AppSkill[]>([]);
  return {
    ...actual,
    useKimiWebClient: () => ({
      activeSessionId: clientState.activeSessionId!,
      activeSessionEnvironment: vue.ref('local'),
      activity: vue.ref('idle'),
      working: vue.ref(false),
      isStartingFirstPrompt: vue.ref(false),
      inFlight: vue.ref(false),
      queued: vue.ref([]),
      uploadImage: vi.fn(async () => ({ fileId: 'fake-upload', name: 'mock.png', mediaType: 'image/png' })),
      status: vue.ref({}),
      thinking: vue.ref('high'),
      planMode: vue.ref(false),
      planArmed: vue.ref(false),
      swarmMode: vue.ref(false),
      towerMode: vue.ref(false),
      goalMode: vue.ref(false),
      goal: vue.ref(null),
      activationBadges: vue.ref([]),
      models: vue.ref([]),
      recentModelIds: vue.ref([]),
      skills: clientState.skills!,
      skillsLoaded: vue.ref(true),
      sessionMentionCandidates: vue.ref([]),
      searchSessionMentions: vi.fn(async () => []),
      chatGateVerdict: vue.ref(null),
      experimentalFlags: vue.ref({}),
      promptPrediction: vue.ref(null),
      acceptPromptPrediction: vi.fn(() => null),
      handlePromptPredictionInput: vi.fn(),
      handlePromptPredictionSubmit: vi.fn(),
      notify: vi.fn(),
      toggleGoalMode: vi.fn(),
      togglePlanMode: vi.fn(),
      toggleSwarmMode: vi.fn(),
      toggleTowerMode: vi.fn(),
      setThinking: vi.fn(),
      setPermission: vi.fn(),
      selectModel: vi.fn(),
    }),
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi, showOnlyWorkspace } from '../../../src/renderer/client/testing';
import { liveComposerEditorFor } from '../../../src/renderer/editor/runtime';
import Composer from '../../../src/renderer/features/composer/Composer.vue';

const SID = 'sess-ime-trigger';
let app: App | undefined;
let host: HTMLDivElement;

async function inputTriggerViaComposition(trigger: '@' | '/'): Promise<void> {
  const dom = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  dom.focus();
  await nextTick();
  const fire = (type: string, init: CompositionEventInit | InputEventInit) => {
    const Ctor = type.startsWith('composition') ? CompositionEvent : InputEvent;
    dom.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, ...init }));
  };

  fire('compositionstart', { data: '' });
  const paragraph = dom.querySelector('p')!;
  paragraph.textContent = trigger;
  const textNode = paragraph.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 1);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fire('compositionupdate', { data: trigger });
  fire('input', { data: trigger, inputType: 'insertCompositionText', isComposing: true });
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(30);

  fire('compositionend', { data: trigger });
  const collapsed = document.createRange();
  collapsed.setStart(textNode, 1);
  collapsed.collapse(true);
  selection.removeAllRanges();
  selection.addRange(collapsed);
  fire('input', { data: trigger, inputType: 'insertCompositionText', isComposing: false });
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(30);
  await nextTick();
}

beforeEach(() => {
  vi.useFakeTimers();
  const createStorage = (): Storage => {
    const storage = new Map<string, string>();
    return {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
      clear: () => storage.clear(),
      key: (index: number) => [...storage.keys()][index] ?? null,
      get length() { return storage.size; },
    };
  };
  vi.stubGlobal('localStorage', createStorage());
  vi.stubGlobal('sessionStorage', createStorage());
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 20)],
  });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRect(0, 0, 10, 20),
  });
  window.scrollBy = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 8 }) }),
  });
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  showOnlyWorkspace('ws-1');
  initClientApi(createFakeKimiWebApi());
  clientState.activeSessionId!.value = SID;
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(Composer) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
});

afterEach(() => {
  vi.useRealTimers();
  app?.unmount();
  app = undefined;
  host.remove();
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('composer trigger menus after IME composition', () => {
  it('opens and keeps the @ mention menu open when composition selection covers @ before collapsing after it', async () => {
    await inputTriggerViaComposition('@');

    expect(liveComposerEditorFor(SID)?.getText()).toBe('@');
    expect(host.querySelector('.mention-menu')).not.toBeNull();
  });

  it('opens and keeps the / slash menu open when composition selection covers / before collapsing after it', async () => {
    await inputTriggerViaComposition('/');

    expect(liveComposerEditorFor(SID)?.getText()).toBe('/');
    expect(host.querySelector('.slash-menu')).not.toBeNull();
  });
});
