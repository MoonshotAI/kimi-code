// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { OpenThreadLinkKey } from '../../../../src/renderer/core/contracts';
import ComposerText from '../../../../src/renderer/editor/transcript/ComposerText.vue';
import { truncateMentionName } from '../../../../src/renderer/editor/features/mention/pill';

const TITLE = 'Decide how long deleted libraries stay in the trash';
let app: App | null = null;
let host: HTMLDivElement;

afterEach(() => {
  app?.unmount();
  host.remove();
});

it('draws a mentioned thread as a pill with its icon and title, without @, and opens it on a click', () => {
  const open = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(ComposerText, { text: `[${TITLE}](kimi-code://threads/t1) and [a.ts](/src/a.ts)` }) });
  app.provide(OpenThreadLinkKey, () => open);
  app.mount(host);

  const thread = host.querySelector<HTMLElement>('.mention-thread')!;
  expect(thread.querySelector('.mention-pill-name')!.textContent).toBe(truncateMentionName(TITLE));
  expect(thread.textContent).not.toContain('@');
  expect(thread.dataset.mentionName).toBe(TITLE);
  expect(thread.querySelector('.mention-pill-icon svg')).not.toBeNull();
  expect(thread.getAttribute('role')).toBe('button');
  expect(host.querySelector('.mention-file .mention-pill-icon')).not.toBeNull();
  thread.click();
  expect(open.mock.calls[0]?.[0]).toBe('t1');
});
