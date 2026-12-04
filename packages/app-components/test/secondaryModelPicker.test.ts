// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import SecondaryModelPicker from '../src/settings/SecondaryModelPicker.vue';

let app: App | null = null;
let host: HTMLDivElement;
let followToggles: number;
let modelToggles: string[];
let providerToggles: string[];

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  followToggles = 0;
  modelToggles = [];
  providerToggles = [];
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mount(options?: {
  followMain?: boolean;
  followDisabled?: boolean;
  selected?: string[];
  allProviders?: string[];
  withEmptyProvider?: boolean;
}): void {
  app = createApp({
    render: () =>
      h(SecondaryModelPicker, {
        summary: '跟随主模型',
        followMain: options?.followMain ?? true,
        followDisabled: options?.followDisabled ?? false,
        selected: options?.selected ?? [],
        allProviders: options?.allProviders ?? [],
        groups: [
          {
            provider: 'acme',
            options: [
              { id: 'a', label: 'Alpha' },
              { id: 'b', label: 'Beta' },
            ],
          },
          ...(options?.withEmptyProvider ? [{ provider: 'empty', options: [] }] : []),
        ],
        onToggleFollow: () => {
          followToggles += 1;
        },
        onToggleModel: (alias: string) => modelToggles.push(alias),
        onToggleProvider: (provider: string) => providerToggles.push(provider),
      }),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.mount(host);
}

function option(label: string, index = 0): HTMLButtonElement {
  const matches = [...document.querySelectorAll<HTMLButtonElement>('.sm-picker__option')].filter(
    (element) => element.textContent?.includes(label),
  );
  const match = matches[index];
  if (!match) throw new Error(`Missing option ${label}`);
  return match;
}

async function openMenu(): Promise<void> {
  host.querySelector<HTMLButtonElement>('.sm-picker__trigger')!.click();
  await nextTick();
}

async function key(key: string): Promise<void> {
  host
    .querySelector<HTMLButtonElement>('.sm-picker__trigger')!
    .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  await nextTick();
}

describe('SecondaryModelPicker multi-select', () => {
  it('keeps the menu open when toggling models, follow-main, and provider all-models', async () => {
    mount({ followMain: true, selected: ['a'] });
    await openMenu();

    expect(option('跟随主模型').getAttribute('aria-selected')).toBe('true');
    expect(option('Alpha').getAttribute('aria-selected')).toBe('true');

    option('Beta').click();
    await nextTick();
    option('跟随主模型').click();
    await nextTick();
    option('全部模型').click();
    await nextTick();

    expect(modelToggles).toEqual(['b']);
    expect(followToggles).toBe(1);
    expect(providerToggles).toEqual(['acme']);
    expect(document.querySelector('.sm-picker__menu')).not.toBeNull();
  });

  it('locks follow-main when it is the only selected candidate and skips it in keyboard navigation', async () => {
    mount({ followMain: true, followDisabled: true, selected: [] });
    await openMenu();

    const follow = option('跟随主模型');
    expect(follow.disabled).toBe(true);
    expect(follow.classList.contains('is-active')).toBe(false);
    follow.click();
    await nextTick();
    expect(followToggles).toBe(0);

    await key('ArrowDown');
    expect(option('全部模型').classList.contains('is-active')).toBe(true);
    await key('ArrowDown');
    expect(option('Alpha').classList.contains('is-active')).toBe(true);
  });

  it('supports keyboard toggling without closing, and closes on Escape', async () => {
    mount({ followMain: false, selected: ['a'] });
    await openMenu();

    expect(option('Alpha').classList.contains('is-active')).toBe(true);
    await key('ArrowDown');
    await key('Enter');
    expect(modelToggles).toEqual(['b']);
    expect(document.querySelector('.sm-picker__menu')).not.toBeNull();

    await key('Home');
    await key(' ');
    expect(followToggles).toBe(1);

    await key('Escape');
    expect(document.querySelector('.sm-picker__menu')).toBeNull();
  });

  it('skips locked provider models in keyboard navigation and ignores clicks on them', async () => {
    mount({ followMain: false, selected: ['a', 'b'], allProviders: ['acme'] });
    await openMenu();

    const all = option('全部模型');
    expect(all.getAttribute('aria-selected')).toBe('true');
    expect(all.classList.contains('is-active')).toBe(true);
    expect(option('Alpha').getAttribute('aria-disabled')).toBe('true');
    expect(option('Alpha').tabIndex).toBe(-1);
    expect(option('Alpha').getAttribute('aria-selected')).toBe('true');

    option('Alpha').dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await nextTick();
    expect(option('Alpha').classList.contains('is-active')).toBe(false);
    option('Alpha').click();
    await nextTick();
    expect(modelToggles).toEqual([]);

    await key('ArrowDown');
    expect(option('跟随主模型').classList.contains('is-active')).toBe(true);
    await key('End');
    expect(all.classList.contains('is-active')).toBe(true);
  });

  it('shows a locked tooltip when hovering a model selected via provider all-models', async () => {
    vi.useFakeTimers();
    try {
      mount({ followMain: true, selected: ['a', 'b'], allProviders: ['acme'] });
      await openMenu();

      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 0, clientY: 0, bubbles: true }));
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: 10, bubbles: true }));
      option('Alpha').dispatchEvent(new MouseEvent('pointermove', { clientX: 20, clientY: 20, bubbles: true }));
      await vi.advanceTimersByTimeAsync(200);
      await nextTick();

      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('已随「全部模型」选中');
      expect(modelToggles).toEqual([]);

      mount({ followMain: true, selected: ['a'], allProviders: [] });
      await openMenu();
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 30, clientY: 30, bubbles: true }));
      option('Alpha').dispatchEvent(new MouseEvent('pointermove', { clientX: 40, clientY: 40, bubbles: true }));
      await vi.advanceTimersByTimeAsync(200);
      await nextTick();

      expect(document.querySelector('[role="tooltip"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('disables an unselected empty provider but lets a selected empty provider be unchecked', async () => {
    mount({ followMain: false, selected: ['a'], withEmptyProvider: true });
    await openMenu();

    const emptyAll = option('全部模型', 1);
    expect(emptyAll.disabled).toBe(true);
    expect(document.querySelector('.sm-picker__empty')?.textContent).toContain('暂无可用模型');
    emptyAll.click();
    await nextTick();
    expect(providerToggles).toEqual([]);

    await key('End');
    expect(option('Beta').classList.contains('is-active')).toBe(true);

    mount({ followMain: true, selected: [], allProviders: ['empty'], withEmptyProvider: true });
    await openMenu();
    const selectedEmptyAll = option('全部模型', 1);
    expect(selectedEmptyAll.disabled).toBe(false);
    expect(selectedEmptyAll.getAttribute('aria-selected')).toBe('true');
    selectedEmptyAll.click();
    await nextTick();
    expect(providerToggles).toEqual(['empty']);
  });

  it('clamps the menu to the available viewport space and blocks scroll behind it', async () => {
    mount({ followMain: false, selected: [] });
    const trigger = host.querySelector<HTMLButtonElement>('.sm-picker__trigger')!;
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      top: 220,
      bottom: 258,
      left: 100,
      width: 260,
      right: 360,
      x: 100,
      y: 220,
      toJSON: () => ({}),
    } as DOMRect);
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 480 });
    try {
      await openMenu();
      const menu = document.querySelector<HTMLElement>('.sm-picker__menu')!;
      Object.defineProperty(menu, 'offsetHeight', { configurable: true, value: 280 });
      document.dispatchEvent(new Event('scroll'));
      await nextTick();

      expect(menu.style.top).toBe('262px');
      expect(menu.style.left).toBe('100px');
      expect(menu.style.width).toBe('260px');
      expect(menu.style.maxHeight).toBe('210px');

      const outsideWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true });
      document.body.dispatchEvent(outsideWheel);
      expect(outsideWheel.defaultPrevented).toBe(true);

      const insideWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true });
      menu.querySelector('.sm-picker__models')!.dispatchEvent(insideWheel);
      expect(insideWheel.defaultPrevented).toBe(false);
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    }
  });

  it('keeps arrow navigation working after clicking an option and consumes Escape before document listeners', async () => {
    let outerEscapes = 0;
    const onDocumentKeydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) outerEscapes += 1;
    };
    document.addEventListener('keydown', onDocumentKeydown);
    try {
      mount({ followMain: false, selected: [] });
      const trigger = host.querySelector<HTMLButtonElement>('.sm-picker__trigger')!;
      trigger.focus();
      await openMenu();

      const alpha = option('Alpha');
      alpha.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
      const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      alpha.dispatchEvent(mousedown);
      if (!mousedown.defaultPrevented) alpha.focus();
      alpha.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true }));
      alpha.click();
      await nextTick();

      expect(modelToggles).toEqual(['a']);
      expect(document.querySelector('.sm-picker__menu')).not.toBeNull();

      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
      await nextTick();
      expect(option('Beta').classList.contains('is-active')).toBe(true);

      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await nextTick();
      expect(document.querySelector('.sm-picker__menu')).toBeNull();
      expect(outerEscapes).toBe(0);
      expect(document.activeElement).toBe(trigger);

      await openMenu();
      const modelsList = document.querySelector<HTMLElement>('.sm-picker__models')!;
      modelsList.tabIndex = -1;
      modelsList.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
      modelsList.focus();
      expect(document.activeElement).toBe(modelsList);
      document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(trigger);

      option('Alpha').focus();
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
      await nextTick();
      expect(option('Beta').classList.contains('is-active')).toBe(true);

      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await nextTick();
      expect(document.querySelector('.sm-picker__menu')).toBeNull();
      expect(outerEscapes).toBe(0);
      expect(document.activeElement).toBe(trigger);
    } finally {
      document.removeEventListener('keydown', onDocumentKeydown);
    }
  });
});
