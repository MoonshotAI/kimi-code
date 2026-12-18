import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  data: T;
}

interface SelectResult {
  name: string;
  item: { id: string; content: Record<string, unknown> } | null;
}

function popup(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    popup_id: 'popup-1',
    size: 'small',
    media: { type: 'image', url: 'https://cdn.example.com/popup.png' },
    title: { zh: '新功能', en: 'New feature' },
    maintext: { zh: '介绍', en: 'Details' },
    buttons: [{ role: 'plain', action: 'close', text: { zh: '知道了', en: 'Got it' } }],
    display: 'once',
    ...overrides,
  };
}

describe('server-v2 /api/v1/resource-configs', () => {
  let server: RunningServer | undefined;
  let cloud: KimiServices;
  let home: string;
  let base: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-resource-configs-'));
    cloud = await startKimiServices();
  });

  afterEach(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    await cloud.close();
    await rm(home, { recursive: true, force: true });
  });

  async function boot(): Promise<void> {
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      env: { ...process.env, KIMI_CODE_BASE_URL: cloud.baseUrl },
    });
    base = `http://127.0.0.1:${server.port}`;
  }

  async function selectItem(name: string, clientVersion = '1.7.1'): Promise<SelectResult> {
    const res = await fetch(
      `${base}/api/v1/resource-configs/${encodeURIComponent(name)}?client_version=${encodeURIComponent(clientVersion)}`,
      { headers: authHeaders(server as RunningServer) } as never,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Envelope<SelectResult>;
    expect(body.code).toBe(0);
    return body.data;
  }

  async function markShown(name: string, id: string): Promise<{ recorded: boolean }> {
    const res = await fetch(`${base}/api/v1/resource-configs/${encodeURIComponent(name)}/shown`, {
      method: 'POST',
      headers: { ...authHeaders(server as RunningServer), 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    } as never);
    expect(res.status).toBe(200);
    return ((await res.json()) as Envelope<{ recorded: boolean }>).data;
  }

  it('returns the first displayable desktop announcement for the client version', async () => {
    cloud.resourceConfig('desktop_announcement', {
      popups: [
        popup({ popup_id: 'too-new', min_version: '9.0.0' }),
        popup({ popup_id: 'members', kfc_audience: { login: 'logged_in' } }),
        popup({ popup_id: 'popup-1' }),
        popup({ popup_id: 'popup-2' }),
      ],
    });
    await boot();

    expect(await selectItem('desktop_announcement')).toEqual({
      name: 'desktop_announcement',
      item: {
        id: 'popup-1',
        content: {
          popup_id: 'popup-1',
          size: 'small',
          media: { type: 'image', url: 'https://cdn.example.com/popup.png' },
          title: { zh: '新功能', en: 'New feature' },
          maintext: { zh: '介绍', en: 'Details' },
          buttons: [{ role: 'plain', action: 'close', text: { zh: '知道了', en: 'Got it' } }],
        },
      },
    });
  });

  it('stops returning a once announcement after it is recorded as shown', async () => {
    cloud.resourceConfig('desktop_announcement', { popups: [popup()] });
    await boot();

    expect((await selectItem('desktop_announcement')).item?.id).toBe('popup-1');
    expect(await markShown('desktop_announcement', 'popup-1')).toEqual({ recorded: true });
    expect((await selectItem('desktop_announcement')).item).toBeNull();

    const state = JSON.parse(
      await readFile(join(home, 'cache', 'resource-configs', 'desktop', 'desktop_announcement.json'), 'utf-8'),
    ) as { shown: Record<string, { lastShownAt: string }> };
    expect(state.shown['popup-1']?.lastShownAt).toEqual(expect.any(String));
  });

  it('answers null when the cloud config is unavailable', async () => {
    await boot();

    expect(await selectItem('desktop_announcement')).toEqual({ name: 'desktop_announcement', item: null });
  });

  it('answers null for a config name that is not registered', async () => {
    await boot();

    expect(await selectItem('client_banner')).toEqual({ name: 'client_banner', item: null });
    expect(await markShown('client_banner', 'any')).toEqual({ recorded: false });
  });
});
