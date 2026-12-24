// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { OpenThreadLinkKey } from '@moonshot-ai/app-core/contracts';
import ComposerText from '../../src/transcript/ComposerText.vue';

const TITLE = 'Decide how long deleted libraries stay in the trash';
let app: App | null = null;
let host: HTMLDivElement;

afterEach(() => {
  app?.unmount();
  host.remove();
});

it('writes a mentioned thread as @ and its whole title, and opens it on a click', () => {
  const open = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(ComposerText, { text: `[${TITLE}](kimi-code://threads/t1) and [a.ts](/src/a.ts)` }) });
  app.provide(OpenThreadLinkKey, () => open);
  app.mount(host);

  const thread = host.querySelector<HTMLElement>('.mention-thread')!;
  expect(thread.textContent).toBe(`@${TITLE}`);
  expect(thread.querySelector('.mention-pill-icon')).toBeNull();
  expect(host.querySelector('.mention-file .mention-pill-icon')).not.toBeNull();
  thread.click();
  expect(open.mock.calls[0]?.[0]).toBe('t1');
});
