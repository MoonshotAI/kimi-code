// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../../../src/renderer/core/api';
import type { ModelSelectMenuAction, ModelSelectMenuPayload } from '../../../src/renderer/core/modelSelectMenu';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import ModelSelectMenu from '../../../src/renderer/features/composer/ModelSelectMenu.vue';

const kimiModels: AppModel[] = [
  { id: 'kimi/k2.5', provider: 'managed:kimi-code', model: 'k2.5', displayName: 'Kimi K2.5', maxContextSize: 262144, capabilities: ['thinking', 'tool_use', 'image_in'], supportEfforts: ['low', 'high'], defaultEffort: 'high' },
  { id: 'kimi/turbo', provider: 'managed:kimi-code', model: 'turbo', displayName: 'Kimi K2 Turbo', maxContextSize: 262144, capabilities: ['tool_use'] },
  { id: 'kimi/thinking', provider: 'managed:kimi-code', model: 'thinking', displayName: 'Kimi K2 Thinking', maxContextSize: 262144, capabilities: ['always_thinking', 'tool_use'] },
];

const otherModels: AppModel[] = [
  { id: 'openrouter/sonnet', provider: 'openrouter', model: 'sonnet', displayName: 'Claude Sonnet 4.5', maxContextSize: 200 * 1024, capabilities: ['thinking', 'tool_use', 'image_in'], supportEfforts: ['low', 'medium', 'high'] },
  { id: 'openrouter/gpt', provider: 'openrouter', model: 'gpt', displayName: 'GPT-5.1', maxContextSize: 400 * 1024, capabilities: ['thinking', 'tool_use'], supportEfforts: ['low', 'high'] },
  { id: 'openrouter/haiku', provider: 'openrouter', model: 'haiku', displayName: 'Claude 3.5 Haiku', maxContextSize: 200 * 1024, capabilities: ['tool_use'] },
];

let app: App | undefined;
let host: HTMLDivElement;
let actions: ModelSelectMenuAction[];
let dismissed = 0;
let menuProps: { state: ModelSelectMenuPayload; maxHeight: number };

function initialState(overrides: Partial<ModelSelectMenuPayload> = {}): ModelSelectMenuPayload {
  return {
    models: [...kimiModels, ...otherModels],
    recentModels: [kimiModels[0]!, otherModels[0]!, otherModels[1]!],
    providerModels: kimiModels,
    providers: [
      { id: 'managed:kimi-code', label: 'Kimi 订阅' },
      { id: 'openrouter', label: 'openrouter' },
    ],
    activeProvider: 'managed:kimi-code',
    activeProviderLabel: 'Kimi 订阅',
    currentModelId: 'kimi/k2.5',
    currentEffort: 'high',
    ...overrides,
  };
}

