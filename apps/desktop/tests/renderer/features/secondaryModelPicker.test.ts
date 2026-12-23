// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import SecondaryModelPicker from '../../../src/renderer/features/settings/SecondaryModelPicker.vue';

let app: App | null = null;
let host: HTMLDivElement;
let followToggles: number;
let discards: number;
let openChanges: boolean[];
let modelToggles: string[];
let providerToggles: string[];

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  followToggles = 0;
  discards = 0;
  openChanges = [];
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
  summary?: string;
  placeholder?: boolean;
  preventClose?: boolean;
  followMain?: boolean;
  selected?: string[];
  allProviders?: string[];
  withEmptyProvider?: boolean;
}): void {
  app = createApp({
    render: () =>
      h(SecondaryModelPicker, {
        summary: options?.summary ?? '跟随当前会话',
        placeholder: options?.placeholder ?? false,
        preventClose: options?.preventClose ?? false,
        followMain: options?.followMain ?? true,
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
        onOpenChange: (isOpen: boolean) => openChanges.push(isOpen),
        onDiscard: () => {
          discards += 1;
        },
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

    expect(option('跟随当前会话').getAttribute('aria-selected')).toBe('true');
    expect(option('Alpha').getAttribute('aria-selected')).toBe('true');

    option('Beta').click();
    await nextTick();
    option('跟随当前会话').click();
    await nextTick();
    option('全部模型').click();
    await nextTick();

    expect(modelToggles).toEqual(['b']);
    expect(followToggles).toBe(1);
    expect(providerToggles).toEqual(['acme']);
    expect(document.querySelector('.sm-picker__menu')).not.toBeNull();
  });

  it('allows unchecking follow-main even when it is the only selected candidate', async () => {
    mount({ followMain: true, selected: [] });
    await openMenu();

    const follow = option('跟随当前会话');
    expect(follow.disabled).toBe(false);
    expect(follow.classList.contains('is-active')).toBe(true);
    follow.click();
    await nextTick();
    expect(followToggles).toBe(1);
    expect(document.querySelector('.sm-picker__menu')).not.toBeNull();
  });

  it('blocks normal closing with a red flash when preventClose is true, but discards on Escape or ancestor hide', async () => {
    vi.useFakeTimers();
    try {
      mount({
        summary: '请选择至少一项',
        placeholder: true,
        preventClose: true,
        followMain: false,
        selected: [],
      });
      const picker = host.querySelector<HTMLElement>('.sm-picker')!;
      const trigger = host.querySelector<HTMLButtonElement>('.sm-picker__trigger')!;
      trigger.focus();
      await openMenu();
      expect(openChanges).toEqual([true]);
      expect(picker.classList.contains('is-placeholder')).toBe(true);

      trigger.click();
      await nextTick();
      expect(document.querySelector('.sm-picker__menu')).not.toBeNull();
      expect(picker.classList.contains('is-flashing')).toBe(true);
      expect(trigger.getAttribute('aria-invalid')).toBe('true');

      await vi.advanceTimersByTimeAsync(600);
      await nextTick();
      expect(picker.classList.contains('is-flashing')).toBe(false);

      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(10);
      await nextTick();
      expect(document.querySelector('.sm-picker__menu')).not.toBeNull();
      expect(picker.classList.contains('is-flashing')).toBe(true);
      expect(document.activeElement).toBe(trigger);

      await vi.advanceTimersByTimeAsync(600);
      await nextTick();
      expect(picker.classList.contains('is-flashing')).toBe(false);

      const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      trigger.dispatchEvent(tabEvent);
      await nextTick();
      expect(tabEvent.defaultPrevented).toBe(true);
      expect(document.querySelector('.sm-picker__menu')).not.toBeNull();
      expect(picker.classList.contains('is-flashing')).toBe(true);
      expect(discards).toBe(0);

      await key('Escape');
      expect(document.querySelector('.sm-picker__menu')).toBeNull();
      expect(picker.classList.contains('is-flashing')).toBe(false);
      expect(discards).toBe(1);
      expect(openChanges).toEqual([true, false]);

      await openMenu();
      host.style.display = 'none';
      await nextTick();
      await vi.advanceTimersByTimeAsync(10);
      await nextTick();
      expect(document.querySelector('.sm-picker__menu')).toBeNull();
      expect(picker.classList.contains('is-flashing')).toBe(false);
      expect(discards).toBe(2);
    } finally {
      vi.useRealTimers();
    }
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

  it('keeps models selected via provider all-models reachable and emits toggles for them', async () => {
    mount({ followMain: false, selected: ['a', 'b'], allProviders: ['acme'] });
    await openMenu();

    const all = option('全部模型');
    expect(all.textContent?.trim()).toBe('全部模型 随模型列表自动更新');
    expect(all.querySelector('.sm-picker__option-hint')?.textContent).toBe('随模型列表自动更新');
    expect(all.getAttribute('aria-selected')).toBe('true');
    expect(all.classList.contains('is-active')).toBe(true);
    expect(option('Alpha').getAttribute('aria-selected')).toBe('true');
    expect(option('Alpha').hasAttribute('aria-disabled')).toBe(false);

    await key('ArrowDown');
    expect(option('Alpha').classList.contains('is-active')).toBe(true);
    await key('Enter');
    expect(modelToggles).toEqual(['a']);

    option('Beta').click();
    await nextTick();
    expect(modelToggles).toEqual(['a', 'b']);
    expect(document.querySelector('.sm-picker__menu')).not.toBeNull();
  });

  it('lets a selected empty provider be unchecked', async () => {
    mount({ followMain: true, selected: [], allProviders: ['empty'], withEmptyProvider: true });
    await openMenu();
    const selectedEmptyAll = option('全部模型', 1);
    expect(selectedEmptyAll.getAttribute('aria-selected')).toBe('true');
    selectedEmptyAll.click();
    await nextTick();
    expect(providerToggles).toEqual(['empty']);
  });

  it('shows indeterminate provider checkbox when some or all models are individually selected without provider all-models', async () => {
    mount({ followMain: false, selected: ['a'], allProviders: [] });
    await openMenu();

    const partialAll = option('全部模型');
    expect(partialAll.getAttribute('aria-selected')).toBe('false');
    expect(partialAll.querySelector('.ui-check')?.classList.contains('is-on')).toBe(true);

    app?.unmount();
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.append(host);

    mount({ followMain: false, selected: ['a', 'b'], allProviders: [] });
    await openMenu();
    const fullIndividualAll = option('全部模型');
    expect(fullIndividualAll.getAttribute('aria-selected')).toBe('false');
    expect(fullIndividualAll.querySelector('.ui-check')?.classList.contains('is-on')).toBe(true);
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
      expect(menu.style.width).toBe('268px');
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
