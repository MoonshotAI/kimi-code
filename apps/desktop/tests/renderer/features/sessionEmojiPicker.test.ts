// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { STORAGE_KEYS, UI_PREFERENCE_KEYS, uiPreferences } from '../../../src/renderer/core/lib';
import SessionEmojiPicker from '../../../src/renderer/features/SessionEmojiPicker.vue';

const SERVER = 'http://127.0.0.1:59994';
const memStorage = new Map<string, string>();

let app: App | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  memStorage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memStorage.get(key) ?? null,
    setItem: (key: string, value: string) => void memStorage.set(key, value),
    removeItem: (key: string) => void memStorage.delete(key),
    clear: () => memStorage.clear(),
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
});

function mountPicker(onPick: (emoji: string | null) => void = () => {}): HTMLElement {
  app = createApp({
    render: () => h(SessionEmojiPicker, { current: null, onPick }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  return host;
}

function recentButtons(root: HTMLElement): string[] {
  const label = [...root.querySelectorAll<HTMLElement>('.ep-label')].find((el) => el.textContent === 'Recently used');
  const grid = label?.nextElementSibling;
  return grid ? [...grid.querySelectorAll<HTMLElement>('.ep-e')].map((el) => el.textContent ?? '') : [];
}

describe('SessionEmojiPicker recent emojis', () => {
  it('renders legacy recent emojis and keeps deduplicated most-recent-first order on pick', async () => {
    memStorage.set(STORAGE_KEYS.recentEmojis, JSON.stringify(['🐛', '🚀', '✨']));
    const picked: Array<string | null> = [];
    const root = mountPicker((emoji) => picked.push(emoji));

    expect(recentButtons(root)).toEqual(['🐛', '🚀', '✨']);

    const rocket = [...root.querySelectorAll<HTMLButtonElement>('.ep-e')].find((el) => el.textContent === '🚀')!;
    rocket.click();
    await nextTick();

    expect(picked).toEqual(['🚀']);
    expect(JSON.parse(memStorage.get(STORAGE_KEYS.recentEmojis)!)).toEqual(['🚀', '🐛', '✨']);
  });

  it('syncs recent emojis with server UI preferences across profiles', async () => {
    uiPreferences.bind(SERVER);
    uiPreferences.applySnapshot({
      revision: 1,
      values: { [UI_PREFERENCE_KEYS.sidebarRecentEmojis]: ['🎯', '🔥'] },
    });
    const root = mountPicker();

    expect(recentButtons(root)).toEqual(['🎯', '🔥']);

    const bug = [...root.querySelectorAll<HTMLButtonElement>('.ep-e')].find((el) => el.textContent === '🐛')!;
    bug.click();
    await nextTick();

    expect(uiPreferences.value(UI_PREFERENCE_KEYS.sidebarRecentEmojis)).toEqual(['🐛', '🎯', '🔥']);
    expect(memStorage.get(STORAGE_KEYS.recentEmojis)).toBe('["🐛","🎯","🔥"]');

    uiPreferences.settle(uiPreferences.takeQueued(), { revision: 2, changed: {} });
    uiPreferences.applyEvent(3, { [UI_PREFERENCE_KEYS.sidebarRecentEmojis]: ['🌙', '🐛', '🎯'] });
    await nextTick();

    expect(recentButtons(root)).toEqual(['🌙', '🐛', '🎯']);
  });
});
