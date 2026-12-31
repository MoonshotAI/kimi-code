// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../../../src/renderer/core/api';
import type { ConversationStatus } from '../../../src/renderer/core/client/types';
import type { ModelSelectMenuAction } from '../../../src/renderer/core/modelSelectMenu';

const clientState = vi.hoisted(() => ({
  activeSessionId: null as null | { value: string | null },
  working: null as null | { value: boolean },
  status: null as null | { value: ConversationStatus | null },
  models: null as null | { value: AppModel[] },
  recentModelIds: null as null | { value: string[] },
  selectModel: vi.fn(async (id: string) => {
    if (clientState.status!.value) clientState.status!.value = { ...clientState.status!.value, modelId: id, model: id };
    return true;
  }),
  setSessionModel: vi.fn(),
  setThinking: vi.fn(async () => true),
  saveModelSelection: vi.fn(async () => true),
  refreshAllProviders: vi.fn(async () => {}),
}));

function defaultModels(): AppModel[] {
  return [
    {
      id: 'gpt-6-astra',
      provider: 'openai',
      model: 'gpt-6-astra',
      displayName: 'GPT-6 Astra',
      maxContextSize: 262144,
      capabilities: ['thinking'],
      supportEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
    },
    {
      id: 'gpt-6.1-sol',
      provider: 'openai',
      model: 'gpt-6.1-sol',
      displayName: 'GPT-6.1 Sol',
      maxContextSize: 262144,
      capabilities: ['thinking'],
      supportEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'max',
    },
  ];
}

vi.mock('../../../src/renderer/client/composables/useConversationStatus', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useConversationStatus')>()),
    useConversationStatus: () => ({ status: clientState.status! }),
  };
});
vi.mock('../../../src/renderer/client/composables/useModelProvider', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useModelProvider')>()),
    useModelProvider: () => ({
      models: clientState.models!,
      recentModelIds: clientState.recentModelIds!,
      skillsByWorkspace: { value: {} },
      loadSkillsForWorkspace: vi.fn(),
      refreshAllProviders: clientState.refreshAllProviders,
    }),
    useChatGate: () => ({ chatGateVerdict: vue.ref('ok') }),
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
    useModelSwitching: () => ({
      setThinking: clientState.setThinking,
      selectModel: clientState.selectModel,
      setSessionModel: clientState.setSessionModel,
      saveModelSelection: clientState.saveModelSelection,
    }),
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
      activity: vue.ref('running'),
      working: clientState.working!,
      isStartingFirstPrompt: vue.ref(false),
      inFlight: vue.ref(false),
    }),
  };
});
vi.mock('../../../src/renderer/client/composables/useConversationViews', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useConversationViews')>()),
    useConversationViews: () => ({ goal: vue.ref(null), activationBadges: vue.ref([]) }),
  };
});
vi.mock('../../../src/renderer/client/composables/useActiveSession', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useActiveSession')>()),
    useActiveSession: () => ({ activeSessionId: clientState.activeSessionId! }),
  };
});
vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  clientState.activeSessionId = vue.ref<string | null>('sess-1');
  clientState.working = vue.ref(true);
  clientState.status = vue.ref<ConversationStatus | null>({
    connected: true,
    model: 'GPT-6.1 Sol',
    modelId: 'gpt-6.1-sol',
    permission: 'yolo',
    ctxUsed: 76200,
    ctxMax: 262144,
  });
  clientState.recentModelIds = vue.ref<string[]>([]);
  clientState.models = vue.ref<AppModel[]>(defaultModels());
  return {
    ...actual,
    getClientApi: () => ({
      getSessionContextSummary: vi.fn(async () => ({
        session_id: 'sess-1',
        agent_id: 'main',
        captured_at: 0,
        tokens: { used: 76200, max: 262144 },
        groups: [{ role: 'user', count: 1, tokens: 76200 }],
      })),
    }),
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import '../../../src/renderer/features/composer/Composer.vue';

let app: App | undefined;
let host: HTMLDivElement;
let storage: Map<string, string>;
let isMobileViewport = true;
let menuDimensions = { modelWidth: 360, modelHeight: 305, permWidth: 390, permHeight: 180, ctxWidth: 268, ctxHeight: 210 };

const originalUserAgent = window.navigator.userAgent;
function stubMobileUa(): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
}
const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
const origScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');

function mockRect(el: Element, rect: Partial<DOMRect>): void {
  const left = rect.left ?? 0;
  const top = rect.top ?? 0;
  const width = rect.width ?? Math.max(0, (rect.right ?? 0) - left);
  const height = rect.height ?? Math.max(0, (rect.bottom ?? 0) - top);
  const right = rect.right ?? left + width;
  const bottom = rect.bottom ?? top + height;
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: left,
      y: top,
      left,
      top,
      right,
      bottom,
      width,
      height,
      toJSON: () => ({}),
    }),
  });
}

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  isMobileViewport = true;
  clientState.models!.value = defaultModels();
  clientState.recentModelIds!.value = [];
  menuDimensions = { modelWidth: 360, modelHeight: 305, permWidth: 390, permHeight: 180, ctxWidth: 268, ctxHeight: 210 };
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      let natural: number | null = null;
      if (this.classList.contains('model-dropdown')) natural = menuDimensions.modelWidth;
      else if (this.classList.contains('perm-dropdown')) natural = menuDimensions.permWidth;
      else if (this.classList.contains('ctx-card')) natural = menuDimensions.ctxWidth;
      if (natural !== null) {
        const cap = Number.parseFloat(this.style.maxWidth);
        return Number.isFinite(cap) ? Math.min(natural, cap) : natural;
      }
      return origOffsetWidth?.get ? origOffsetWidth.get.call(this) : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList.contains('model-dropdown')) return menuDimensions.modelHeight;
      if (this.classList.contains('perm-dropdown')) return menuDimensions.permHeight;
      if (this.classList.contains('ctx-card')) return menuDimensions.ctxHeight;
      return origOffsetHeight?.get ? origOffsetHeight.get.call(this) : 0;
    },
  });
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
    matches: query.includes('max-width') ? isMobileViewport : false,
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
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: originalUserAgent });
  document.querySelectorAll('body > .sheet-root').forEach((el) => el.remove());
  if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth);
  if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
  if (origClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth);
  else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  if (origScrollWidth) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', origScrollWidth);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
  Reflect.deleteProperty(window, 'visualViewport');
  vi.resetModules();
});

