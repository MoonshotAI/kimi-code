// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
}): void {
  const followMain = options?.followMain ?? true;
  const selected = options?.selected ?? [];
  app = createApp({
    render: () =>
      h(SecondaryModelPicker, {
        summary: '跟随主模型',
        followMain,
        followDisabled: options?.followDisabled ?? false,
        selected,
        allProviders: options?.allProviders ?? [],
        groups: [
          {
            provider: 'acme',
            options: [
              { id: 'a', label: 'Alpha' },
              { id: 'b', label: 'Beta' },
            ],
          },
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

function option(label: string): HTMLButtonElement {
  const match = [...document.querySelectorAll<HTMLButtonElement>('.sm-picker__option')].find(
    (element) => element.textContent?.includes(label),
  );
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
  it('keeps the menu open when toggling models and follow-main', async () => {
    mount({ followMain: true, selected: ['a'] });
    await openMenu();

    expect(option('跟随主模型').getAttribute('aria-selected')).toBe('true');
    expect(option('Alpha').getAttribute('aria-selected')).toBe('true');
    expect(option('Beta').getAttribute('aria-selected')).toBe('false');

    option('Beta').click();
    await nextTick();
    expect(modelToggles).toEqual(['b']);
    expect(document.querySelector('.sm-picker__menu')).not.toBeNull();

    option('跟随主模型').click();
    await nextTick();
    expect(followToggles).toBe(1);
    expect(document.querySelector('.sm-picker__menu')).not.toBeNull();
  });

  it('locks follow-main when it is the only selected candidate', async () => {
    mount({ followMain: true, followDisabled: true, selected: [] });
    await openMenu();

    const follow = option('跟随主模型');
    expect(follow.disabled).toBe(true);
    expect(follow.classList.contains('is-active')).toBe(false);
    expect(follow.classList.contains('is-kb-active')).toBe(false);
    follow.click();
    await nextTick();
    expect(followToggles).toBe(0);

    await key('ArrowDown');
    expect(option('全部模型').classList.contains('is-kb-active')).toBe(true);
    await key('ArrowDown');
    expect(option('Alpha').classList.contains('is-kb-active')).toBe(true);
  });

  it('supports keyboard toggling without closing, and closes on Escape', async () => {
    mount({ followMain: false, selected: ['a'] });
    await openMenu();

    expect(option('Alpha').classList.contains('is-kb-active')).toBe(true);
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

  it('toggles all provider models and locks individual options while selected', async () => {
    mount({ followMain: true, selected: [], allProviders: [] });
    await openMenu();

    option('全部模型').click();
    await nextTick();
    expect(providerToggles).toEqual(['acme']);
  });

  it('skips locked provider models in keyboard navigation and ignores clicks on them', async () => {
    mount({ followMain: false, selected: ['a', 'b'], allProviders: ['acme'] });
    await openMenu();

    const all = option('全部模型');
    expect(all.getAttribute('aria-selected')).toBe('true');
    expect(all.classList.contains('is-kb-active')).toBe(true);
    expect(option('Alpha').disabled).toBe(true);
    expect(option('Alpha').getAttribute('aria-selected')).toBe('true');
    expect(option('Beta').disabled).toBe(true);

    option('Alpha').dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await nextTick();
    expect(option('Alpha').classList.contains('is-active')).toBe(false);
    option('Alpha').click();
    await nextTick();
    expect(modelToggles).toEqual([]);

    await key('ArrowDown');
    expect(option('跟随主模型').classList.contains('is-kb-active')).toBe(true);

    await key('End');
    expect(all.classList.contains('is-kb-active')).toBe(true);
  });

  it('uses whole-row disabled dimming and primary label contrast on All models', () => {
    const source = readFileSync(resolve(__dirname, '../src/settings/SecondaryModelPicker.vue'), 'utf8');
    expect(source).toMatch(/\.sm-picker__option:disabled\s*\{\s*opacity:\s*0\.5;\s*cursor:\s*not-allowed;\s*\}/);
    expect(source).not.toMatch(/\.sm-picker__option--all[\s\S]*?--color-text-muted/);
  });
});
