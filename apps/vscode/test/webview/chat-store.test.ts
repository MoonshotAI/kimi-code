import './setup';
import { beforeEach, describe, expect, it, mock } from 'bun:test';

import type { UIStreamEvent } from '../../shared/types';

const bridge = {
  abortChat: mock(() => Promise.resolve({ aborted: true })),
  streamChat: mock(() => Promise.resolve({ done: true })),
  trackFiles: mock(() => Promise.resolve([])),
  checkFilesExist: mock(() => Promise.resolve({})),
  respondApproval: mock(() => Promise.resolve({ ok: true })),
  respondQuestion: mock(() => Promise.resolve({ ok: true })),
  resetSession: mock(() => Promise.resolve({ ok: true })),
  clearTrackedFiles: mock(() => Promise.resolve({ ok: true })),
  on: () => () => undefined,
};

void mock.module('@/services', () => ({ bridge, Events: { StreamEvent: 'streamEvent' } }));
void mock.module('@/components/ui/sonner', () => ({
  toast: { error: mock(() => {}), warning: mock(() => {}) },
}));

const { useChatStore } = await import('../../webview-ui/src/stores/chat.store');

const PROMPT = 'Summarize the deploy.';

function turn(...outcome: UIStreamEvent[]): UIStreamEvent[] {
  return [
    { type: 'TurnBegin', payload: { user_input: PROMPT, turnIndex: 0 } },
    { type: 'StepBegin', payload: { n: 1 } },
    { type: 'ContentPart', payload: { type: 'text', text: 'Partial summary' } },
    ...outcome,
  ];
}

const FAILED: UIStreamEvent = {
  type: 'error',
  code: 'provider.api_error',
  message: 'Service temporarily unavailable.',
  detail: 'The example service refused this request.',
  phase: 'runtime',
};

beforeEach(() => {
  bridge.abortChat.mockReset();
  bridge.streamChat.mockReset();
  bridge.trackFiles.mockReset();
  bridge.abortChat.mockResolvedValue({ aborted: true });
  bridge.streamChat.mockResolvedValue({ done: true });
  bridge.trackFiles.mockResolvedValue([]);
});

describe('chat store (restores a resumed session into the Webview)', () => {
  it('lets Retry resend the prompt of a restored failed last turn', async () => {
    const store = useChatStore.getState();
    await store.loadSession('session-1', turn(FAILED));

    expect(useChatStore.getState().messages.at(-1)?.inlineError).toEqual({
      code: 'provider.api_error',
      message: 'Service temporarily unavailable.',
      detail: 'The example service refused this request.',
    });

    useChatStore.getState().retryLastMessage();

    expect(bridge.streamChat).toHaveBeenCalledWith(PROMPT, '', expect.anything(), false, 'session-1');
    expect(useChatStore.getState()).toMatchObject({
      isStreaming: true,
      messages: [
        { role: 'user', content: PROMPT },
        { role: 'assistant', inlineError: undefined },
      ],
    });
  });

  it('leaves nothing to retry when the restored last turn completed', async () => {
    await useChatStore.getState().loadSession(
      'session-1',
      turn({
        type: 'stream_complete',
        result: { status: 'finished' },
      }),
    );

    useChatStore.getState().retryLastMessage();

    expect(useChatStore.getState().pendingInput).toBeNull();
    expect(bridge.streamChat).not.toHaveBeenCalled();
  });
});
