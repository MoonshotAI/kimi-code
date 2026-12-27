// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App, type Ref } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { AgentMember } from '../../../src/renderer/core/client/types';
import BashTaskPanel from '../../../src/renderer/features/chat/BashTaskPanel.vue';

let app: App | undefined;
let host: HTMLDivElement;
const writeText = vi.fn(async (_text: string) => {});
const command = 'printf "ready\\n"\nprintf "done\\n"';
const output = ['bg-line-1', 'bg-line-2', 'bg-line-3', 'bg-done'];

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
});

async function mount(member: Ref<AgentMember>): Promise<void> {
  app = createApp({ render: () => h(BashTaskPanel, { member: member.value }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();
}

it('copies the complete task output and exact command', async () => {
  await mount(ref<AgentMember>({ id: 'bash-1', name: 'Long job', phase: 'completed', status: 'completed', prompt: command, outputLines: output }));
  host.querySelector<HTMLButtonElement>('button[aria-label="Copy output"]')!.click();
  await vi.waitFor(() => expect(writeText).toHaveBeenNthCalledWith(1, output.join('\n')));
  host.querySelector<HTMLButtonElement>('button[aria-label="Copy command"]')!.click();
  await vi.waitFor(() => expect(writeText).toHaveBeenNthCalledWith(2, command));
  expect(writeText).toHaveBeenCalledTimes(2);
});

it('replaces the waiting state with the streamed task output', async () => {
  const member = ref<AgentMember>({ id: 'bash-1', name: 'Long job', phase: 'working', status: 'running', prompt: command, outputLines: [] });
  await mount(member);
  expect(host.textContent).toContain('Waiting for output…');
  expect(host.querySelector('button[aria-label="Copy output"]')).toBeNull();
  member.value = { ...member.value, outputLines: output };
  await nextTick();
  expect([...host.querySelectorAll('[data-row-key="output"] > div')].map(line => line.textContent)).toEqual(output);
  expect(host.textContent).not.toContain('Waiting for output…');
  expect(host.querySelector('button[aria-label="Copy output"]')).not.toBeNull();
});

