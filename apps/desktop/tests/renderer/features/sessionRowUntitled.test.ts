// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../../../src/renderer/core/client/types';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import { clientPinia } from '../../../src/renderer/client/stores';
import SessionRow from '../../../src/renderer/features/SessionRow.vue';

let app: App | null = null;
let host: HTMLDivElement;

function mountRow(title: string, locale: 'en' | 'zh'): void {
  const session = { id: 's1', title, time: '1m', busy: false, pendingInteraction: 'none' } as Session;
  app = createApp({ render: () => h(SessionRow, { session, active: false }) });
  app.use(clientPinia);
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('SessionRow untitled session', () => {
  it.each([
    ['en', '', 'New session'],
    ['zh', '', '新会话'],
    ['en', '   ', 'New session'],
  ] as const)('shows a placeholder for a session without a title (%s, %j)', (locale, title, placeholder) => {
    mountRow(title, locale);

    const label = host.querySelector('.t');
    expect(label?.textContent).toBe(placeholder);
    expect(label?.classList.contains('untitled')).toBe(true);
  });

  it('shows the real title without the placeholder style', () => {
    mountRow('Fix the login redirect', 'en');

    const label = host.querySelector('.t');
    expect(label?.textContent).toBe('Fix the login redirect');
    expect(label?.classList.contains('untitled')).toBe(false);
  });
});