function mountMenu(state: ModelSelectMenuPayload, maxHeight = 480): void {
  const props = reactive({ state, maxHeight });
  menuProps = props;
  app = createApp({
    render: () =>
      h(ModelSelectMenu, {
        payload: props.state,
        maxHeight: props.maxHeight,
        onAction: (action: ModelSelectMenuAction) => actions.push(action),
        onDismiss: () => { dismissed += 1; },
      }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
}

function rows(selector = '.mqm .mqm-scroll .mqm-row, .mqm > .mqm-actions .mqm-row'): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(selector)];
}

beforeEach(() => {
  vi.useFakeTimers();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  actions = [];
  dismissed = 0;
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('ModelSelectMenu states', () => {
  it('renders recent models as two-line rows and repeats the current provider group as single-line rows', () => {
    mountMenu(initialState());
    const labels = [...host.querySelectorAll('.mqm-body > .mqm-label')].map((el) => el.textContent?.trim());
    expect(labels).toEqual(['最近使用', 'Kimi 订阅']);
    const recentRows = rows('.mqm-recent-scroll .mqm-row');
    expect(recentRows).toHaveLength(3);
    expect(recentRows.every((row) => row.classList.contains('mqm-row--two-line'))).toBe(true);
    expect(recentRows[0]?.querySelector('.mqm-two-line-text > .mqm-name')?.textContent).toBe('Kimi K2.5');
    expect(recentRows[0]?.querySelector('.mqm-two-line-text > .mqm-provider')?.textContent).toBe('Kimi 订阅');
    expect(recentRows[1]?.querySelector('.mqm-two-line-text > .mqm-provider')?.textContent).toBe('openrouter');
    const providerRows = rows('.mqm-provider-scroll .mqm-row');
    expect(providerRows.every((row) => !row.classList.contains('mqm-row--two-line') && row.querySelector('.mqm-provider') === null)).toBe(true);
    expect(host.querySelectorAll('[data-row-key="provider:kimi/k2.5"] svg')).toHaveLength(1);
  });

  it('chooses a recent model with a click', () => {
    mountMenu(initialState());
    rows('.mqm-recent-scroll .mqm-row')[1]!.click();
    expect(actions).toEqual([{ type: 'select-model', modelId: rows('.mqm-recent-scroll .mqm-row')[1]!.dataset['rowKey']!.replace('recent:', '') }]);
  });

  it('names providers from the supplied labels when the provider catalog is not loaded', async () => {
    mountMenu(initialState({ providers: [{ id: 'managed:kimi-code', label: 'Kimi 订阅' }, { id: 'openrouter', label: 'My Router' }] }));
    expect(rows('.mqm-recent-scroll .mqm-row')[1]?.querySelector('.mqm-provider')?.textContent).toBe('My Router');
    host.querySelector<HTMLElement>('[data-row-key="recent:openrouter/sonnet"]')!.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(501);
    await nextTick();
    expect(host.querySelector('.mqm-hover-card .model-cap-info__provider')?.textContent).toBe('My Router');
    const input = host.querySelector<HTMLInputElement>('.mqm-search__input')!;
    input.value = 'my router';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(rows().map((row) => row.querySelector('.mqm-name')?.textContent)).toEqual(['Claude Sonnet 4.5', 'GPT-5.1', 'Claude 3.5 Haiku']);
  });

  it('hides the recent section entirely when empty', () => {
    mountMenu(initialState({ recentModels: [] }));
    expect(host.textContent).not.toContain('最近使用');
    expect(host.querySelector('.mqm-body > .mqm-label')?.textContent?.trim()).toBe('Kimi 订阅');
  });

  it('shows a 500ms hover capability card on model rows', async () => {
    mountMenu(initialState());
    const row = host.querySelector<HTMLElement>('[data-row-key="recent:openrouter/sonnet"]')!;
    row.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(499);
    expect(host.querySelector('.mqm-hover-card')).toBeNull();
    await vi.advanceTimersByTimeAsync(2);
    await nextTick();
    const card = host.querySelector('.mqm-hover-card');
    expect(card?.textContent).toContain('Claude Sonnet 4.5');
    expect(card?.textContent).toContain('200K 上下文');
    expect(card?.textContent).toContain('图片理解');
    expect(card?.textContent).toContain('工具调用');
    expect(card?.textContent).toContain('思考');
  });

  it('marks retiring model rows quietly without adding a separate group and details the replacement in the hover card', async () => {
    const retiring: AppModel = { ...kimiModels[1]!, upgrade: { model: 'kimi/k2.5' } };
    mountMenu(initialState({
      models: [kimiModels[0]!, retiring, ...otherModels],
      recentModels: [retiring],
      providerModels: [kimiModels[0]!, retiring],
    }));
    const labels = [...host.querySelectorAll('.mqm-label')].map((el) => el.textContent?.trim());
    expect(labels).toEqual(['最近使用', 'Kimi 订阅']);
    expect(host.querySelector('[data-row-key="recent:kimi/turbo"] .mqm-retiring')?.textContent).toBe('即将下线');
    expect(host.querySelector('[data-row-key="provider:kimi/turbo"] .mqm-retiring')?.textContent).toBe('即将下线');
    expect(host.querySelector('[data-row-key="provider:kimi/k2.5"] .mqm-retiring')).toBeNull();

    host.querySelector<HTMLElement>('[data-row-key="provider:kimi/turbo"]')!.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(501);
    await nextTick();
    expect(host.querySelector('.mqm-hover-card .model-cap-info__retiring')?.textContent).toBe('即将下线，建议切换到 Kimi K2.5');
  });

  it('keeps the provider submenu open after choosing a provider and closes it when toggled again', async () => {
    mountMenu(initialState());
    host.querySelector<HTMLElement>('[data-row-key="action:provider"]')!.click();
    await nextTick();
    const flyout = host.querySelector('.mqm-flyout')!;
    expect(flyout.textContent).toContain('供应商');
    const options = [...flyout.querySelectorAll<HTMLElement>('.mqm-row')];
    expect(options.map((el) => el.textContent?.trim())).toEqual(['Kimi 订阅', 'openrouter']);
    options[1]!.click();
    await nextTick();
    expect(actions).toEqual([{ type: 'select-provider', providerId: 'openrouter' }]);
    expect(host.querySelector('.mqm-flyout')).not.toBeNull();
    expect(host.querySelector('.mqm-flyout .mqm-row.is-active')?.textContent?.trim()).toBe('openrouter');

    host.querySelector<HTMLElement>('[data-row-key="action:provider"]')!.click();
    await nextTick();
    expect(host.querySelector('.mqm-flyout')).toBeNull();
  });

  it('shows the provider name in a standard tooltip on hover', async () => {
    const longLabel = 'openai-compatible-chat-completions-gateway';
    mountMenu(initialState({
      providers: [
        { id: 'managed:kimi-code', label: 'Kimi 订阅' },
        { id: 'long-provider', label: longLabel },
      ],
      activeProvider: 'long-provider',
      activeProviderLabel: longLabel,
    }));
    host.querySelector<HTMLElement>('[data-row-key="action:provider"]')!.click();
    await nextTick();

    const names = [...host.querySelectorAll<HTMLElement>('.mqm-flyout .mqm-solo-name')];
    expect(names.map((el) => el.textContent)).toEqual(['Kimi 订阅', longLabel]);
    const actionValue = host.querySelector<HTMLElement>('.mqm-actions [data-row-key="action:provider"] .mqm-action-value');
    const groupLabel = host.querySelector<HTMLElement>('.mqm-body > .mqm-label .mqm-label-text');
    expect(actionValue?.textContent).toBe(longLabel);
    expect(groupLabel?.textContent).toBe(longLabel);
    expect(names.every((el) => !el.hasAttribute('title'))).toBe(true);

    document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    names[0]!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe('Kimi 订阅');
    names[0]!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: names[1] }));
    await nextTick();

    names[1]!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 30, clientY: 46 }));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe(longLabel);
    names[1]!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: actionValue }));
    await nextTick();
    expect(document.querySelector('.ui-tip__bubble')).toBeNull();

    actionValue!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 36, clientY: 80 }));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe(longLabel);
    actionValue!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: groupLabel }));
    await nextTick();

    groupLabel!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 42, clientY: 120 }));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe(longLabel);
  });

  it('keeps an already open flyout visible without re-positioning when its trigger row is re-entered', async () => {
    mountMenu(initialState());
    const menu = host.querySelector<HTMLElement>('.mqm')!;
    const rectSpy = vi.spyOn(menu, 'getBoundingClientRect');
    const trigger = host.querySelector<HTMLElement>('[data-row-key="action:provider"]')!;
    trigger.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(80);
    await nextTick();
    await nextTick();
    const flyout = host.querySelector<HTMLElement>('.mqm-flyout')!;
    expect(flyout.style.visibility).not.toBe('hidden');
    expect(rectSpy).toHaveBeenCalled();
    rectSpy.mockClear();

    trigger.dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(80);
    await nextTick();
    expect(rectSpy).not.toHaveBeenCalled();
    expect(host.querySelector('.mqm-flyout')).toBe(flyout);
    expect(flyout.style.visibility).not.toBe('hidden');
    await nextTick();
    expect(flyout.style.visibility).not.toBe('hidden');
  });

  it('disables the thinking submenu when the current model does not support thinking', async () => {
    mountMenu(initialState({ currentModelId: 'kimi/turbo' }));
    const effortRow = host.querySelector<HTMLElement>('[data-row-key="action:effort"]')!;
    expect(effortRow.textContent).toContain('不支持');
    expect(effortRow.getAttribute('aria-disabled')).toBe('true');
    effortRow.click();
    await nextTick();
    expect(host.querySelector('.mqm-flyout')).toBeNull();
  });

  it('keeps the thinking submenu open after choosing an effort and moves the highlight to it', async () => {
    mountMenu(initialState());
    host.querySelector<HTMLElement>('[data-row-key="action:effort"]')!.click();
    await nextTick();
    const flyout = host.querySelector('.mqm-flyout')!;
    expect(flyout.textContent).toContain('强度越高，思考越深入');
    const options = [...flyout.querySelectorAll<HTMLElement>('.mqm-row')];
    expect(options.map((el) => el.textContent?.trim())).toEqual(['Off', 'Low', 'High']);
    options[1]!.click();
    await nextTick();
    expect(actions).toEqual([{ type: 'select-effort', effort: 'low' }]);
    expect(host.querySelector('.mqm-flyout')).not.toBeNull();
    expect(host.querySelector('.mqm-flyout .mqm-row.is-active')?.textContent?.trim()).toBe('Low');
  });

  it('highlights the active effort on open, previews cloud descriptions per highlighted effort, and falls back when unconfigured', async () => {
    mountMenu(initialState({
      effortDescriptions: { low: '轻量思考，响应更快', high: '深入思考，适合复杂任务' },
    }));
    const root = host.querySelector<HTMLElement>('.mqm')!;
    host.querySelector<HTMLElement>('[data-row-key="action:effort"]')!.click();
    await nextTick();

    const desc = () => host.querySelector('.mqm-thinking-desc')?.textContent?.trim();
    expect(host.querySelector('.mqm-flyout .mqm-row.is-active')?.textContent?.trim()).toBe('High');
    expect(desc()).toBe('深入思考，适合复杂任务');

    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await nextTick();
    expect(host.querySelector('.mqm-flyout .mqm-row.is-active')?.textContent?.trim()).toBe('Low');
    expect(desc()).toBe('轻量思考，响应更快');

    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await nextTick();
    expect(host.querySelector('.mqm-flyout .mqm-row.is-active')?.textContent?.trim()).toBe('Off');
    expect(desc()).toBe('强度越高，思考越深入，但耗时更长、Token 消耗更多');
  });

  it('filters search results into two-line rows with highlights and shows the empty state when nothing matches', async () => {
    mountMenu(initialState());
    const input = host.querySelector<HTMLInputElement>('.mqm-search__input')!;
    input.value = 'claude';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    const resultRows = rows();
    expect(resultRows).toHaveLength(2);
    expect(resultRows.every((row) => row.classList.contains('mqm-row--two-line'))).toBe(true);
    expect(resultRows[0]?.querySelector('.mqm-two-line-text > .mqm-name .mqm-match')?.textContent).toBe('Claude');

    input.value = 'openrouter';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    const providerHit = host.querySelector('[data-row-key="search:openrouter/sonnet"]');
    expect(providerHit?.querySelector('.mqm-two-line-text > .mqm-name .mqm-match')).toBeNull();
    expect(providerHit?.querySelector('.mqm-two-line-text > .mqm-provider .mqm-match')?.textContent).toBe('openrouter');

    input.value = 'nonexistent-model';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(host.textContent).toContain('没有匹配的模型');
  });

  it('requires choosing an effort in the search result submenu, then exits search and emits a staged selection', async () => {
    mountMenu(initialState());
    const input = host.querySelector<HTMLInputElement>('.mqm-search__input')!;
    input.value = 'sonnet';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    host.querySelector<HTMLElement>('[data-row-key="search:openrouter/sonnet"]')!.click();
    await nextTick();
    expect(actions).toEqual([]);
    const flyout = host.querySelector('.mqm-flyout')!;
    expect(flyout.textContent).toContain('Claude Sonnet 4.5');
    expect(flyout.textContent).toContain('思考强度');
    expect(flyout.querySelectorAll('.mqm-row svg')).toHaveLength(0);
    const options = [...flyout.querySelectorAll<HTMLElement>('.mqm-row')];
    options.at(-1)!.click();
    await nextTick();
    expect(actions).toEqual([{ type: 'select-model', modelId: 'openrouter/sonnet', effort: 'high', fromSearch: true }]);
    expect(input.value).toBe('');
    expect(host.querySelector('.mqm-flyout')).toBeNull();
    expect(host.querySelector('[data-row-key="recent:openrouter/sonnet"]')).not.toBeNull();
  });

  it('checks the current effort in the search submenu only when the result is the active model', async () => {
    mountMenu(initialState());
    const input = host.querySelector<HTMLInputElement>('.mqm-search__input')!;
    input.value = 'Kimi K2.5';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    host.querySelector<HTMLElement>('[data-row-key="search:kimi/k2.5"]')!.click();
    await nextTick();
    const checked = host.querySelector('.mqm-flyout .mqm-row[aria-checked="true"]');
    expect(checked?.textContent?.trim()).toBe('High');
  });

  it('stages non-thinking search results on click without a submenu and returns to the main list', async () => {
    mountMenu(initialState());
    const input = host.querySelector<HTMLInputElement>('.mqm-search__input')!;
    input.value = 'haiku';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    host.querySelector<HTMLElement>('[data-row-key="search:openrouter/haiku"]')!.click();
    await nextTick();
    expect(host.querySelector('.mqm-flyout')).toBeNull();
    expect(input.value).toBe('');
    expect(actions).toEqual([{ type: 'select-model', modelId: 'openrouter/haiku', fromSearch: true }]);
  });

  it('closes the submenu on first Escape and dismisses the menu on second Escape', async () => {
    mountMenu(initialState());
    const root = host.querySelector<HTMLElement>('.mqm')!;
    host.querySelector<HTMLElement>('[data-row-key="action:provider"]')!.click();
    await nextTick();
    expect(host.querySelector('.mqm-flyout')).not.toBeNull();
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(host.querySelector('.mqm-flyout')).toBeNull();
    expect(dismissed).toBe(0);
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(dismissed).toBe(1);
  });

  it('keeps every configured provider reachable in the scrolling provider submenu', async () => {
    const providers = Array.from({ length: 12 }, (_, index) => ({ id: `provider-${index + 1}`, label: `Provider ${index + 1}` }));
    mountMenu(initialState({ providers }));
    host.querySelector<HTMLElement>('[data-row-key="action:provider"]')!.click();
    await nextTick();

    const options = [...host.querySelectorAll<HTMLElement>('.mqm-flyout .mqm-submenu-scroll .mqm-row')];
    expect(options).toHaveLength(12);
    expect(options.at(-1)?.textContent?.trim()).toBe('Provider 12');
    options.at(-1)!.click();
    await nextTick();
    expect(actions).toEqual([{ type: 'select-provider', providerId: 'provider-12' }]);
  });

  it('renders a draggable 4px overlay thumb with edge fades instead of the native scrollbar', async () => {
    const manyModels = Array.from({ length: 10 }, (_, i) => ({
      id: `openrouter/m${i}`,
      provider: 'openrouter',
      model: `m${i}`,
      displayName: `Model ${i}`,
      maxContextSize: 128 * 1024,
      capabilities: ['tool_use'],
    }));
    mountMenu(initialState({ providerModels: manyModels }));
    await nextTick();
    await nextTick();
    const scroller = host.querySelector<HTMLElement>('.mqm-provider-scroll')!;
    scroller.style.setProperty('--overlay-scrollbar-track-inset', '2px');
    scroller.style.setProperty('--overlay-scrollbar-thumb-min', '24px');
    let scrollTopValue = 0;
    Object.defineProperties(scroller, {
      scrollTop: { configurable: true, get: () => scrollTopValue, set: (value) => { scrollTopValue = value; } },
      scrollHeight: { configurable: true, value: 320 },
      clientHeight: { configurable: true, value: 192 },
      offsetTop: { configurable: true, value: 200 },
    });
    scroller.dispatchEvent(new MouseEvent('mouseenter'));
    scroller.dispatchEvent(new Event('scroll'));
    await nextTick();

    const thumb = () => host.querySelector<HTMLElement>('.model-scroll-thumb');
    expect(thumb()).not.toBeNull();
    expect(thumb()?.classList.contains('is-visible')).toBe(true);
    expect(thumb()?.style.height).toBe('112.8px');
    expect(thumb()?.style.top).toBe('202px');
    expect(scroller.style.maskImage).toContain('to top');

    scrollTopValue = 64;
    scroller.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(scroller.style.maskImage).toContain('to bottom');
    expect(scroller.style.maskImage).toContain('calc(100% - var(--menu-scroll-fade, 20px))');
    expect(thumb()?.style.top).not.toBe('202px');

    scroller.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(950);
    await nextTick();
    expect(thumb()?.classList.contains('is-visible')).toBe(false);
  });

  it('keeps recent models, provider label, actions, and search fixed while only the provider list scrolls', async () => {
    mountMenu(initialState());
    const menu = host.querySelector<HTMLElement>('.mqm')!;
    expect(menu.style.maxHeight).toBe('480px');
    expect(menu.querySelectorAll(':scope > .mqm-body > .mqm-recent-scroll > .mqm-row')).toHaveLength(3);
    expect(menu.querySelector(':scope > .mqm-body > .mqm-label')?.textContent?.trim()).toBe('最近使用');
    expect(menu.querySelectorAll(':scope > .mqm-body > .mqm-provider-scroll > .mqm-row')).toHaveLength(3);
    expect(menu.querySelector(':scope .mqm-provider-scroll [data-row-key^="recent:"]')).toBeNull();
    expect(menu.querySelector(':scope > .mqm-actions')).not.toBeNull();
    expect(menu.querySelector(':scope > .mqm-search')).not.toBeNull();
  });

  it('re-anchors the open provider flyout within the viewport when switching to a provider with fewer models', async () => {
    const observerCallbacks: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { observerCallbacks.push(cb); }
      observe(): void {}
      disconnect(): void {}
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });

    const manyModels = Array.from({ length: 10 }, (_, i) => ({
      id: `kimi/m${i}`,
      provider: 'managed:kimi-code',
      model: `m${i}`,
      displayName: `Model ${i}`,
      maxContextSize: 128 * 1024,
      capabilities: ['tool_use'],
    }));
    const providers = Array.from({ length: 8 }, (_, i) => ({ id: `p-${i}`, label: `Provider ${i}` }));
    mountMenu(initialState({ providerModels: manyModels, providers, activeProvider: 'p-0', activeProviderLabel: 'Provider 0' }));

    let menuTop = 362;
    const rect = (top: number, width: number, height: number) => ({ x: 600, y: top, left: 600, top, right: 600 + width, bottom: top + height, width, height, toJSON: () => ({}) }) as DOMRect;
    const menuEl = host.querySelector<HTMLElement>('.mqm')!;
    const triggerEl = host.querySelector<HTMLElement>('[data-row-key="action:provider"]')!;
    vi.spyOn(menuEl, 'getBoundingClientRect').mockImplementation(() => rect(menuTop, 240, menuTop === 362 ? 480 : 280));
    vi.spyOn(triggerEl, 'getBoundingClientRect').mockImplementation(() => rect(712, 224, 32));

    triggerEl.click();
    await nextTick();
    await nextTick();

    const flyout = host.querySelector<HTMLElement>('.mqm-flyout')!;
    vi.spyOn(flyout, 'getBoundingClientRect').mockImplementation(() => rect(600, 240, 292));
    Object.defineProperty(flyout.querySelector('[data-first-option]'), 'offsetTop', { configurable: true, value: 32 });
    for (const cb of observerCallbacks) cb();
    await nextTick();
    expect(flyout.style.top).toBe('238px');

    const options = [...flyout.querySelectorAll<HTMLElement>('.mqm-row')];
    options[1]!.click();
    menuProps.state = {
      ...menuProps.state,
      activeProvider: 'p-1',
      activeProviderLabel: 'Provider 1',
      providerModels: [otherModels[0]!, otherModels[1]!],
    };
    menuTop = 562;
    await nextTick();
    expect(flyout.style.top).toBe('38px');
    for (const cb of observerCallbacks) cb();
    await nextTick();

    expect(host.querySelector('.mqm-flyout')).not.toBeNull();
    expect(flyout.style.top).toBe('38px');
    expect(menuTop + Number.parseFloat(flyout.style.top) + 292).toBeLessThanOrEqual(892);
  });

  it('keeps grouped scrolling without collapsing into fluid mode when three two-line recent rows exceed a tight maxHeight', () => {
    mountMenu(initialState(), 310);
    const menu = host.querySelector<HTMLElement>('.mqm')!;
    expect(menu.style.maxHeight).toBe('310px');
    expect(menu.querySelector('.mqm-body.is-fluid')).toBeNull();
    const recentScroll = menu.querySelector<HTMLElement>('.mqm-recent-scroll')!;
    expect(recentScroll.classList.contains('mqm-section')).toBe(false);
    expect(recentScroll.querySelectorAll('.mqm-row--two-line')).toHaveLength(3);
    expect(menu.querySelectorAll('.mqm-provider-scroll .mqm-row')).toHaveLength(3);
    expect(menu.querySelector(':scope > .mqm-actions')).not.toBeNull();
    expect(menu.querySelector(':scope > .mqm-search')).not.toBeNull();
  });

  it('falls back to a single scrollable upper body when maxHeight cannot fit the fixed chrome', () => {
    mountMenu(initialState(), 220);
    const menu = host.querySelector<HTMLElement>('.mqm')!;
    const body = menu.querySelector<HTMLElement>('.mqm-body.is-fluid')!;
    expect(menu.style.maxHeight).toBe('220px');
    expect(body).not.toBeNull();
    expect(body.querySelectorAll('[data-row-key^="recent:"]')).toHaveLength(3);
    expect(body.querySelectorAll('[data-row-key^="provider:"]')).toHaveLength(3);
    expect(menu.querySelector(':scope > .mqm-actions [data-row-key="action:provider"]')).not.toBeNull();
    expect(menu.querySelector(':scope > .mqm-search input')).not.toBeNull();
  });
});

