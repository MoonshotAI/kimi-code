// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../../../src/renderer/core/client/types';
import { createKimiI18n } from '../../../src/renderer/i18n';
import SessionRow from '../../../src/renderer/features/SessionRow.vue';
import SessionPullRequestState from '../../../src/renderer/features/worktree/SessionPullRequestState.vue';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('PR status badge', () => {
  it.each([
    ['open', 'Open'],
    ['MERGED', 'Merged'],
    ['closed', 'Closed'],
    ['draft', 'Draft'],
    ['archived', 'Unknown'],
  ])('maps state %s to its pr-* class and label', async (state, label) => {
    app = createApp({ render: () => h(SessionPullRequestState, { state }) });
    app.mount(host);
    await nextTick();
    const badge = host.querySelector('.spr-state');
    expect(badge?.textContent).toBe(label);
    expect(badge?.classList.contains(`pr-${label.toLowerCase()}`)).toBe(true);
  });

  it('normalizes uppercase PR states on the SessionRow tag so merged keeps its accent class', async () => {
    const row = {
      id: 's-pr',
      title: 'PR session',
      time: '1m',
      busy: false,
      pendingInteraction: 'none',
      updatedAt: '2026-01-01T00:00:00.000Z',
      cwdLabel: 'repo',
      pullRequest: { number: 42, state: 'MERGED', url: 'https://example.com/pr/42' },
    } as unknown as Session;
    app = createApp({ render: () => h(SessionRow, { session: row, active: false }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
    const tag = host.querySelector('.pr');
    expect(tag?.classList.contains('pr--merged')).toBe(true);
    expect(tag?.textContent).toContain('#42');
  });
});
