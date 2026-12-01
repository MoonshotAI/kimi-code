// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import SecondaryModelPicker from '../src/settings/SecondaryModelPicker.vue';

let app: App | null = null;
let host: HTMLDivElement;
let followToggles: number;
let modelToggles: string[];

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  followToggles = 0;
  modelToggles = [];
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function mount(options?: { followMain?: boolean; followDisabled?: boolean; selected?: string[] }): void {
  const followMain = options?.followMain ?? true;
  const selected = options?.selected ?? [];
  app = createApp({
    render: () =>
      h(SecondaryModelPicker, {
        summary: '跟随主模型',
        followMain,
        followDisabled: options?.followDisabled ?? false,
        selected,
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
    follow.click();
    await nextTick();
    expect(followToggles).toBe(0);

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
});