describe('ModelSelectMenu custom options', () => {
  const customOptions: ModelSelectMenuPayload['options'] = [
    { id: 'follow', label: '跟随主模型', description: '由主会话决定', selected: true, placement: 'top' },
    { id: 'locked', label: '不可用选项', disabled: true, placement: 'top' },
    { id: 'manage', label: '管理模型', value: '3', placement: 'actions' },
  ];

  it('renders options in their placement, emits select-option on click without dismissing, and hides them while searching', async () => {
    mountMenu(initialState({ options: customOptions }));
    const body = host.querySelector('.mqm-body')!;
    expect(body.firstElementChild?.classList.contains('mqm-options')).toBe(true);
    expect(body.children[1]?.classList.contains('mqm-divider')).toBe(true);
    expect(body.children[2]?.textContent?.trim()).toBe('最近使用');
    const actionKeys = [...host.querySelectorAll('.mqm-actions .mqm-row')].map((row) => row.getAttribute('data-row-key'));
    expect(actionKeys).toEqual(['action:provider', 'action:effort', 'option:manage']);

    const follow = host.querySelector<HTMLElement>('.mqm-options [data-row-key="option:follow"]')!;
    expect(follow.classList.contains('mqm-row--two-line')).toBe(true);
    expect(follow.querySelector('.mmo-label')?.textContent).toBe('跟随主模型');
    expect(follow.querySelector('.mmo-description')?.textContent).toBe('由主会话决定');
    expect(follow.getAttribute('role')).toBe('menuitemradio');
    expect(follow.getAttribute('aria-checked')).toBe('true');
    expect(follow.querySelectorAll('svg')).toHaveLength(1);
    const locked = host.querySelector<HTMLElement>('[data-row-key="option:locked"]')!;
    expect(locked.getAttribute('role')).toBe('menuitem');
    expect(locked.getAttribute('aria-disabled')).toBe('true');
    expect(host.querySelector('[data-row-key="option:manage"] .mmo-value')?.textContent).toBe('3');

    locked.click();
    host.querySelector<HTMLElement>('[data-row-key="option:manage"]')!.click();
    follow.click();
    await nextTick();
    expect(actions).toEqual([
      { type: 'select-option', optionId: 'manage' },
      { type: 'select-option', optionId: 'follow' },
    ]);
    expect(dismissed).toBe(0);

    const input = host.querySelector<HTMLInputElement>('.mqm-search__input')!;
    input.value = 'kimi';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(host.querySelector('[data-row-key^="option:"]')).toBeNull();
    expect(rows().length).toBeGreaterThan(0);
  });

  it('includes enabled options in keyboard navigation and activates them with Enter', async () => {
    mountMenu(initialState({ options: customOptions }));
    const root = host.querySelector<HTMLElement>('.mqm')!;
    const press = async (key: string): Promise<void> => {
      root.dispatchEvent(new KeyboardEvent('keydown', { key }));
      await nextTick();
    };
    const activeKey = (): string | null => host.querySelector('.mqm-row.is-active')?.getAttribute('data-row-key') ?? null;
    await nextTick();
    expect(activeKey()).toBe('recent:kimi/k2.5');

    await press('ArrowUp');
    expect(activeKey()).toBe('option:follow');
    await press('ArrowDown');
    expect(activeKey()).toBe('recent:kimi/k2.5');
    await press('ArrowUp');
    await press('Enter');
    await press('ArrowUp');
    expect(activeKey()).toBe('option:manage');
    await press('Enter');
    expect(actions).toEqual([
      { type: 'select-option', optionId: 'follow' },
      { type: 'select-option', optionId: 'manage' },
    ]);
  });
});


