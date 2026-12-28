import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  desktopAnnouncementDefinition,
  markResourceConfigItemShown,
  resourceConfigShownStateFile,
  selectResourceConfigItem,
} from '#/resource-configs/node/index';

const now = new Date('2026-12-18T12:00:00.000Z');

let cacheDir: string;

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'kimi-desktop-announcement-'));
});

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

function popup(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    popup_id: 'desktop_popup_1',
    size: 'large',
    media: { type: 'video', url: 'https://cdn.example.com/popup.mp4' },
    title: { zh: '新版本上线', en: 'Desktop Release' },
    maintext: { zh: '桌面端新能力', en: 'New desktop features' },
    buttons: [
      { role: 'primary', action: 'link', text: { zh: '立即了解', en: 'Learn More' }, link: 'https://example.com/code' },
      { role: 'plain', action: 'close', text: { zh: '稍后再说', en: 'Later' } },
    ],
    display: 'cooldown',
    display_ttl_hours: 24,
    min_version: '1.0.0',
    max_version: '',
    systems: ['mac', 'win'],
    start_time: '',
    end_time: '',
    kfc_audience: { login: 'all', region: 'all' },
    ...overrides,
  };
}

function select(popups: unknown[], options: { system?: string; clientVersion?: string } = {}) {
  return selectResourceConfigItem(desktopAnnouncementDefinition, {
    clientVersion: options.clientVersion ?? '1.7.1',
    cacheDir,
    fetchConfig: async () => ({ popups }),
    getUserInfo: async () => null,
    now,
    system: options.system ?? 'mac',
  });
}

describe('desktop_announcement', () => {
  it('reads the desktop_announcement config and records under the desktop cache', () => {
    expect(desktopAnnouncementDefinition.name).toBe('desktop_announcement');
    expect(resourceConfigShownStateFile(desktopAnnouncementDefinition, cacheDir)).toBe(
      join(cacheDir, 'resource-configs', 'desktop', 'desktop_announcement.json'),
    );
  });

  it('returns the popup content and its targeting rules', async () => {
    const item = await select([popup()]);

    expect(item?.id).toBe('desktop_popup_1');
    expect(item?.content).toEqual({
      popup_id: 'desktop_popup_1',
      size: 'large',
      media: { type: 'video', url: 'https://cdn.example.com/popup.mp4' },
      title: { zh: '新版本上线', en: 'Desktop Release' },
      maintext: { zh: '桌面端新能力', en: 'New desktop features' },
      buttons: [
        { role: 'primary', action: 'link', text: { zh: '立即了解', en: 'Learn More' }, link: 'https://example.com/code' },
        { role: 'plain', action: 'close', text: { zh: '稍后再说', en: 'Later' } },
      ],
    });
    expect(item?.rules).toMatchObject({ display: 'cooldown', ttlHours: 24, minVersion: '1.0.0', systems: ['mac', 'win'] });
  });

  it('picks the first displayable popup in config order', async () => {
    const item = await select([
      popup({ popup_id: 'linux_only', systems: ['linux'] }),
      popup({ popup_id: 'second' }),
      popup({ popup_id: 'third' }),
    ]);

    expect(item?.id).toBe('second');
  });

  it('skips popups whose content is incomplete and takes the next one', async () => {
    const item = await select([
      popup({ popup_id: 'no_media', media: undefined }),
      popup({ popup_id: 'bad_media_type', media: { type: 'audio', url: 'https://cdn.example.com/a.mp3' } }),
      popup({ popup_id: 'bad_media_url', media: { type: 'image', url: 'not a url' } }),
      popup({ popup_id: 'bad_size', size: 'huge' }),
      popup({ popup_id: 'no_title', title: { zh: ' ', en: '' } }),
      popup({ popup_id: 'no_text', maintext: undefined }),
      popup({ popup_id: 'no_buttons', buttons: [] }),
      popup({
        popup_id: 'three_buttons',
        buttons: [1, 2, 3].map(() => ({ role: 'plain', action: 'close', text: { en: 'Later' } })),
      }),
      popup({ popup_id: '' }),
      popup({ popup_id: 'complete' }),
    ]);

    expect(item?.id).toBe('complete');
  });

  it.each(['https:example.com/popup.png', 'https:/example.com/popup.png'])('keeps the address %s, which browsers open', async (url) => {
    const item = await select([
      popup({
        media: { type: 'image', url },
        buttons: [{ role: 'primary', action: 'link', text: { en: 'Open' }, link: url }],
      }),
    ]);

    expect(item?.content.media.url).toBe(url);
    expect(item?.content.buttons[0]?.link).toBe(url);
  });

  it('keeps a popup with one language and an unknown button action', async () => {
    const item = await select([
      popup({
        title: { en: 'Only English' },
        buttons: [{ role: 'primary', action: 'open_settings', text: { zh: '去设置' } }],
      }),
    ]);

    expect(item?.content.title).toEqual({ en: 'Only English' });
    expect(item?.content.buttons).toEqual([{ role: 'primary', action: 'open_settings', text: { zh: '去设置' } }]);
  });

  it('keeps the in-app address of an internal_page button and only web addresses on a link button', async () => {
    const item = await select([
      popup({
        buttons: [
          { role: 'primary', action: 'internal_page', text: { zh: '去设置' }, link: 'settings/account' },
          { role: 'plain', action: 'link', text: { zh: '打开' }, link: 'settings/account' },
        ],
      }),
    ]);

    expect(item?.content.buttons).toEqual([
      { role: 'primary', action: 'internal_page', text: { zh: '去设置' }, link: 'settings/account' },
      { role: 'plain', action: 'link', text: { zh: '打开' } },
    ]);
  });

  it('filters by desktop version and system', async () => {
    expect((await select([popup({ min_version: '2.0.0' })]))).toBeNull();
    expect((await select([popup({ max_version: '1.7.1' })]))).toBeNull();
    expect((await select([popup()], { system: 'linux' }))).toBeNull();
    expect((await select([popup()], { system: 'win' }))?.id).toBe('desktop_popup_1');
  });

  it('filters logged-in audiences for a signed-out user', async () => {
    expect(await select([popup({ kfc_audience: { login: 'logged_in', tiers: [20, 25] } })])).toBeNull();
  });

  it('does not offer a once popup again after it was shown', async () => {
    const once = popup({ display: 'once' });
    expect((await select([once]))?.id).toBe('desktop_popup_1');

    await markResourceConfigItemShown(desktopAnnouncementDefinition, 'desktop_popup_1', { cacheDir, now });

    expect(await select([once])).toBeNull();
  });
});
