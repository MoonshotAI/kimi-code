// @vitest-environment jsdom
import { createApp, nextTick } from 'vue';
import { expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { clearCredential, getCredential, initServerAuth, onAuthRequired } from '../../src/renderer/core/lib';
import { api } from '../../src/renderer/api/bootstrap';
import ServerAuthDialog from '../../src/renderer/components/ServerAuthDialog.vue';

async function submitToken(token: string, updateServerCredential: (value: string) => Promise<void>): Promise<void> {
  const app = createApp(ServerAuthDialog);
  const renderer = window;
  const host = document.body.appendChild(document.createElement('div'));
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  try {
    await nextTick();
    const input = document.querySelector<HTMLInputElement>('input[placeholder="Token"]')!;
    input.value = token;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload }, kimiDesktop: { updateServerCredential } });
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    vi.stubGlobal('window', renderer);
    app.unmount();
    host.remove();
  }
}

it('replaces a rejected external server token in the Desktop bridge and the next renderer request', async () => {
  const updateServerCredential = vi.fn<(token: string) => Promise<void>>().mockResolvedValue(undefined);
  const required = vi.fn();
  const unsubscribe = onAuthRequired(required);
  const sent: (string | null)[] = [];
  const server = async (_url: string, init: RequestInit) => {
    const authorization = new Headers(init.headers).get('authorization');
    sent.push(authorization);
    return authorization === 'Bearer valid-token'
      ? Response.json({ code: 0, data: { models_ready: true, providers_count: 1 } })
      : Response.json({ code: 40101, msg: 'Unauthorized' }, { status: 401 });
  };

  try {
    vi.stubGlobal('fetch', server);
    await submitToken('mistyped', updateServerCredential);
    expect(initServerAuth()).toBe(true);
    await expect(api.getAuth()).rejects.toMatchObject({ code: 40101 });
    expect(required).toHaveBeenCalledOnce();
    expect(getCredential()).toBeUndefined();
    expect(initServerAuth()).toBe(false);

    await submitToken('valid-token', updateServerCredential);
    expect(initServerAuth()).toBe(true);
    await expect(api.getAuth()).resolves.toMatchObject({ modelsReady: true });
    expect(sent).toEqual(['Bearer mistyped', 'Bearer valid-token']);
    expect(updateServerCredential.mock.calls).toEqual([['mistyped'], ['valid-token']]);
    expect(required).toHaveBeenCalledOnce();
  } finally {
    unsubscribe();
    clearCredential();
    api.dispose();
    vi.unstubAllGlobals();
  }
});
