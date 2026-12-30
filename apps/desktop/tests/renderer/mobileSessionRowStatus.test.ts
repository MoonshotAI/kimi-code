// @vitest-environment jsdom
import { createApp, defineComponent, h, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../../src/renderer/core/client/types';
import { sessionStatusEntry, type SessionDisplayStatus } from '../../src/renderer/core/lib';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import MobileSessionRow from '../../src/renderer/components/mobile/MobileSessionRow.vue';

let app: App | null = null;
let host: HTMLDivElement;

function session(status: SessionDisplayStatus): Session {
  const input: Omit<Parameters<typeof sessionStatusEntry>[0], 'approvalCount' | 'questionCount'> = {
    busy: status === 'running',
    unread: status === 'unread',
    pendingInteraction:
      status === 'awaiting-approval' ? 'approval' : status === 'awaiting-question' ? 'question' : 'none',
    lastTurnReason: status === 'aborted' ? 'failed' : undefined,
  };
  return {
    id: `s-${status}`,
    title: `Session ${status}`,
    time: '5m',
    ...input,
    ...sessionStatusEntry(input),
    updatedAt: '2026-12-24T00:00:00.000Z',
  };
}

function mountRow(row: Session, locale: 'en' | 'zh' = 'zh'): void {
  app = createApp({ render: () => h(MobileSessionRow, { session: row }) });
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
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

describe('MobileSessionRow unified display status', () => {
  it('shows separate approval and question labels matching the desktop row', () => {
    mountRow(session('awaiting-approval'));
    expect(host.querySelector('.tag-warn')?.textContent).toBe('待授权');
    expect(host.querySelector('.s-time')).toBeNull();

    app?.unmount();
    mountRow(session('awaiting-question'));
    expect(host.querySelector('.tag-info')?.textContent).toBe('待回答');
    expect(host.querySelector('.tag-warn')).toBeNull();
  });

  it('shows the running spinner, aborted badge, unread dot and idle timestamp for their states', () => {
    mountRow(session('running'));
    expect(host.querySelector('.tag-run .mini-spin')).not.toBeNull();
    expect(host.querySelector('.tag-run')?.getAttribute('aria-label')).toBe('运行中');
    expect(host.querySelector('.s-unread-dot')).toBeNull();

    app?.unmount();
    mountRow(session('aborted'));
    expect(host.querySelector('.tag-danger')?.textContent).toBe('失败');
    expect(host.querySelector('.s-unread-dot')).toBeNull();

    app?.unmount();
    mountRow(session('unread'));
    expect(host.querySelector('.s-unread-dot')).not.toBeNull();
    expect(host.querySelector('.s-time')).toBeNull();

    app?.unmount();
    mountRow(session('idle'));
    expect(host.querySelector('.s-time')?.textContent).toBe('5m');
  });

  it('uses the shared English status labels', () => {
    mountRow(session('aborted'), 'en');
    expect(host.querySelector('.tag-danger')?.textContent).toBe('Failed');

    app?.unmount();
    mountRow(session('awaiting-approval'), 'en');
    expect(host.querySelector('.tag-warn')?.textContent).toBe('Approve');

    app?.unmount();
    mountRow(session('awaiting-question'), 'en');
    expect(host.querySelector('.tag-info')?.textContent).toBe('Answer');
  });
});
