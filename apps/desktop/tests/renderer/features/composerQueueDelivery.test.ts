// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import type { PromptSubmission } from '../../../src/renderer/core/api';
import { cleanup, screen, settle } from './helpers/dom';
import { exchange, openConversation, restoreLayout, stubBrowser, userMessage } from './helpers/conversationRig';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

vi.hoisted(() => {
  localStorage.setItem('kimi-web.running-send-mode', 'queue');
});

afterEach(() => {
  cleanup();
  restoreLayout();
  vi.unstubAllGlobals();
});

it('uses the saved queue preference on the first Enter and steers the next message with Ctrl+Enter', async () => {
  stubBrowser();
  const requests: [string, PromptSubmission['delivery'], PromptSubmission['content']][] = [];
  const rig = await openConversation({
    turns: [exchange(0, 'Which file?', 'README.md')],
    api: {
      getWorkspaceTrust: async () => ({ trusted: true }),
      submitPrompt: async (id, input) => {
        requests.push([id, input.delivery, input.content]);
        return { promptId: input.promptId, userMessageId: input.promptId, acceptedAs: input.delivery ?? 'turn' };
      },
    },
  });
  rig.startTurn(1, [userMessage('u1', 'Read the file')]);
  rig.agentStatus({ status: 'running' });
  await settle();

  const field = screen.getByRole('combobox', { name: 'Message input' });
  const initialHint = field.getAttribute('aria-placeholder');

  async function send(text: string, ctrlKey = false) {
    field.focus();
    (field.querySelector('p') ?? field).textContent = text;
    await settle();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey, bubbles: true, cancelable: true }));
    await settle();
  }

  const first = [rig.sessionId, 'queue', [{ type: 'text', text: 'First queued item' }]];
  const next = [rig.sessionId, 'steer', [{ type: 'text', text: 'Immediate steer item' }]];
  await send('First queued item');
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  expect(requests).toEqual([first]);
  expect(initialHint).toContain('Press Enter to queue');

  await send('Immediate steer item', true);
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  await settle();
  expect(requests).toEqual([first, next]);
});