let composerInstance: { openModelMenu?: (targetSid?: string) => void } | undefined;

async function installFakeClientApi(): Promise<void> {
  const { initClientApi } = await import('../../../src/renderer/client/client/api');
  initClientApi(createFakeKimiWebApi());
  const { showOnlyWorkspace } = await import('../../../src/renderer/client/testing');
  showOnlyWorkspace('ws-1');
}

async function mountComposer(viewportWidth: number, viewportHeight: number): Promise<void> {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: viewportWidth });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: viewportHeight });
  await installFakeClientApi();
  const { modeStore } = await import('../../../src/renderer/client/stores');
  modeStore().thinking = 'max';
  const { default: Composer } = await import('../../../src/renderer/features/composer/Composer.vue');
  composerInstance = undefined;
  app = createApp({
    render: () => h(Composer, { ref: (el) => { composerInstance = el as typeof composerInstance; } }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  await nextTick();
}

async function mountComposerWithNativeMenu(): Promise<{
  dispatchModelAction: (action: ModelSelectMenuAction) => void;
  closeMenu: (reason?: string) => void;
  modelNativeCloseCount: () => number;
}> {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 820 });
  await installFakeClientApi();
  const [{ default: Composer }, { ComposerNativeMenuHostKey }] = await Promise.all([
    import('../../../src/renderer/features/composer/Composer.vue'),
    import('../../../src/renderer/features/composer/nativeMenus'),
  ]);
  let dispatchModelAction: (action: ModelSelectMenuAction) => void = () => {};
  let closeMenu: (reason?: string) => void = () => {};
  let modelCloseCount = 0;
  app = createApp({
    render: () => h(Composer, { ref: (el) => { composerInstance = el as typeof composerInstance; } }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(ComposerNativeMenuHostKey, {
    register: (options) => {
      const open = ref(false);
      if (options.modelMenu !== undefined) {
        dispatchModelAction = (action) => options.onModelAction?.(action);
        closeMenu = (reason = 'blur') => {
          open.value = false;
          options.onClose?.({ reason });
        };
      }
      return {
        available: true,
        open,
        toggle: () => { open.value = !open.value; },
        close: () => {
          if (!open.value) return;
          if (options.modelMenu !== undefined) modelCloseCount += 1;
          open.value = false;
        },
        refresh: () => {},
      };
    },
  });
  app.mount(host);
  await nextTick();
  return {
    dispatchModelAction: (action) => dispatchModelAction(action),
    closeMenu: (reason?: string) => closeMenu(reason),
    modelNativeCloseCount: () => modelCloseCount,
  };
}

function mockUncrushedToolbar(): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 200 });
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, value: 100 });
  const toolbar = host.querySelector<HTMLElement>('.toolbar');
  if (toolbar) mockRect(toolbar, { left: 0, right: 1000, width: 1000, top: 0, bottom: 44, height: 44 });
}

describe('Composer model pill retirement', () => {
  it('marks the current model with a muted indicator while its provider retires it and clears once the catalog drops the upgrade', async () => {
    isMobileViewport = false;
    const [astra, sol] = defaultModels();
    clientState.models!.value = [astra!, { ...sol!, upgrade: { model: astra!.id, retirementAt: '2026-12-22T16:00:00Z' } }];
    await mountComposer(1200, 820);
    expect(host.querySelector('.model-pill .mp-retiring')).not.toBeNull();

    clientState.models!.value = [astra!, sol!];
    await nextTick();
    expect(host.querySelector('.model-pill .mp-retiring')).toBeNull();
  });
});

