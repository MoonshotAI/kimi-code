import { computed, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { useComposerSubmit, useSubmitDecision } from '../../../src/renderer/client/composables';
import type { PromptAttachment } from '../../../src/renderer/client/client';

function setup(draft: string) {
  const text = ref(draft);
  const gate = ref({ uploading: false, errored: false, missing: false });
  const attachments = ref<PromptAttachment[]>([]);
  const state = {
    sideChat: false,
    running: false,
    sending: false,
    mode: 'steer' as 'steer' | 'queue',
    blocked: false,
    disabled: false,
    deferReset: false,
    allowed: true,
    hasStaged: true,
  };
  const calls: string[] = [];
  const note = (name: string) => () => { calls.push(name); };
  const submit = vi.fn(() => { calls.push('submit'); });
  const steer = vi.fn(() => { calls.push('steer'); });
  const command = vi.fn(() => { calls.push('command'); });
  const pushWarning = vi.fn();
  const notifyAttachmentBlocked = vi.fn();
  const enterMode = vi.fn((mode: string) => { calls.push(`mode:${mode}`); });
  const runPluginSlashCommand = vi.fn(async (_command: string): Promise<unknown> => true);
  const findPluginSlashCommand = (value: string) => (value === '/plug' ? {} : undefined);
  const decision = useSubmitDecision({
    text,
    editor: () => null,
    isSideChat: () => state.sideChat,
    submitDisabled: () => state.disabled,
    sessionBlocked: () => state.blocked,
    context: () => ({ skills: [], skillsLoaded: true, working: state.running, running: state.running, queueLength: 0, goalMode: false, towerEnabled: true }),
    findPluginSlashCommand,
    pillGate: computed(() => gate.value) as never,
    submitAssembly: () => ({ promptAttachments: attachments.value, fileAttIds: [], mediaAttIds: [] }),
    rewriteForSubmit: (value) => value,
    hasStagedAttachments: () => state.hasStaged,
  });
  const actions = useComposerSubmit({
    text,
    editor: () => null,
    isSideChat: () => state.sideChat,
    running: () => state.running,
    sending: () => state.sending,
    runningSendMode: () => state.mode,
    sessionBlocked: () => state.blocked,
    deferReset: () => state.deferReset,
    beforeDispatch: () => state.allowed,
    resetEffects: { clearDraft: note('clear draft'), closeSlashMenu: () => {}, closeMentionMenu: () => {}, collapse: () => {} },
    pushHistory: (entry) => { calls.push(`history:${entry}`); },
    notePredictionSubmit: () => {},
    noteDefaultRunningSteerTriggered: note('steer tip'),
    enterMode,
    togglePluginDevMode: note('plugin dev'),
    findPluginSlashCommand,
    runPluginSlashCommand,
    pushWarning,
    notifyAttachmentBlocked,
    invalidCommandMessage: (value) => `bad ${value}`,
    dispatch: { submit, steer, command },
    activeEntries: computed(() => []),
    clearDraftAttachments: note('clear attachments'),
    forgetEntriesForHistory: () => {},
    persistPillsForDeparture: note('keep attachments'),
    preserveAttachmentPills: () => note('restore attachments'),
    ...decision,
  });
  return { text, gate, attachments, state, calls, submit, steer, command, pushWarning, notifyAttachmentBlocked, runPluginSlashCommand, ...decision, ...actions };
}

describe('sending from the composer', () => {
  it('remembers the message and empties the input before handing it over', () => {
    const rig = setup(' Fix the build ');
    rig.submitComposer();
    expect(rig.calls).toEqual(['history:Fix the build', 'clear draft', 'clear attachments', 'submit']);
    expect(rig.submit).toHaveBeenCalledWith(expect.objectContaining({ text: 'Fix the build', restoreText: 'Fix the build' }));
    expect(rig.text.value).toBe('');
  });

  it('keeps the input until the owner confirms, when the reset is deferred', () => {
    const rig = setup('Side question');
    rig.state.deferReset = true;
    rig.state.sideChat = true;
    rig.submitComposer();
    expect(rig.calls).toEqual(['history:Side question', 'submit']);
    expect(rig.text.value).toBe('Side question');
    rig.clearAfterDispatch();
    expect(rig.text.value).toBe('');
  });

  it.each([
    ['uploading'],
    ['errored'],
    ['missing'],
  ] as const)('holds the message back and allows feedback while an attachment is %s', (reason) => {
    const rig = setup('Read this');
    rig.gate.value = { ...rig.gate.value, [reason]: true };
    expect(rig.canSend.value).toBe(true);
    rig.submitComposer();
    rig.sendWhileRunning('queue');
    expect(rig.calls).toEqual([]);
    expect(rig.text.value).toBe('Read this');
    expect(rig.notifyAttachmentBlocked).toHaveBeenCalledTimes(2);

    rig.text.value = '';
    rig.state.hasStaged = false;
    expect(rig.canSend.value).toBe(false);
  });

  it.each([
    ['the project is not trusted', (rig: ReturnType<typeof setup>) => { rig.state.blocked = true; }],
    ['the host refuses', (rig: ReturnType<typeof setup>) => { rig.state.allowed = false; }],
  ])('leaves the draft alone when %s', (_reason, block) => {
    const rig = setup('Fix the build');
    block(rig);
    rig.submitComposer();
    rig.sendWhileRunning('steer');
    expect(rig.calls).toEqual([]);
    expect(rig.text.value).toBe('Fix the build');
  });

  it('warns about an argument that a command does not take and keeps the text', () => {
    const rig = setup('/new please');
    rig.submitComposer();
    expect(rig.pushWarning).toHaveBeenCalledWith({ severity: 'warning', title: 'bad /new' });
    expect(rig.calls).toEqual([]);
    expect(rig.text.value).toBe('/new please');
  });
});

describe('sending while a turn is running', () => {
  it('steers or queues by the chosen mode', () => {
    const steering = setup('Also this');
    steering.state.running = true;
    steering.submitComposer();
    expect(steering.calls.slice(-2)).toEqual(['steer tip', 'steer']);

    const queueing = setup('Also this');
    queueing.state.running = true;
    queueing.state.mode = 'queue';
    queueing.submitComposer();
    expect(queueing.submit).toHaveBeenCalledWith(expect.objectContaining({ text: 'Also this', forceQueue: true }));
    expect(queueing.steer).not.toHaveBeenCalled();
  });

  it('takes the other path when asked to, but not while a send is on its way', () => {
    const rig = setup('Also this');
    rig.state.running = true;
    rig.state.sending = true;
    rig.sendWhileRunning('queue');
    expect(rig.calls).toEqual([]);
    rig.state.sending = false;
    rig.sendWhileRunning('queue');
    expect(rig.submit).toHaveBeenCalledWith(expect.objectContaining({ forceQueue: true }));
  });
});

describe('commands in the composer', () => {
  it('keeps the attachments of a draft that only switches a mode', () => {
    const rig = setup('/plan');
    rig.submitComposer();
    expect(rig.calls).toEqual(['history:/plan', 'clear draft', 'mode:plan', 'restore attachments']);
  });

  it('leaves the attachments behind for the next session on /new', () => {
    const rig = setup('/new');
    rig.submitComposer();
    expect(rig.calls).toEqual(['history:/new', 'clear draft', 'keep attachments', 'command']);
  });

  it('still allows a command that does not need the project when it is not trusted', () => {
    const rig = setup('/plan');
    rig.state.blocked = true;
    expect(rig.canSend.value).toBe(true);
    rig.submitComposer();
    expect(rig.calls).toContain('mode:plan');
  });

  it('runs a plugin command at once and shows why it failed', async () => {
    const rig = setup('/plug');
    rig.gate.value = { uploading: true, errored: false, missing: false };
    rig.runPluginSlashCommand.mockRejectedValueOnce(new Error('sandbox is down'));
    expect(rig.canSend.value).toBe(true);
    rig.submitComposer();
    expect(rig.runPluginSlashCommand).toHaveBeenCalledWith('/plug');
    await vi.waitFor(() => expect(rig.pushWarning).toHaveBeenCalledWith({ severity: 'warning', title: 'sandbox is down' }));
    expect(rig.command).not.toHaveBeenCalled();
  });
});
