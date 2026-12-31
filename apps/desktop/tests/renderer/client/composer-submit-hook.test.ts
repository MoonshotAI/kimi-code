import { computed, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { useComposerSubmit, useSubmitDecision } from '../../../src/renderer/client/composables';
import type { PromptAttachment } from '../../../src/renderer/client/client';

function setup(draft: string, skills: { name: string; description: string; path?: string }[] = [], pills: { name: string; path: string }[] = []) {
  const editor = () => (pills.length === 0 ? null : { getSkillMentions: () => pills, getSnapshot: () => undefined }) as never;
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
    goal: false,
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
    editor,
    isSideChat: () => state.sideChat,
    submitDisabled: () => state.disabled,
    sessionBlocked: () => state.blocked,
    context: () => ({ skills, skillsLoaded: true, working: state.running, running: state.running, queueLength: 0, goalMode: state.goal, towerEnabled: true }),
    findPluginSlashCommand,
    pillGate: computed(() => gate.value) as never,
    submitAssembly: () => ({ promptAttachments: attachments.value, fileAttIds: [], mediaAttIds: [] }),
    rewriteForSubmit: (value) => value,
    hasStagedAttachments: () => state.hasStaged,
  });
  const actions = useComposerSubmit({
    text,
    editor,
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
    unknownSkillMessage: (value) => `no skill ${value}`,
    needsIdleMessage: (value) => `not now ${value}`,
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

  it('sends a skill picked during a turn as the message with the skill and its arguments attached', () => {
    const skills = [{ name: 'quote', description: 'Quote a price.' }];
    const text = '[quote](kimi-code://skill/quote) "budget $5" USD';
    const attached = { text, restoreText: text, editText: text, skills: [{ name: 'quote', args: '"budget $5" USD' }] };

    const steered = setup(text, skills, [{ name: 'quote', path: '' }]);
    steered.state.running = true;
    steered.submitComposer();
    expect(steered.steer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(attached));
    expect(steered.command).not.toHaveBeenCalled();

    const queued = setup(text, skills, [{ name: 'quote', path: '' }]);
    queued.state.running = true;
    queued.sendWhileRunning('queue');
    expect(queued.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...attached, forceQueue: true }));
  });

  it('queues or steers a typed skill command with its skill and arguments attached', () => {
    const skills = [{ name: 'quote', description: 'Quote a price.' }];
    const text = '/skill:quote "budget $5" USD';
    const attached = { text, restoreText: text, editText: text, skills: [{ name: 'quote', args: '"budget $5" USD' }] };

    const queued = setup(text, skills);
    queued.state.running = true;
    queued.sendWhileRunning('queue');
    expect(queued.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...attached, forceQueue: true }));
    expect(queued.text.value).toBe('');

    const steered = setup(text, skills);
    steered.state.running = true;
    steered.sendWhileRunning('steer');
    expect(steered.steer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(attached));

    const bare = setup('/skill:quote', skills);
    bare.state.running = true;
    bare.sendWhileRunning('queue');
    expect(bare.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: '/skill:quote', skills: [{ name: 'quote' }] }));

    const entered = setup(text, skills);
    entered.state.running = true;
    entered.submitComposer();
    expect(entered.steer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(attached));
    expect(entered.command).not.toHaveBeenCalled();

    const idle = setup(text, skills);
    idle.submitComposer();
    expect(idle.command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cmd: text, skillName: 'quote' }));
  });

  it.each(['enter', 'queue', 'steer'] as const)('runs a typed skill command once, not as a goal, when goal mode is armed during a turn (%s)', (key) => {
    const text = '/skill:quote "budget $5" USD';
    const rig = setup(text, [{ name: 'quote', description: 'Quote a price.' }]);
    rig.state.running = true;
    rig.state.goal = true;
    if (key === 'enter') rig.submitComposer();
    else rig.sendWhileRunning(key);
    expect(rig.command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cmd: text, skillName: 'quote' }));
    expect(rig.submit).not.toHaveBeenCalled();
    expect(rig.steer).not.toHaveBeenCalled();
  });

  it('still sends a plain message as the goal when goal mode is armed during a turn', () => {
    const rig = setup('Ship the release');
    rig.state.running = true;
    rig.state.goal = true;
    rig.submitComposer();
    expect(rig.steer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Ship the release' }));
    expect(rig.command).not.toHaveBeenCalled();
  });

  it.each([
    ['/new', 'not now /new'],
    ['/plan', 'not now /plan'],
    ['/skill:nope one two', 'no skill /skill:nope'],
    ['/new now', 'bad /new'],
  ])('says why %s cannot be queued and leaves it in the input', (typed, title) => {
    const rig = setup(typed, [{ name: 'quote', description: 'Quote a price.' }]);
    rig.state.running = true;
    rig.sendWhileRunning('queue');
    expect(rig.pushWarning).toHaveBeenCalledExactlyOnceWith({ severity: 'warning', title });
    expect(rig.text.value).toBe(typed);
    expect(rig.calls).toEqual([]);
  });

  it('says the skill was picked as a pill, so the pill is not sent as its first argument', () => {
    const skills = [{ name: 'quote', description: 'Quote a price.' }];
    const picked = setup('[quote](kimi-code://skill/quote) "budget $5" USD', skills, [{ name: 'quote', path: '' }]);
    picked.submitComposer();
    expect(picked.command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ skillName: 'quote', skillPicked: true }));

    const typed = setup('/skill:quote "budget $5" USD', skills);
    typed.submitComposer();
    expect(typed.command).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ skillName: 'quote' }));
    expect(typed.command.mock.calls[0]).toEqual([expect.not.objectContaining({ skillPicked: true })]);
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