describe('Composer context ring', () => {
  it('opens the context card on mouse hover without a tooltip and keeps it open across the card gap', async () => {
    isMobileViewport = false;
    await mountComposer(1200, 820);

    vi.useFakeTimers();
    try {
      const ring = host.querySelector<HTMLButtonElement>('.ctx-trigger')!;
      expect(ring.closest('.ui-tip')).toBeNull();

      const mouseEvent = (type: string) => {
        const event = new Event(type, { bubbles: true });
        Object.defineProperty(event, 'pointerType', { value: 'mouse' });
        return event;
      };

      ring.dispatchEvent(mouseEvent('pointerenter'));
      await nextTick();
      const card = host.querySelector<HTMLElement>('.ctx-card')!;
      expect(card).not.toBeNull();
      expect(card.querySelector('.ctx-card-usage')?.textContent).toBe('已用 30% · 共 256k');
      expect(document.querySelector('[role="tooltip"]')).toBeNull();

      ring.dispatchEvent(mouseEvent('pointerleave'));
      await vi.advanceTimersByTimeAsync(80);
      card.dispatchEvent(mouseEvent('pointerenter'));
      await vi.advanceTimersByTimeAsync(150);
      expect(host.querySelector('.ctx-card')).not.toBeNull();

      card.dispatchEvent(mouseEvent('pointerleave'));
      await vi.advanceTimersByTimeAsync(160);
      await nextTick();
      expect(ring.getAttribute('aria-expanded')).toBe('false');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays closed when the ring appears under a resting mouse, and opens once the mouse comes back to it', async () => {
    isMobileViewport = false;
    await mountComposer(1200, 820);
    const ring = host.querySelector<HTMLButtonElement>('.ctx-trigger')!;
    const mouse = (target: EventTarget, type: string, clientX: number) => {
      const event = new Event(type, { bubbles: type === 'pointermove' });
      Object.defineProperties(event, { pointerType: { value: 'mouse' }, clientX: { value: clientX }, clientY: { value: 500 } });
      target.dispatchEvent(event);
    };

    mouse(document.body, 'pointermove', 300);
    mouse(ring, 'pointerenter', 300);
    await nextTick();
    expect(host.querySelector('.ctx-card')).toBeNull();
    expect(ring.getAttribute('aria-expanded')).toBe('false');

    mouse(ring, 'pointermove', 302);
    mouse(ring, 'pointerleave', 330);
    mouse(document.body, 'pointermove', 330);
    mouse(ring, 'pointerenter', 302);
    await nextTick();
    expect(host.querySelector('.ctx-card')).not.toBeNull();
  });

  it('opens the card on a click while the mouse rests where the ring appeared', async () => {
    isMobileViewport = false;
    await mountComposer(1200, 820);
    const ring = host.querySelector<HTMLButtonElement>('.ctx-trigger')!;
    for (const [target, type] of [[document.body, 'pointermove'], [ring, 'pointerenter']] as const) {
      const event = new Event(type, { bubbles: type === 'pointermove' });
      Object.defineProperties(event, { pointerType: { value: 'mouse' }, clientX: { value: 300 }, clientY: { value: 500 } });
      target.dispatchEvent(event);
    }
    ring.click();
    await nextTick();
    expect(ring.getAttribute('aria-expanded')).toBe('true');
    ring.click();
    await nextTick();
    expect(ring.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the card with Escape while focus stays on the ring', async () => {
    isMobileViewport = false;
    await mountComposer(1200, 820);

    const ring = host.querySelector<HTMLButtonElement>('.ctx-group')!;
    ring.click();
    await nextTick();
    expect(ring.getAttribute('aria-expanded')).toBe('true');

    ring.focus();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    ring.dispatchEvent(escape);
    await nextTick();
    expect(escape.defaultPrevented).toBe(true);
    expect(ring.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(ring);
  });
});

describe('Composer recent model menu', () => {
  beforeEach(() => {
    isMobileViewport = false;
    clientState.activeSessionId!.value = 'sess-1';
    clientState.status!.value = {
      connected: true,
      model: 'GPT-6.1 Sol',
      modelId: 'gpt-6.1-sol',
      permission: 'yolo',
      ctxUsed: 76200,
      ctxMax: 262144,
    };
    clientState.selectModel.mockClear();
    clientState.setSessionModel.mockClear();
    clientState.setThinking.mockClear();
    clientState.saveModelSelection.mockClear();
    clientState.refreshAllProviders.mockReset();
    clientState.refreshAllProviders.mockResolvedValue(undefined);
  });

  it('refreshes providers on every open without blocking and updates the open menu with refreshed models', async () => {
    await mountComposer(1200, 820);
    let resolveRefresh!: () => void;
    clientState.refreshAllProviders.mockImplementation(
      () => new Promise<void>((resolve) => { resolveRefresh = resolve; }),
    );

    const modelPill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    modelPill.click();
    await nextTick();
    await nextTick();

    expect(clientState.refreshAllProviders).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.model-dropdown')).not.toBeNull();
    const providerRows = (): string[] =>
      [...host.querySelectorAll<HTMLElement>('.mqm-provider-scroll .mqm-row .mqm-name')].map(
        (el) => el.textContent?.trim() ?? '',
      );
    expect(providerRows()).toEqual(['GPT-6.1 Sol', 'GPT-6 Astra']);

    host.querySelectorAll<HTMLElement>('.mqm-provider-scroll .mqm-row')[1]?.click();
    await nextTick();

    clientState.models!.value = [
      ...clientState.models!.value,
      {
        id: 'gpt-6.2-nova',
        provider: 'openai',
        model: 'gpt-6.2-nova',
        displayName: 'GPT-6.2 Nova',
        maxContextSize: 262144,
        capabilities: ['thinking'],
        supportEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'high',
      },
    ];
    resolveRefresh();
    await nextTick();
    await nextTick();

    expect(providerRows()).toEqual(['GPT-6.1 Sol', 'GPT-6 Astra', 'GPT-6.2 Nova']);
    expect(
      host.querySelectorAll<HTMLElement>('.mqm-provider-scroll .mqm-row')[1]?.getAttribute('aria-checked'),
    ).toBe('true');

    modelPill.click();
    await nextTick();
    expect(clientState.refreshAllProviders).toHaveBeenCalledTimes(1);

    clientState.refreshAllProviders.mockResolvedValue(undefined);
    modelPill.click();
    await nextTick();
    expect(clientState.refreshAllProviders).toHaveBeenCalledTimes(2);
  });

  it('falls back to the anchor model without committing when refresh removes the staged model', async () => {
    await mountComposer(1200, 820);
    let resolveRefresh!: () => void;
    clientState.refreshAllProviders.mockImplementation(
      () => new Promise<void>((resolve) => { resolveRefresh = resolve; }),
    );

    host.querySelector<HTMLButtonElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();

    host.querySelectorAll<HTMLElement>('.mqm-provider-scroll .mqm-row')[1]?.click();
    await nextTick();
    host.querySelector<HTMLElement>('[data-row-key="action:effort"]')!.click();
    await nextTick();
    [...host.querySelectorAll<HTMLElement>('.mqm-flyout .mqm-row')]
      .find((row) => row.textContent?.trim() === 'Low')!
      .click();
    await nextTick();

    clientState.models!.value = clientState.models!.value.filter((m) => m.id !== 'gpt-6-astra');
    resolveRefresh();
    await nextTick();
    await nextTick();

    const checked = [...host.querySelectorAll<HTMLElement>('.mqm-provider-scroll .mqm-row')].filter(
      (row) => row.getAttribute('aria-checked') === 'true',
    );
    expect(checked.map((row) => row.querySelector('.mqm-name')?.textContent?.trim())).toEqual(['GPT-6.1 Sol']);

    document.body.click();
    await nextTick();
    await nextTick();

    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();
  });

  it('clears the staged model without committing when refresh removes it and the anchor model is unavailable', async () => {
    await mountComposer(1200, 820);
    const { sessionsStore } = await import('../../../src/renderer/client/stores');
    sessionsStore().sessions = [
      { id: 'sess-1', model: 'gpt-6.1-sol', cwd: '/project' },
      { id: 'sess-bg', model: 'missing/model', cwd: '/project' },
    ] as ReturnType<typeof sessionsStore>['sessions'];
    let resolveRefresh!: () => void;
    clientState.refreshAllProviders.mockImplementation(
      () => new Promise<void>((resolve) => { resolveRefresh = resolve; }),
    );

    composerInstance?.openModelMenu?.('sess-bg');
    await nextTick();
    await nextTick();

    [...host.querySelectorAll<HTMLElement>('.mqm-provider-scroll .mqm-row')]
      .find((row) => row.querySelector('.mqm-name')?.textContent?.trim() === 'GPT-6 Astra')!
      .click();
    await nextTick();

    clientState.models!.value = clientState.models!.value.filter((m) => m.id !== 'gpt-6-astra');
    resolveRefresh();
    await nextTick();
    await nextTick();

    document.body.click();
    await nextTick();
    await nextTick();

    expect(clientState.setSessionModel).not.toHaveBeenCalled();
    expect(clientState.selectModel).not.toHaveBeenCalled();
  });

  it('drops a staged effort that refreshed model metadata no longer supports', async () => {
    await mountComposer(1200, 820);
    let resolveRefresh!: () => void;
    clientState.refreshAllProviders.mockImplementation(
      () => new Promise<void>((resolve) => { resolveRefresh = resolve; }),
    );

    host.querySelector<HTMLButtonElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();

    host.querySelector<HTMLElement>('[data-row-key="action:effort"]')!.click();
    await nextTick();
    [...host.querySelectorAll<HTMLElement>('.mqm-flyout .mqm-row')]
      .find((row) => row.textContent?.trim() === 'Low')!
      .click();
    await nextTick();
    expect(host.querySelector('[data-row-key="action:effort"] .mqm-action-value')?.textContent?.trim()).toBe('Low');

    clientState.models!.value = clientState.models!.value.map((m) =>
      m.id === 'gpt-6.1-sol' ? { ...m, supportEfforts: ['high', 'max'], defaultEffort: 'max' } : m,
    );
    resolveRefresh();
    await nextTick();
    await nextTick();

    expect(host.querySelector('[data-row-key="action:effort"] .mqm-action-value')?.textContent?.trim()).not.toBe('Low');

    document.body.click();
    await nextTick();
    await nextTick();

    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();
  });

  it('ignores delayed native menu actions for models and efforts removed by refresh', async () => {
    const nativeMenu = await mountComposerWithNativeMenu();
    let resolveRefresh!: () => void;
    clientState.refreshAllProviders.mockImplementation(
      () => new Promise<void>((resolve) => { resolveRefresh = resolve; }),
    );

    host.querySelector<HTMLButtonElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();

    clientState.models!.value = clientState.models!.value
      .filter((m) => m.id !== 'gpt-6-astra')
      .map((m) => (m.id === 'gpt-6.1-sol' ? { ...m, supportEfforts: ['high', 'max'] } : m));
    resolveRefresh();
    await nextTick();
    await nextTick();

    nativeMenu.dispatchModelAction({ type: 'select-model', modelId: 'gpt-6-astra' });
    nativeMenu.dispatchModelAction({ type: 'select-model', modelId: 'gpt-6.1-sol', effort: 'low' });
    nativeMenu.dispatchModelAction({ type: 'select-effort', effort: 'low' });
    nativeMenu.dispatchModelAction({ type: 'select-provider', providerId: 'removed-provider' });
    nativeMenu.closeMenu();
    await nextTick();
    await nextTick();

    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();
  });

  it('stages model and effort clicks without applying them, freezes row order, and commits on outside click', async () => {
    await mountComposer(1200, 820);

    const modelPill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    modelPill.click();
    await nextTick();
    await nextTick();

    const labels = [...host.querySelectorAll<HTMLElement>('.mqm-body > .mqm-label')].map(
      (section) => section.textContent?.trim(),
    );
    const rows = [...host.querySelectorAll<HTMLElement>('.mqm-recent-scroll .mqm-row, .mqm-provider-scroll .mqm-row')];
    const names = rows.map((row) => row.querySelector('.mqm-name')?.textContent?.trim());

    expect(labels).toEqual(['最近使用', 'openai']);
    expect(names).toEqual(['GPT-6.1 Sol', 'GPT-6.1 Sol', 'GPT-6 Astra']);
    expect(rows[0]?.querySelector('.mqm-provider')?.textContent?.trim()).toBe('openai');
    expect(rows.filter((row) => row.getAttribute('aria-checked') === 'true')).toHaveLength(2);

    rows[2]?.click();
    await nextTick();
    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();
    expect(clientState.status!.value?.modelId).toBe('gpt-6.1-sol');

    const reorderedRows = [...host.querySelectorAll<HTMLElement>('.mqm-recent-scroll .mqm-row, .mqm-provider-scroll .mqm-row')];
    expect(
      reorderedRows.map((row) => row.querySelector('.mqm-name')?.textContent?.trim()),
    ).toEqual(['GPT-6.1 Sol', 'GPT-6.1 Sol', 'GPT-6 Astra']);
    expect(reorderedRows[2]?.getAttribute('aria-checked')).toBe('true');
    expect(host.querySelector('.model-dropdown')).not.toBeNull();

    host.querySelector<HTMLElement>('[data-row-key="action:effort"]')!.click();
    await nextTick();
    const lowOption = [...host.querySelectorAll<HTMLElement>('.mqm-flyout .mqm-row')].find(
      (row) => row.textContent?.trim() === 'Low',
    )!;
    lowOption.click();
    await nextTick();
    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();
    expect(host.querySelector('[data-row-key="action:effort"] .mqm-action-value')?.textContent?.trim()).toBe('Low');

    document.body.click();
    await nextTick();
    await vi.waitFor(() => expect(clientState.selectModel).toHaveBeenCalledWith('gpt-6-astra'));
    expect(clientState.setThinking).toHaveBeenCalledWith('low');
    await vi.waitFor(() => expect(clientState.saveModelSelection).toHaveBeenCalledWith('gpt-6-astra'));
    expect(host.querySelector('.model-dropdown')?.classList.contains('ui-menu-pop-leave-active')).toBe(true);
  });

  it.each([
    { mobile: false, width: 1200, height: 820 },
    { mobile: true, width: 360, height: 740 },
    { mobile: true, width: 951, height: 669 },
  ])('restores the last effort only from the recent row at $width × $height', async ({ mobile, width, height }) => {
    isMobileViewport = mobile;
    if (mobile) stubMobileUa();
    await mountComposer(width, height);
    const { modelsStore } = await import('../../../src/renderer/client/stores');
    const { useModelProvider } = await vi.importActual<typeof import('../../../src/renderer/client/composables/useModelProvider')>(
      '../../../src/renderer/client/composables/useModelProvider',
    );
    const provider = useModelProvider();
    const model = clientState.models!.value[0]!;
    modelsStore().setModels(clientState.models!.value);
    await provider.setModel(model.id);
    provider.setThinking('low');
    await provider.setModel(clientState.status!.value!.modelId);
    clientState.recentModelIds!.value = provider.recentModelIds.value;

    host.querySelector<HTMLButtonElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();
    const pick = async (section: 'recent' | 'provider') => {
      document.querySelector<HTMLElement>(`[data-row-key="${section}:${model.id}"]`)!.click();
      await nextTick();
      return document.querySelector('[data-row-key="action:effort"] [class$="-action-value"]')?.textContent?.trim();
    };
    expect(await pick('recent')).toBe('Low');
    expect(await pick('provider')).toBe('High');
    expect(await pick('recent')).toBe('Low');

    if (mobile) document.querySelector<HTMLElement>('.sheet-scrim')!.click();
    else document.body.click();
    await vi.waitFor(() => expect(clientState.setThinking).toHaveBeenCalledWith('low'));
    expect(clientState.status!.value?.modelId).toBe(model.id);
  });

  it('saves the current model and effort as the default when only the effort is picked', async () => {
    await mountComposer(1200, 820);

    host.querySelector<HTMLButtonElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();
    host.querySelector<HTMLElement>('[data-row-key="action:effort"]')!.click();
    await nextTick();
    [...host.querySelectorAll<HTMLElement>('.mqm-flyout .mqm-row')].find((row) => row.textContent?.trim() === 'Low')!.click();
    await nextTick();

    document.body.click();
    await nextTick();
    await vi.waitFor(() => expect(clientState.saveModelSelection).toHaveBeenCalledWith('gpt-6.1-sol'));
    expect(clientState.setThinking).toHaveBeenCalledWith('low');
    expect(clientState.selectModel).not.toHaveBeenCalled();
  });

  it('does not save a default when the menu closes without a pick', async () => {
    await mountComposer(1200, 820);

    host.querySelector<HTMLButtonElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();
    expect(host.querySelector('.model-dropdown')).not.toBeNull();

    document.body.click();
    await nextTick();
    await nextTick();

    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.saveModelSelection).not.toHaveBeenCalled();
  });

  it('discards staged changes when dismissed with Escape', async () => {
    await mountComposer(1200, 820);

    host.querySelector<HTMLButtonElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();

    const rows = [...host.querySelectorAll<HTMLElement>('.mqm-recent-scroll .mqm-row, .mqm-provider-scroll .mqm-row')];
    rows[2]?.click();
    await nextTick();
    expect(rows[2]?.getAttribute('aria-checked')).toBe('true');

    host.querySelector<HTMLElement>('.mqm')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();

    expect(host.querySelector('.model-dropdown')?.classList.contains('ui-menu-pop-leave-active')).toBe(true);
    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();
    expect(clientState.saveModelSelection).not.toHaveBeenCalled();
    expect(clientState.status!.value?.modelId).toBe('gpt-6.1-sol');
  });

  it('does not apply staged changes after switching to another session', async () => {
    await mountComposer(1200, 820);

    host.querySelector<HTMLButtonElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();

    host.querySelectorAll<HTMLElement>('.mqm-recent-scroll .mqm-row, .mqm-provider-scroll .mqm-row')[2]?.click();
    await nextTick();

    clientState.activeSessionId!.value = 'sess-2';
    await nextTick();
    await nextTick();

    expect(host.querySelector('.model-dropdown')?.classList.contains('ui-menu-pop-leave-active')).toBe(true);
    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();
  });

  it('repairs a background session model on blur without switching the active session', async () => {
    await mountComposer(1200, 820);
    const { sessionsStore } = await import('../../../src/renderer/client/stores');
    sessionsStore().sessions = [
      { id: 'sess-1', model: 'gpt-6.1-sol', cwd: '/project' },
      { id: 'sess-bg', model: 'missing/model', cwd: '/project' },
    ] as ReturnType<typeof sessionsStore>['sessions'];

    composerInstance?.openModelMenu?.('sess-bg');
    await nextTick();
    await nextTick();

    expect(clientState.activeSessionId!.value).toBe('sess-1');
    const providerRows = [...host.querySelectorAll<HTMLElement>('.mqm-provider-scroll .mqm-row')];
    providerRows[0]!.click();
    await nextTick();
    expect(clientState.setSessionModel).not.toHaveBeenCalled();
    expect(clientState.selectModel).not.toHaveBeenCalled();

    document.body.click();
    await nextTick();
    expect(clientState.activeSessionId!.value).toBe('sess-1');
    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setSessionModel).toHaveBeenCalledWith('sess-bg', 'gpt-6-astra', 'high');
  });

  it('keeps an open native model menu open on host window resize events', async () => {
    const nativeMenu = await mountComposerWithNativeMenu();
    mockUncrushedToolbar();

    const modelPill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    modelPill.click();
    await nextTick();
    await nextTick();
    expect(modelPill.getAttribute('aria-expanded')).toBe('true');

    const closesBeforeResize = nativeMenu.modelNativeCloseCount();
    window.dispatchEvent(new Event('resize'));
    await nextTick();
    await nextTick();

    expect(nativeMenu.modelNativeCloseCount()).toBe(closesBeforeResize);
    expect(modelPill.getAttribute('aria-expanded')).toBe('true');
  });

  it('commits a staged native model selection when reopened before the close acknowledgement arrives', async () => {
    const nativeMenu = await mountComposerWithNativeMenu();
    mockUncrushedToolbar();

    const modelPill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    modelPill.click();
    await nextTick();
    await nextTick();

    nativeMenu.dispatchModelAction({ type: 'select-model', modelId: 'gpt-6-astra', effort: 'low' });
    await nextTick();

    modelPill.click();
    await nextTick();
    expect(modelPill.getAttribute('aria-expanded')).toBe('false');

    modelPill.click();
    await nextTick();
    await nextTick();
    expect(modelPill.getAttribute('aria-expanded')).toBe('true');

    await vi.waitFor(() => expect(clientState.selectModel).toHaveBeenCalledWith('gpt-6-astra'));
    expect(clientState.selectModel).toHaveBeenCalledTimes(1);
    expect(clientState.setThinking).toHaveBeenCalledWith('low');
  });

  it('previews staged model and effort on the outer pill until the native menu closes', async () => {
    const nativeMenu = await mountComposerWithNativeMenu();
    mockUncrushedToolbar();

    const modelPill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    expect(modelPill.querySelector('.mp-name')?.textContent).toBe('GPT-6.1 Sol');
    expect(modelPill.querySelector('.think-suffix')?.textContent).toBe(' · Max');

    modelPill.click();
    await nextTick();
    await nextTick();

    nativeMenu.dispatchModelAction({ type: 'select-model', modelId: 'gpt-6-astra' });
    await nextTick();
    await nextTick();

    expect(modelPill.querySelector('.mp-name')?.textContent).toBe('GPT-6 Astra');
    expect(modelPill.querySelector('.think-suffix')?.textContent).toBe(' · High');
    expect(clientState.status!.value?.modelId).toBe('gpt-6.1-sol');
    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();

    nativeMenu.dispatchModelAction({ type: 'select-effort', effort: 'low' });
    await nextTick();
    await nextTick();

    expect(modelPill.querySelector('.mp-name')?.textContent).toBe('GPT-6 Astra');
    expect(modelPill.querySelector('.think-suffix')?.textContent).toBe(' · Low');
    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();

    nativeMenu.closeMenu('dismiss');
    await nextTick();

    await vi.waitFor(() => expect(clientState.selectModel).toHaveBeenCalledWith('gpt-6-astra'));
    expect(clientState.setThinking).toHaveBeenCalledWith('low');
  });

  it('reverts the outer pill preview without applying when the native menu is dismissed with Escape', async () => {
    const nativeMenu = await mountComposerWithNativeMenu();
    mockUncrushedToolbar();

    const modelPill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    modelPill.click();
    await nextTick();
    await nextTick();

    nativeMenu.dispatchModelAction({ type: 'select-model', modelId: 'gpt-6-astra', effort: 'low' });
    await nextTick();
    await nextTick();

    expect(modelPill.querySelector('.mp-name')?.textContent).toBe('GPT-6 Astra');
    expect(modelPill.querySelector('.think-suffix')?.textContent).toBe(' · Low');

    nativeMenu.closeMenu('escape');
    await nextTick();
    await nextTick();

    expect(modelPill.querySelector('.mp-name')?.textContent).toBe('GPT-6.1 Sol');
    expect(modelPill.querySelector('.think-suffix')?.textContent).toBe(' · Max');
    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();

    modelPill.click();
    await nextTick();
    await nextTick();
    expect(modelPill.getAttribute('aria-expanded')).toBe('true');
    expect(clientState.selectModel).not.toHaveBeenCalled();
  });

  it('updates the collapsed pill label during preview and restores it when dismissed', async () => {
    const nativeMenu = await mountComposerWithNativeMenu();
    const toolbar = host.querySelector<HTMLElement>('.toolbar')!;
    mockRect(toolbar, { left: 0, right: 300, width: 300, top: 0, bottom: 44, height: 44 });

    const modelPill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    modelPill.click();
    await nextTick();
    await nextTick();

    nativeMenu.dispatchModelAction({ type: 'select-model', modelId: 'gpt-6-astra' });

    await vi.waitFor(() => expect(modelPill.classList.contains('icon-only')).toBe(true));
    expect(modelPill.getAttribute('aria-label')).toBe('GPT-6 Astra · High');
    expect(clientState.selectModel).not.toHaveBeenCalled();

    nativeMenu.closeMenu('escape');

    await vi.waitFor(() => expect(modelPill.getAttribute('aria-label')).toBe('GPT-6.1 Sol · Max'));
    expect(clientState.selectModel).not.toHaveBeenCalled();
  });

  it('does not preview a background session selection on the active session pill', async () => {
    await mountComposer(1200, 820);
    mockUncrushedToolbar();
    const { sessionsStore } = await import('../../../src/renderer/client/stores');
    sessionsStore().sessions = [
      { id: 'sess-1', model: 'gpt-6.1-sol', cwd: '/project' },
      { id: 'sess-bg', model: 'missing/model', cwd: '/project' },
    ] as ReturnType<typeof sessionsStore>['sessions'];

    composerInstance?.openModelMenu?.('sess-bg');
    await nextTick();
    await nextTick();

    const modelPill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    host.querySelectorAll<HTMLElement>('.mqm-provider-scroll .mqm-row')[0]?.click();
    await nextTick();
    await nextTick();

    expect(modelPill.querySelector('.mp-name')?.textContent).toBe('GPT-6.1 Sol');
    expect(modelPill.querySelector('.think-suffix')?.textContent).toBe(' · Max');

    document.body.click();
    await nextTick();
    await nextTick();

    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setSessionModel).toHaveBeenCalledWith('sess-bg', 'gpt-6-astra', 'high');
    expect(modelPill.querySelector('.mp-name')?.textContent).toBe('GPT-6.1 Sol');
  });
});

