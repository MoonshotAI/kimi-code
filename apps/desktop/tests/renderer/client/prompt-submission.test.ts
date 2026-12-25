import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PromptEnvelopeContent, SendOutcome } from '../../../src/renderer/client/client';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createPromptSubmission, type PromptSubmissionDeps } from '../../../src/renderer/client/composables/usePromptSubmission';
import { createSendDrafts } from '../../../src/renderer/client/composables/useSendDrafts';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { draftStorageKey } from '../../../src/renderer/core/lib';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  let composerText = '';
  const composer = {
    loadComposerForEdit: vi.fn((text: string) => {
      composerText = text;
      return true;
    }),
    isComposerEmpty: () => composerText === '',
    clearComposerAfterDispatch: vi.fn(() => { composerText = ''; }),
  };
  const host = {
    composer: () => composer,
    openWorkspaceDialog: vi.fn(),
    holdSubmitForWorkspace: vi.fn(),
    dropHeldSubmit: vi.fn(),
  };
  const drafts = createSendDrafts({ host: () => host });
  const gates = {
    passChatGate: vi.fn(async () => true),
    passAuthGate: vi.fn(async () => true),
    confirmAddWorkspace: vi.fn(async () => true),
  };
  const pipeline = {
    createPromptEnvelope: (input: PromptEnvelopeContent) => ({
      text: input.text,
      snapshot: input.snapshot,
      attachments: input.attachments ?? [],
      skills: input.skills ?? [],
    }),
    startSessionAndSendPrompt: vi.fn<PromptSubmissionDeps['pipeline']['startSessionAndSendPrompt']>(
      async () => ({ sessionId: 'created', promptRejected: false }),
    ),
    sendPrompt: vi.fn(async (): Promise<SendOutcome> => 'ok'),
    steerPrompt: vi.fn(async (): Promise<SendOutcome> => 'ok'),
    steerQueued: vi.fn(async () => 'ok' as const),
    continueSession: vi.fn(async () => 'ok' as const),
    wouldEnqueuePrompt: vi.fn(() => false),
    wouldSteerPrompt: vi.fn(() => false),
  };
  const submission = createPromptSubmission({ host: () => host, drafts, gates, pipeline });
  return { composer, host, drafts, gates, pipeline, submission, type: (text: string) => { composerText = text; }, text: () => composerText };
}

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => Array.from(data.keys()).at(index) ?? null,
    removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, value); },
  };
}

const payload = (text: string) => ({ text, attachments: [] });

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage());
  initClientApi(createFakeKimiWebApi({} as never));
  sessionsStore().setActiveSessionId('s1');
});

