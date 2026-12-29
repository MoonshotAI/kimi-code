// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import TurnFailedCard from '../../../src/renderer/features/chat/TurnFailedCard.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

const error = {
  code: 'provider.auth_error',
  message: 'Stored token for "kimi-code" was rejected; re-login required.',
  statusCode: 401,
};

async function mount(props: Record<string, unknown>): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(TurnFailedCard, { error, ...props }) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();
  return host;
}

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
});

describe('TurnFailedCard', () => {
  it('offers to continue and shows the provider message by default', async () => {
    const onResume = vi.fn();
    const onRelogin = vi.fn();
    const el = await mount({ onResume, onRelogin });

    expect(el.querySelector('.tf-sub')?.textContent).toContain('re-login required');
    expect(el.querySelector('.tf-meta')?.textContent).toBe('provider.auth_error · HTTP 401');
    const button = el.querySelector('button');
    expect(button?.textContent?.trim()).toBe('继续');
    button?.click();

    expect(onResume).toHaveBeenCalledOnce();
    expect(onRelogin).not.toHaveBeenCalled();
  });

  it('offers to sign in again, in the user\'s language, when the login was rejected', async () => {
    const onResume = vi.fn();
    const onRelogin = vi.fn();
    const el = await mount({ relogin: true, onResume, onRelogin });

    expect(el.querySelector('.tf-sub')?.textContent).toBe(
      'Kimi 账号的登录已失效，重新登录后才能继续使用 Kimi 模型。',
    );
    const buttons = el.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent?.trim()).toBe('重新登录');
    buttons[0]?.click();

    expect(onRelogin).toHaveBeenCalledOnce();
    expect(onResume).not.toHaveBeenCalled();
  });

  it('shows no action on a read-only transcript', async () => {
    const el = await mount({ relogin: true, readOnly: true });

    expect(el.querySelector('button')).toBeNull();
  });
});