describe('Composer toolbar popup viewport clamping', () => {
  beforeEach(() => {
    clientState.activeSessionId!.value = 'sess-1';
    clientState.status!.value = {
      connected: true,
      model: 'GPT-6.1 Sol',
      modelId: 'gpt-6.1-sol',
      permission: 'yolo',
      ctxUsed: 76200,
      ctxMax: 262144,
    };
    clientState.selectModel.mockClear();
    clientState.setSessionModel.mockClear();
    clientState.setThinking.mockClear();
  });

  it('opens the model bottom sheet with top search on mobile viewports instead of the anchored dropdown', async () => {
    isMobileViewport = true;
    stubMobileUa();
    await mountComposer(360, 740);

    const modelPill = host.querySelector<HTMLElement>('.model-pill')!;
    expect(modelPill.getAttribute('aria-haspopup')).toBe('dialog');
    modelPill.click();
    await nextTick();
    await nextTick();

    expect(host.querySelector('.model-dropdown')).toBeNull();
    expect(document.querySelector('body > .sheet-root')).not.toBeNull();
    expect(document.querySelector('.sheet-root .sheet-title')?.textContent).toBe('切换模型');
    const searchWrap = document.querySelector('.mqs-search-wrap');
    const list = document.querySelector('.mqs-list');
    expect(searchWrap?.compareDocumentPosition(list!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('keeps the model dropdown aligned to the model pill right edge and capped at 480px on wide viewports', async () => {
    isMobileViewport = false;
    await mountComposer(1200, 820);

    const toolbar = host.querySelector<HTMLElement>('.toolbar')!;
    const modelPill = host.querySelector<HTMLElement>('.model-pill')!;
    expect(modelPill.getAttribute('aria-haspopup')).toBe('menu');
    mockRect(toolbar, { left: 368, right: 1094, width: 726, top: 761, bottom: 805, height: 44 });
    mockRect(modelPill, { left: 857, right: 1014, width: 157, top: 765, bottom: 797, height: 32 });

    modelPill.click();
    await nextTick();
    await nextTick();
    await nextTick();

    const menu = host.querySelector<HTMLElement>('.model-dropdown')!;
    expect(menu.style.right).toBe('80px');
    expect(menu.style.maxHeight).toBe('480px');
  });

  it('clamps the permission dropdown inside a narrow mobile toolbar, flips downward when needed, and closes on resize', async () => {
    isMobileViewport = true;
    menuDimensions = { modelWidth: 360, modelHeight: 305, permWidth: 390, permHeight: 180, ctxWidth: 268, ctxHeight: 210 };
    await mountComposer(360, 740);

    const toolbar = host.querySelector<HTMLElement>('.toolbar')!;
    const permPill = host.querySelector<HTMLElement>('.perm-pill')!;
    mockRect(toolbar, { left: 13, right: 347, width: 334, top: 40, bottom: 96, height: 56 });
    mockRect(permPill, { left: 61, right: 105, width: 44, top: 44, bottom: 88, height: 44 });

    permPill.click();
    await nextTick();
    await nextTick();
    await nextTick();

    const menu = host.querySelector<HTMLElement>('.perm-dropdown')!;
    expect(menu.style.maxWidth).toBe('334px');
    expect(menu.style.left).toBe('0px');
    expect(menu.classList.contains('flip-down')).toBe(true);
    expect(menu.style.maxHeight).toBe('632px');

    window.dispatchEvent(new Event('resize'));
    await nextTick();
    expect(permPill.classList.contains('open')).toBe(false);
    expect(menu.classList.contains('ui-menu-pop-leave-active')).toBe(true);
  });

  it('keeps the mobile model sheet open when the software keyboard resizes visualViewport and commits on scrim tap', async () => {
    isMobileViewport = true;
    stubMobileUa();
    clientState.selectModel.mockClear();
    clientState.setThinking.mockClear();
    let onVisualResize: (() => void) | undefined;
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        offsetLeft: 0,
        offsetTop: 0,
        width: 360,
        height: 740,
        addEventListener: (type: string, fn: () => void) => { if (type === 'resize') onVisualResize = fn; },
        removeEventListener: vi.fn(),
      },
    });
    await mountComposer(360, 740);

    host.querySelector<HTMLElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();

    document.querySelector<HTMLElement>('[data-row-key="provider:gpt-6-astra"]')!.click();
    await nextTick();
    expect(clientState.selectModel).not.toHaveBeenCalled();

    onVisualResize?.();
    window.dispatchEvent(new Event('resize'));
    await nextTick();
    expect(document.querySelector('.sheet-root')).not.toBeNull();
    expect(clientState.selectModel).not.toHaveBeenCalled();

    document.querySelector<HTMLElement>('.sheet-scrim')!.click();
    await nextTick();
    await vi.waitFor(() => expect(clientState.selectModel).toHaveBeenCalledWith('gpt-6-astra'));
  });

  it('discards staged mobile sheet selections on Escape while focus remains on the model pill', async () => {
    isMobileViewport = true;
    stubMobileUa();
    await mountComposer(390, 844);

    const pill = host.querySelector<HTMLButtonElement>('.model-pill')!;
    pill.click();
    await nextTick();
    await nextTick();

    document.querySelector<HTMLElement>('[data-row-key="provider:gpt-6-astra"]')!.click();
    await nextTick();
    pill.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();

    expect(clientState.selectModel).not.toHaveBeenCalled();
    expect(clientState.setThinking).not.toHaveBeenCalled();
    expect(pill.getAttribute('aria-expanded')).toBe('false');
  });

  it('commits staged mobile sheet selections when the viewport widens past the mobile breakpoint', async () => {
    isMobileViewport = true;
    clientState.selectModel.mockClear();
    const mediaListeners: ((event: { matches: boolean }) => void)[] = [];
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width') ? isMobileViewport : false,
      media: query,
      addEventListener: (type: string, fn: (event: { matches: boolean }) => void) => { if (type === 'change') mediaListeners.push(fn); },
      removeEventListener: vi.fn(),
    }));
    await mountComposer(390, 844);

    host.querySelector<HTMLElement>('.model-pill')!.click();
    await nextTick();
    await nextTick();
    document.querySelector<HTMLElement>('[data-row-key="provider:gpt-6-astra"]')!.click();
    await nextTick();
    expect(clientState.selectModel).not.toHaveBeenCalled();

    isMobileViewport = false;
    for (const fn of mediaListeners) fn({ matches: false });
    await nextTick();
    window.dispatchEvent(new Event('resize'));
    await nextTick();
    await vi.waitFor(() => expect(clientState.selectModel).toHaveBeenCalledWith('gpt-6-astra'));
  });

  it('centers the context ring card above the ring and clamps it within toolbar bounds', async () => {
    isMobileViewport = false;
    await mountComposer(1200, 820);

    const toolbar = host.querySelector<HTMLElement>('.toolbar')!;
    const ctxBtn = host.querySelector<HTMLElement>('.ctx-group')!;
    mockRect(toolbar, { left: 368, right: 1094, width: 726, top: 761, bottom: 805, height: 44 });
    mockRect(ctxBtn, { left: 820, right: 852, width: 32, top: 765, bottom: 797, height: 32 });

    ctxBtn.click();
    await nextTick();
    await nextTick();
    await nextTick();

    let card = host.querySelector<HTMLElement>('.ctx-card')!;
    expect(card.style.left).toBe('334px');
    expect(card.style.right).toBe('auto');

    ctxBtn.click();
    await nextTick();

    mockRect(ctxBtn, { left: 1054, right: 1086, width: 32, top: 765, bottom: 797, height: 32 });
    ctxBtn.click();
    await nextTick();
    await nextTick();
    await nextTick();

    card = host.querySelector<HTMLElement>('.ctx-card')!;
    expect(card.style.left).toBe('458px');
    expect(card.style.right).toBe('auto');
  });
});
