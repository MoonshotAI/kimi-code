// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import ModelPoolMenu from '../../../src/renderer/features/settings/ModelPoolMenu.vue';

let app: App | null = null;
let host: HTMLDivElement;
let followToggles: number;
let openChanges: boolean[];
let modelToggles: string[];
let providerToggles: string[];
let discards: number;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  followToggles = 0;
  openChanges = [];
  modelToggles = [];
  providerToggles = [];
  discards = 0;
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
  followMain?: boolean;
  preventClose?: boolean;
  placeholder?: boolean;
  selected?: string[];
  allProviders?: string[];
  withEmptyProvider?: boolean;
}): void {
  app = createApp({
    render: () =>
      h(ModelPoolMenu, {
        summary: options?.summary ?? '跟随主模型',
        followMain: options?.followMain ?? true,
        preventClose: options?.preventClose ?? false,
        placeholder: options?.placeholder ?? false,
        selected: options?.selected ?? [],
        allProviders: options?.allProviders ?? [],
        groups: [
          {
            provider: 'acme',
            options: [
              { id: 'a', label: 'Alpha Coder' },
              { id: 'b', label: 'Beta' },
            ],
          },
          {
            provider: 'beta-corp',
            options: [{ id: 'c', label: 'Gamma' }],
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

function trigger(): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>('.mpm-trigger')!;
}

function menu(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.mpm-menu');
}

function rows(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('.mpm-row')];
}

function option(label: string): HTMLButtonElement {
  const match = rows().find(
    (element) =>
      element.textContent?.trim() === label ||
      element.querySelector('.mpm-row__label')?.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing option ${label}`);
  return match;
}

function searchInput(): HTMLInputElement {
  return document.querySelector<HTMLInputElement>('.mpm-menu input')!;
}

async function typeQuery(value: string): Promise<void> {
  const input = searchInput();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

async function openMenu(): Promise<void> {
  trigger().click();
  await nextTick();
  await nextTick();
}

async function key(key: string): Promise<void> {
  (document.activeElement ?? trigger()).dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  );
  await nextTick();
}

describe('ModelPoolMenu', () => {
  it('lays out every provider flat with an all-models row and keeps the menu open while toggling', async () => {
    mount({ followMain: true, selected: ['a'] });
    await openMenu();

    expect(option('跟随主模型').getAttribute('aria-selected')).toBe('true');
    expect(option('Alpha Coder').getAttribute('aria-selected')).toBe('true');
    expect(option('Gamma').getAttribute('aria-selected')).toBe('false');
    expect(rows().map((row) => row.querySelector('.mpm-row__label')?.textContent?.trim())).toEqual([
      '跟随主模型',
      '全部模型',
      'Alpha Coder',
      'Beta',
      '全部模型',
      'Gamma',
    ]);
    expect([...document.querySelectorAll('.mpm-group')].map((el) => el.textContent?.trim())).toEqual([
      'acme',
      'beta-corp',
    ]);

    option('Beta').click();
    await nextTick();
    option('Gamma').click();
    await nextTick();
    option('跟随主模型').click();
    await nextTick();

    expect(modelToggles).toEqual(['b', 'c']);
    expect(followToggles).toBe(1);
    expect(menu()).not.toBeNull();
  });

  it('keeps the menu open with a steady invalid trigger on trigger or outside clicks while preventClose is set, and discards on Escape', async () => {
    vi.useFakeTimers();
    try {
      mount({ followMain: false, preventClose: true, placeholder: true, selected: [] });
      await openMenu();

      trigger().click();
      await nextTick();
      expect(menu()).not.toBeNull();
      expect(trigger().getAttribute('aria-invalid')).toBe('true');

      await vi.advanceTimersByTimeAsync(500);
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(10);
      await nextTick();
      expect(menu()).not.toBeNull();
      expect(trigger().getAttribute('aria-invalid')).toBe('true');
      expect(discards).toBe(0);

      trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await nextTick();
      expect(menu()).toBeNull();
      expect(discards).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes on outside pointerdown, Escape, and when an ancestor hides the trigger', async () => {
    mount({ followMain: true, selected: [] });
    await openMenu();
    expect(openChanges).toEqual([true]);
    expect(document.activeElement).toBe(searchInput());

    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await nextTick();
    expect(menu()).toBeNull();
    expect(openChanges).toEqual([true, false]);

    await openMenu();
    searchInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger());

    await openMenu();
    host.style.display = 'none';
    await nextTick();
    await nextTick();
    expect(menu()).toBeNull();
  });

  it('supports keyboard toggling from the search box without closing, and closes on Escape', async () => {
    mount({ followMain: false, selected: ['a'] });
    await openMenu();

    expect(option('Alpha Coder').classList.contains('is-active')).toBe(true);
    await key('ArrowDown');
    expect(option('Beta').classList.contains('is-active')).toBe(true);
    await key('Enter');
    expect(modelToggles).toEqual(['b']);
    expect(menu()).not.toBeNull();

    await key('ArrowUp');
    await key('ArrowUp');
    await key('ArrowUp');
    await key('Enter');
    expect(followToggles).toBe(1);

    await key('Escape');
    expect(menu()).toBeNull();
  });

  it('filters by group while searching, hides the follow-main row, highlights hits, and resets on close', async () => {
    mount({ followMain: true, selected: [] });
    await openMenu();

    await typeQuery('coder');
    expect(rows().map((row) => row.textContent?.trim())).toEqual(['Alpha Coder']);
    expect([...document.querySelectorAll('.mpm-group')].map((el) => el.textContent?.trim())).toEqual(['acme']);
    expect(document.querySelector('.mpm-divider')).toBeNull();
    const hit = option('Alpha Coder').querySelector<HTMLElement>('.mpm-hit');
    expect(hit?.textContent).toBe('Coder');

    await typeQuery('beta-corp');
    expect(rows().map((row) => row.textContent?.trim())).toEqual(['Gamma']);
    expect(document.querySelector('.mpm-group .mpm-hit')?.textContent).toBe('beta-corp');

    await typeQuery('nothing-here');
    expect(rows()).toHaveLength(0);
    expect(document.querySelector('.mpm-note')?.textContent?.trim()).toBe('没有匹配的模型');

    await key('Escape');
    await openMenu();
    expect(searchInput().value).toBe('');
    expect(option('跟随主模型')).toBeDefined();
  });

  it('shows an empty-provider note without an all-models row for that provider', async () => {
    mount({ followMain: true, selected: [], withEmptyProvider: true });
    await openMenu();

    const notes = [...document.querySelectorAll('.mpm-note')].map((el) => el.textContent?.trim());
    expect(notes).toEqual(['暂无可用模型']);
    expect(rows()).toHaveLength(6);
  });

  it('toggles all models of a provider from its all-models row and hides that row while searching', async () => {
    mount({ followMain: false, selected: [], allProviders: ['beta-corp'] });
    await openMenu();

    const allRows = rows().filter((row) => row.querySelector('.mpm-row__label--all'));
    expect(allRows).toHaveLength(2);
    expect(allRows[0]?.getAttribute('aria-selected')).toBe('false');
    expect(allRows[1]?.getAttribute('aria-selected')).toBe('true');
    expect(allRows[0]?.textContent).toContain('随模型列表自动更新');

    allRows[0]?.click();
    await nextTick();
    expect(providerToggles).toEqual(['acme']);
    expect(menu()).not.toBeNull();

    await typeQuery('gamma');
    expect(rows().map((row) => row.textContent?.trim())).toEqual(['Gamma']);
  });

  it('right-aligns a 240px menu under the trigger, flips up when space below is short, and blocks scroll behind it', async () => {
    mount({ followMain: false, selected: [] });
    vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue({
      top: 380,
      bottom: 412,
      left: 500,
      width: 160,
      right: 660,
      x: 500,
      y: 380,
      toJSON: () => ({}),
    } as DOMRect);
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 480 });
    try {
      await openMenu();
      const panel = menu()!;
      Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 220 });
      document.dispatchEvent(new Event('scroll'));
      await nextTick();

      expect(panel.style.left).toBe('420px');
      expect(panel.style.width).toBe('240px');
      expect(panel.style.top).toBe('auto');
      expect(panel.style.bottom).toBe('104px');
      expect(panel.classList.contains('mpm-menu--up')).toBe(true);

      const outsideWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true });
      document.body.dispatchEvent(outsideWheel);
      expect(outsideWheel.defaultPrevented).toBe(true);

      const insideWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true });
      panel.querySelector('.mpm-list')!.dispatchEvent(insideWheel);
      expect(insideWheel.defaultPrevented).toBe(false);
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    }
  });

  it('keeps search focus and arrow navigation after clicking a row and consumes Escape before document listeners', async () => {
    let outerEscapes = 0;
    const onDocumentKeydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) outerEscapes += 1;
    };
    document.addEventListener('keydown', onDocumentKeydown);
    try {
      mount({ followMain: false, selected: [] });
      await openMenu();

      const alpha = option('Alpha Coder');
      alpha.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
      const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      alpha.dispatchEvent(mousedown);
      if (!mousedown.defaultPrevented) alpha.focus();
      alpha.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, cancelable: true }));
      alpha.click();
      await nextTick();

      expect(modelToggles).toEqual(['a']);
      expect(menu()).not.toBeNull();
      expect(document.activeElement).toBe(searchInput());

      await key('ArrowDown');
      expect(option('Beta').classList.contains('is-active')).toBe(true);

      await key('Escape');
      expect(menu()).toBeNull();
      expect(outerEscapes).toBe(0);
      expect(document.activeElement).toBe(trigger());
    } finally {
      document.removeEventListener('keydown', onDocumentKeydown);
    }
  });
});
