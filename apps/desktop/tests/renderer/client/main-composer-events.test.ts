import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerSendFlowHost, type SendFlowHost } from '../../../src/renderer/client/composables/sendFlowHost';
import { useComposerCommands } from '../../../src/renderer/client/composables/useComposerCommands';
import { useMainComposerEvents } from '../../../src/renderer/client/composables/useMainComposerEvents';
import { createMessageEdit } from '../../../src/renderer/client/composables/useMessageEdit';
import { usePromptSubmission } from '../../../src/renderer/client/composables/usePromptSubmission';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('events of the main composer', () => {
  const order: string[] = [];
  const record = (name: string) => async () => {
    order.push(name);
  };
  const openLogin = vi.fn();
  const openProviderSettings = vi.fn();
  const open = () => {
    const submit = vi.spyOn(usePromptSubmission(), 'submit').mockImplementation(record('submit'));
    const steer = vi.spyOn(usePromptSubmission(), 'steer').mockImplementation(record('steer'));
    const steerQueued = vi.spyOn(usePromptSubmission(), 'steerQueuedPrompt').mockImplementation(record('steerQueued'));
    const runCommand = vi.spyOn(useComposerCommands(), 'runCommand').mockImplementation(record('command'));
    const events = useMainComposerEvents({ onDispatch: () => order.push('dispatch') });
    return { events, submit, steer, steerQueued, runCommand };
  };

  beforeEach(() => {
    order.length = 0;
    openLogin.mockClear();
    openProviderSettings.mockClear();
    registerSendFlowHost({ openLogin, openProviderSettings } as unknown as SendFlowHost);
  });

  it('follows the transcript before it submits or steers, and hands the payload over unchanged', async () => {
    const { events, submit, steer } = open();
    const queued = { text: 'Run the tests', attachments: [], forceQueue: true };
    const steered = { text: 'Use 9090', attachments: [] };
    await events.submit(queued);
    await events.steer(steered);
    expect(order).toEqual(['dispatch', 'submit', 'dispatch', 'steer']);
    expect(submit).toHaveBeenCalledExactlyOnceWith(queued);
    expect(steer).toHaveBeenCalledExactlyOnceWith(steered);
  });

  it.each([
    { cmd: '/compact' },
    { cmd: '/compact keep the ports' },
    { cmd: '/tower status', delivery: 'steer' as const },
    { cmd: '/tower status', delivery: 'queue' as const },
  ])('follows the transcript for $cmd $delivery', async (command) => {
    const { events, runCommand } = open();
    const payload = { ...command, attachments: [] };
    await events.command(payload);
    expect(order).toEqual(['dispatch', 'command']);
    expect(runCommand).toHaveBeenCalledExactlyOnceWith(payload);
  });

  it.each(['/new', '/compacted'])('leaves the transcript where it is for %s', async (cmd) => {
    const { events } = open();
    await events.command({ cmd, attachments: [] });
    expect(order).toEqual(['command']);
  });

  it('steers a waiting message without moving the transcript', async () => {
    const { events, steerQueued } = open();
    await events.steerQueued('p1');
    expect(order).toEqual(['steerQueued']);
    expect(steerQueued).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('opens sign-in and model settings', () => {
    const { events } = open();
    events.login();
    expect(openLogin).toHaveBeenCalledTimes(1);
    expect(openProviderSettings).not.toHaveBeenCalled();
    events.configureModel();
    expect(openProviderSettings).toHaveBeenCalledTimes(1);
  });

  it('passes a failure on to the caller', async () => {
    const { events, submit } = open();
    submit.mockRejectedValue(new Error('broken'));
    await expect(events.submit({ text: 'Run the tests', attachments: [] })).rejects.toThrow('broken');
  });
});

describe('taking a sent message back to edit it', () => {
  const edit = { text: 'Move it to 9090', attachments: [{ kind: 'image' as const, url: 'https://files.example/f1' }], turnId: 't1' };
  const setup = (undone: { text: string } | null) => {
    const order: string[] = [];
    const composer = {
      loadComposerForEdit: vi.fn(() => {
        order.push('load');
        return true;
      }),
      isComposerEmpty: () => true,
      clearComposerAfterDispatch: vi.fn(),
      notifyUndone: vi.fn(() => {
        order.push('notify');
      }),
    };
    const undo = vi.fn(async () => {
      order.push('undo');
      return undone;
    });
    return { order, composer, undo, ...createMessageEdit({ host: () => ({ composer: () => composer }), undo }) };
  };

  it('undoes the turn, then loads the message and says so', async () => {
    const { order, composer, undo, editMessage } = setup({ text: 'Move it to 9090' });
    await editMessage(edit);
    expect(order).toEqual(['undo', 'load', 'notify']);
    expect(undo).toHaveBeenCalledExactlyOnceWith('t1');
    expect(composer.loadComposerForEdit).toHaveBeenCalledExactlyOnceWith(edit.text, edit.attachments, undefined, undefined);
  });

  it('leaves the composer alone when the turn could not be undone', async () => {
    const { order, editMessage } = setup(null);
    await editMessage(edit);
    expect(order).toEqual(['undo']);
  });

  it('cancels before undoing on the server when an oversized unsent draft cannot be backed up to history', async () => {
    const order: string[] = [];
    const composer = {
      backupComposerDraftForEdit: vi.fn(() => {
        order.push('backup');
        return false;
      }),
      loadComposerForEdit: vi.fn(() => {
        order.push('load');
        return true;
      }),
      isComposerEmpty: () => false,
      clearComposerAfterDispatch: vi.fn(),
      notifyUndone: vi.fn(() => {
        order.push('notify');
      }),
    };
    const undo = vi.fn(async () => {
      order.push('undo');
      return { text: edit.text };
    });
    const { editMessage } = createMessageEdit({ host: () => ({ composer: () => composer }), undo });

    await editMessage(edit);
    expect(order).toEqual(['backup']);
    expect(undo).not.toHaveBeenCalled();
    expect(composer.loadComposerForEdit).not.toHaveBeenCalled();
    expect(composer.notifyUndone).not.toHaveBeenCalled();
  });
});
