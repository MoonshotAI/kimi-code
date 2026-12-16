// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi, startKimiClient, useKimiWebClient } from '@moonshot-ai/app-client/client';
import { clientPinia, promptStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import { appSession, createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import { createComposerSnapshot, textToDoc } from '@moonshot-ai/app-composer/model';
import { createKimiI18n } from '@moonshot-ai/app-i18n';

import Composer from '../src/composer/Composer.vue';

it('accepts the next queue shortcut once the server lists the previous prompt, before its HTTP reply', async () => {
  const measurement = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: (value: string) => ({ width: value.length * 8 }),
  } as CanvasRenderingContext2D);
  const sid = 'queue-receipt';
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const submitPrompt = vi.fn(async (_id: string, request: { promptId: string }) => {
    await pending;
    return { promptId: request.promptId, userMessageId: request.promptId, status: 'queued' as const, acceptedAs: 'queue' as const };
  });
  initClientApi(createFakeKimiWebApi({ submitPrompt }));
  const stop = startKimiClient();
  const client = useKimiWebClient();
  const host = document.createElement('div');
  document.body.append(host);
  const submit = vi.fn((payload: { text: string; forceQueue?: boolean }) =>
    client.sendPrompt(client.createPromptEnvelope({ text: payload.text }), undefined, { forceQueue: payload.forceQueue }));
  const app = createApp({ render: () => h(Composer, {
    ref: 'composer', onSubmit: submit,
  }) });
  app.use(clientPinia);
  app.use(createKimiI18n({ locale: 'en' }));
  sessionsStore().setSessions([appSession({ id: sid })]);
  sessionsStore().setActiveSessionId(sid);
  const first = client.sendPrompt(client.createPromptEnvelope({ text: 'First queued message.' }), undefined, { forceQueue: true });
  try {
    await vi.waitFor(() => expect(submitPrompt).toHaveBeenCalledOnce());
    const promptId = submitPrompt.mock.calls[0]![1].promptId;
    const root = app.mount(host);
    await nextTick();
    const composer = root.$refs['composer'] as InstanceType<typeof Composer>;
    const text = 'Second queued message.';
    composer.loadForEdit(text, createComposerSnapshot(textToDoc(text), [], []));
    await nextTick();
    const input = host.querySelector('[aria-label="Message input"]')!;
    const queue = (repeat = false) => input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', ctrlKey: true, repeat, bubbles: true, cancelable: true,
    }));
    const item = { promptId, content: [{ type: 'text' as const, text: 'First queued message.' }], createdAt: new Date().toISOString() };
    promptStore().setQueue('other', [item]);
    promptStore().setQueue(sid, [{ ...item, promptId: 'unrelated' }]);
    await nextTick();
    queue();
    expect(submit).not.toHaveBeenCalled();
    promptStore().setQueue(sid, [item]);
    await nextTick();
    expect(client.inFlight.value).toBe(true);
    expect(client.queued.value.map(entry => entry.id)).toEqual([promptId]);
    queue(true);
    expect(submit).not.toHaveBeenCalled();
    queue();
    expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text, forceQueue: true }));
    await vi.waitFor(() => expect(submitPrompt).toHaveBeenCalledTimes(2));
    const secondId = submitPrompt.mock.calls[1]![1].promptId;
    expect(secondId).not.toBe(promptId);
    expect(promptStore().serverHasQueuedPendingSubmissions(sid)).toBe(false);
    promptStore().setQueue(sid, [item, { ...item, promptId: secondId, content: [{ type: 'text', text }] }]);
    expect(client.queued.value.map(entry => entry.text)).toEqual(['First queued message.', text]);
    expect(promptStore().serverHasQueuedPendingSubmissions(sid)).toBe(true);
  } finally {
    release();
    await Promise.all([first, ...submit.mock.results.map(result => result.value)]);
    app.unmount();
    host.remove();
    sessionsStore().setActiveSessionId(undefined);
    sessionsStore().setSessions([]);
    promptStore().forgetPromptState(sid);
    promptStore().forgetPromptState('other');
    stop();
    resetClientApi();
    measurement.mockRestore();
  }
});