afterEach(() => {
  sessionsStore().setActiveSessionId(undefined);
  workspacesStore().activeWorkspaceId = null;
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('submit', () => {
  it('clears the composer before the server answers', async () => {
    const { submission, pipeline, type, text } = setup();
    const sent = deferred<SendOutcome>();
    pipeline.sendPrompt.mockReturnValue(sent.promise);
    type('hello');

    const done = submission.submit({ ...payload('hello'), editText: 'hello edit' });
    await vi.waitFor(() => expect(pipeline.sendPrompt).toHaveBeenCalledOnce());

    expect(text()).toBe('');
    expect(pipeline.sendPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'hello' }),
      'hello edit',
      { recoverConflicts: true, forceQueue: undefined },
    );
    sent.resolve('ok');
    await done;
    expect(text()).toBe('');
  });

  it('leaves the composer alone for a message that was not written there, sent or not', async () => {
    const { submission, pipeline, composer, gates, type, text } = setup();
    type('half a thought');
    await submission.submit({ ...payload('Merge PR 12 into main'), preserveDraft: true });
    expect(pipeline.sendPrompt).toHaveBeenCalledWith(expect.objectContaining({ text: 'Merge PR 12 into main' }), undefined, expect.anything());
    expect(gates.passAuthGate).toHaveBeenCalledWith(expect.anything(), true);
    expect(composer.clearComposerAfterDispatch).not.toHaveBeenCalled();
    expect(text()).toBe('half a thought');

    type('');
    pipeline.sendPrompt.mockResolvedValueOnce('rejected');
    await submission.submit({ ...payload('Merge PR 12 into main'), preserveDraft: true });
    expect(text()).toBe('');
  });

  it('ignores a second submit while the first is still being checked', async () => {
    const { submission, gates, pipeline } = setup();
    const checked = deferred<boolean>();
    gates.passAuthGate.mockReturnValueOnce(checked.promise);

    const first = submission.submit(payload('one'));
    await submission.submit(payload('two'));
    await submission.steer(payload('three'));
    checked.resolve(true);
    await first;

    expect(pipeline.sendPrompt).toHaveBeenCalledOnce();
    expect(pipeline.sendPrompt).toHaveBeenCalledWith(expect.objectContaining({ text: 'one' }), undefined, expect.anything());
    expect(pipeline.steerPrompt).not.toHaveBeenCalled();
  });

  it('accepts the next submit while the previous one waits for the server', async () => {
    const { submission, pipeline } = setup();
    const first = deferred<SendOutcome>();
    const second = deferred<SendOutcome>();
    pipeline.sendPrompt.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const one = submission.submit(payload('one'));
    await vi.waitFor(() => expect(pipeline.sendPrompt).toHaveBeenCalledTimes(1));
    const two = submission.submit(payload('two'));
    await vi.waitFor(() => expect(pipeline.sendPrompt).toHaveBeenCalledTimes(2));

    first.resolve('ok');
    second.resolve('ok');
    await Promise.all([one, two]);
  });

  it('frees the lock when a check throws', async () => {
    const { submission, gates, pipeline } = setup();
    gates.passAuthGate.mockRejectedValueOnce(new Error('offline'));

    await expect(submission.submit(payload('one'))).rejects.toThrow('offline');
    await submission.submit(payload('two'));

    expect(pipeline.sendPrompt).toHaveBeenCalledOnce();
  });

  it.each(['rejected', 'stopped'] as const)('restores the draft when the send is %s', async (outcome) => {
    const { submission, pipeline, text } = setup();
    pipeline.sendPrompt.mockResolvedValue(outcome);

    await submission.submit({ ...payload('sent text'), restoreText: 'typed text' });

    expect(text()).toBe('typed text');
  });

  it('does not restore an older failed draft after a newer send', async () => {
    const { submission, pipeline, text } = setup();
    const first = deferred<SendOutcome>();
    pipeline.sendPrompt.mockReturnValueOnce(first.promise);

    const one = submission.submit(payload('one'));
    await vi.waitFor(() => expect(pipeline.sendPrompt).toHaveBeenCalledOnce());
    await submission.submit(payload('two'));
    first.resolve('rejected');
    await one;

    expect(text()).toBe('');
  });

  it('still restores a failed draft after a newer message was only queued', async () => {
    const { submission, pipeline, text } = setup();
    const first = deferred<SendOutcome>();
    pipeline.sendPrompt.mockReturnValueOnce(first.promise).mockResolvedValueOnce('queued');

    const one = submission.submit(payload('one'));
    await vi.waitFor(() => expect(pipeline.sendPrompt).toHaveBeenCalledOnce());
    pipeline.wouldEnqueuePrompt.mockReturnValue(true);
    await submission.submit(payload('two'));
    first.resolve('rejected');
    await one;

    expect(text()).toBe('one');
  });

  it('saves a failed draft to its own session after the user switches away', async () => {
    const { submission, pipeline, composer } = setup();
    pipeline.sendPrompt.mockImplementation(async () => {
      sessionsStore().setActiveSessionId('s2');
      return 'rejected';
    });

    await submission.submit(payload('for s1'));

    expect(composer.loadComposerForEdit).not.toHaveBeenCalled();
    expect(localStorage.getItem(draftStorageKey('s1'))).toBe('for s1');
    expect(localStorage.getItem(draftStorageKey('s2'))).toBeNull();
  });

  it('does not send into another session when the user switches during the check', async () => {
    const { submission, gates, pipeline } = setup();
    gates.passAuthGate.mockImplementation(async () => {
      sessionsStore().setActiveSessionId('s2');
      return true;
    });

    await submission.submit(payload('for s1'));

    expect(pipeline.sendPrompt).not.toHaveBeenCalled();
    expect(localStorage.getItem(draftStorageKey('s1'))).toBe('for s1');
  });

  it('holds the prompt and asks for a workspace when there is none', async () => {
    sessionsStore().setActiveSessionId(undefined);
    const { submission, host, gates, pipeline } = setup();

    await submission.submit({ ...payload('first'), restoreText: 'typed' });

    expect(host.holdSubmitForWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.objectContaining({ text: 'first' }), restoreText: 'typed' }),
    );
    expect(host.openWorkspaceDialog).toHaveBeenCalledOnce();
    expect(host.dropHeldSubmit).not.toHaveBeenCalled();

    gates.confirmAddWorkspace.mockResolvedValue(false);
    await submission.submit(payload('second'));
    expect(host.dropHeldSubmit).toHaveBeenCalledOnce();
    expect(pipeline.startSessionAndSendPrompt).not.toHaveBeenCalled();
  });
});

describe('steer', () => {
  it('steers the running turn and restores a rejected draft', async () => {
    const { submission, pipeline, text } = setup();
    pipeline.steerPrompt.mockResolvedValue('rejected');

    await submission.steer({ ...payload('nudge'), restoreText: 'typed nudge' });

    expect(pipeline.steerPrompt).toHaveBeenCalledWith(expect.objectContaining({ text: 'nudge' }), 'typed nudge');
    expect(text()).toBe('typed nudge');
  });

  it('restores the draft when the chat is not ready', async () => {
    const { submission, gates, pipeline, text } = setup();
    gates.passChatGate.mockResolvedValue(false);

    await submission.steer(payload('nudge'));

    expect(pipeline.steerPrompt).not.toHaveBeenCalled();
    expect(text()).toBe('nudge');
  });

  it('steers a queued message only while its session stays open', async () => {
    const { submission, gates, pipeline } = setup();
    await submission.steerQueuedPrompt('p1');
    expect(pipeline.steerQueued).toHaveBeenCalledExactlyOnceWith('p1');

    gates.passChatGate.mockImplementation(async () => {
      sessionsStore().setActiveSessionId('s2');
      return true;
    });
    await submission.steerQueuedPrompt('p2');
    expect(pipeline.steerQueued).toHaveBeenCalledOnce();
  });
});

describe('continueActiveSession', () => {
  it('continues the open session once the chat is ready', async () => {
    const { submission, gates, pipeline } = setup();
    gates.passChatGate.mockResolvedValueOnce(false);
    await submission.continueActiveSession();
    expect(pipeline.continueSession).not.toHaveBeenCalled();

    await submission.continueActiveSession();
    expect(pipeline.continueSession).toHaveBeenCalledExactlyOnceWith('s1');
  });
});