describe('ModelSelectMenu folded models', () => {
  const foldedOld: AppModel = { id: 'kimi/k3-old', provider: 'managed:kimi-code', model: 'k3-old', displayName: 'K3 Old', maxContextSize: 131072, capabilities: ['tool_use'], fold: true };
  const foldedLite: AppModel = { id: 'kimi/k3-lite', provider: 'managed:kimi-code', model: 'k3-lite', displayName: 'K3 Lite', maxContextSize: 131072, capabilities: ['tool_use'], fold: true };

  function foldedState(): ModelSelectMenuPayload {
    const plain = { ...kimiModels[1]!, displayName: 'K3 Flash' };
    return initialState({
      models: [...kimiModels, foldedOld, foldedLite],
      recentModels: [kimiModels[0]!, foldedOld],
      providerModels: [kimiModels[0]!, plain, foldedOld, foldedLite],
      currentModelId: 'kimi/k2.5',
    });
  }

  it('shows More models in the provider scroll area, opens the folded flyout, and selects from it', async () => {
    mountMenu(foldedState());
    const providerNames = [...host.querySelectorAll('.mqm-provider-scroll .mqm-name')].map((el) => el.textContent);
    const recentNames = [...host.querySelectorAll('.mqm-recent-scroll .mqm-name')].map((el) => el.textContent);
    expect(providerNames).toEqual(['Kimi K2.5', 'K3 Flash']);
    expect(recentNames).toEqual(['Kimi K2.5']);

    host.querySelector<HTMLElement>('[data-row-key="action:fold"]')!.click();
    await nextTick();
    const flyoutNames = [...host.querySelectorAll('.mqm-flyout .mqm-solo-name')].map((el) => el.textContent);
    expect(flyoutNames).toEqual(['K3 Old', 'K3 Lite']);

    host.querySelectorAll<HTMLElement>('.mqm-flyout .mqm-row')[1]!.click();
    expect(actions).toEqual([{ type: 'select-model', modelId: 'kimi/k3-lite' }]);
  });

  it('navigates the More models flyout with ArrowDown and selects with Enter', async () => {
    mountMenu(foldedState());
    host.querySelector<HTMLElement>('[data-row-key="action:fold"]')!.click();
    await nextTick();
    const root = host.querySelector<HTMLElement>('.mqm')!;
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    await nextTick();
    expect(host.querySelector('.mqm-flyout .mqm-row.is-active .mqm-solo-name')?.textContent).toBe('K3 Lite');

    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await nextTick();
    expect(actions).toEqual([{ type: 'select-model', modelId: 'kimi/k3-lite' }]);
  });

  it('returns folded models from search and selects them from search results', async () => {
    mountMenu(foldedState());
    const input = host.querySelector<HTMLInputElement>('.mqm-search__input')!;
    input.value = 'K3 Old';
    input.dispatchEvent(new Event('input'));
    await nextTick();

    const resultRow = host.querySelector<HTMLElement>('[data-row-key="search:kimi/k3-old"]');
    expect(resultRow?.querySelector('.mqm-name')?.textContent).toBe('K3 Old');
    resultRow!.click();
    expect(actions).toEqual([{ type: 'select-model', modelId: 'kimi/k3-old', fromSearch: true }]);
  });
});
