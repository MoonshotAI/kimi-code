// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clientState = vi.hoisted(() => ({
  activeSessionId: null as null | { value: string | null },
}));

vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  clientState.activeSessionId = vue.ref<string | null>(null);
  return {
    ...actual,
    useKimiWebClient: () => ({
      activeSessionId: clientState.activeSessionId!,
      activeSessionEnvironment: vue.ref('local'),
      activeWorkspaceId: vue.ref('ws-1'),
      activity: vue.ref('idle'),
      working: vue.ref(false),
      isStartingFirstPrompt: vue.ref(false),
      queued: vue.ref([]),
      searchFiles: vi.fn(async () => []),
      uploadImage: vi.fn(),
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
      starredModelIds: vue.ref([]),
      skills: vue.ref([]),
      skillsLoaded: vue.ref(true),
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
import { draftSnapshotStorageKey, draftStorageKey } from '../../../src/renderer/core/lib';
import { createComposerSnapshot, textToDoc } from '../../../src/renderer/editor/model';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import Composer from '../../../src/renderer/features/composer/Composer.vue';

let app: App | undefined;
let host: HTMLDivElement;
let sid = '';
let mounted = 0;

function mountComposer(): void {
  app = createApp({
    render: () => h(Composer),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
}

function inputText(): string {
  return host.querySelector('[aria-label="消息输入框"]')?.textContent ?? '';
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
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
  mounted += 1;
  sid = `session-foreign-draft-${mounted}`;
  clientState.activeSessionId!.value = sid;
  host = document.createElement('div');
  document.body.append(host);
  mountComposer();
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  vi.unstubAllGlobals();
  resetClientApi();
});

function writeFromOtherPage(key: string, value: string | null): void {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
}

function input(): HTMLElement {
  return host.querySelector<HTMLElement>('[aria-label="消息输入框"]')!;
}

describe('draft written by another page of the app', () => {
  it('shows a plain draft the browser chat layer saved for the same session', async () => {
    writeFromOtherPage(draftStorageKey(sid), '在浮动卡片里写的草稿');
    await nextTick();
    expect(inputText()).toBe('在浮动卡片里写的草稿');
  });

  it('shows a structured draft snapshot the other page saved', async () => {
    const snapshot = createComposerSnapshot(textToDoc('结构化草稿'), [], []);
    localStorage.setItem(draftStorageKey(sid), '结构化草稿');
    writeFromOtherPage(draftSnapshotStorageKey(sid), JSON.stringify(snapshot));
    await nextTick();
    expect(inputText()).toBe('结构化草稿');
  });

  it('clears when the other page sends or clears the draft', async () => {
    writeFromOtherPage(draftStorageKey(sid), '会被清空');
    await nextTick();
    localStorage.removeItem(draftSnapshotStorageKey(sid));
    writeFromOtherPage(draftStorageKey(sid), null);
    await nextTick();
    expect(inputText()).toBe('');
  });

  it('ignores drafts of other sessions', async () => {
    writeFromOtherPage(draftStorageKey('session-other'), '别的会话');
    await nextTick();
    expect(inputText()).toBe('');
  });

  it('shows the draft another page saved while this composer was unmounted', async () => {
    writeFromOtherPage(draftStorageKey(sid), '收起前的草稿');
    await nextTick();
    expect(inputText()).toBe('收起前的草稿');
    app?.unmount();
    const snapshot = createComposerSnapshot(textToDoc('另一页加进来的内容'), [], []);
    writeFromOtherPage(draftSnapshotStorageKey(sid), JSON.stringify(snapshot));
    writeFromOtherPage(draftStorageKey(sid), '另一页加进来的内容');
    mountComposer();
    await nextTick();
    expect(inputText()).toBe('另一页加进来的内容');
    await nextTick();
    expect(localStorage.getItem(draftStorageKey(sid))).toBe('另一页加进来的内容');
  });

  it('keeps its own draft across a remount when no other page wrote one', async () => {
    writeFromOtherPage(draftStorageKey(sid), '自己的草稿');
    await nextTick();
    app?.unmount();
    mountComposer();
    await nextTick();
    expect(inputText()).toBe('自己的草稿');
  });

  it('keeps what the user is typing here when the other page writes at the same time', async () => {
    writeFromOtherPage(draftStorageKey(sid), '本地正在输入');
    await nextTick();
    input().focus();
    expect(document.activeElement).toBe(input());
    writeFromOtherPage(draftStorageKey(sid), '另一页的旧草稿');
    await nextTick();
    expect(inputText()).toBe('本地正在输入');
  });
});
