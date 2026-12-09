// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

let app: App | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
});

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await nextTick();
}

function clickCard(cards: HTMLButtonElement[], index: number): void {
  const card = cards[index];
  if (card === undefined) throw new Error(`missing card ${index}`);
  card.click();
}

describe('LoginDialog platform choice', () => {
  it('starts the chosen OAuth region and enters the device-code step', async () => {
    const { IconResolverKey } = await import('@moonshot-ai/app-ui');
    const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
    const { default: i18n } = await import('../../src/renderer/i18n');
    const { default: LoginDialog } = await import('../../src/renderer/components/dialogs/LoginDialog.vue');
    const start = vi.fn<
      () => Promise<{
        flowId: string;
        provider: string;
        status: 'pending';
        verificationUri: string;
        verificationUriComplete: string;
        userCode: string;
        expiresIn: number;
        interval: number;
        expiresAt: string;
      }>
    >(() =>
      Promise.resolve({
        flowId: 'flow-1',
        provider: 'kimi',
        status: 'pending',
        verificationUri: 'https://example.test/device',
        verificationUriComplete: 'https://example.test/device?code=1',
        userCode: 'ABCD',
        expiresIn: 600,
        interval: 5,
        expiresAt: '2026-01-01T00:00:00.000Z',
      }),
    );
    const poll = vi.fn<() => Promise<null>>(() => Promise.resolve(null));
    const cancel = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const region = vi.fn<() => Promise<'global'>>(() => Promise.resolve('global'));
    const host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () =>
        h(LoginDialog, {
          onStartOAuthLogin: start,
          onPollOAuthLogin: poll,
          onCancelOAuthLogin: cancel,
          onGetOAuthRegion: region,
        }),
    });
    app.use(i18n);
    app.provide(KimiI18nKey, { t: (key: string) => key });
    app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
    app.mount(host);
    await flush();

    const cards = [...document.querySelectorAll<HTMLButtonElement>('.ui-action-card')];
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain('kimi.com');
    expect(cards[1]?.textContent).toContain('kimi.ai');

    clickCard(cards, 1);
    await flush();
    expect(start).toHaveBeenCalledWith('global');
    expect(document.body.textContent).toContain('Sign in via browser');
  });
});
