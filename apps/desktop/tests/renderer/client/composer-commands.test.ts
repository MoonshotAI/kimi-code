import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';

import type { PromptEnvelopeContent, SendOutcome } from '../../../src/renderer/client/client';
import { createComposerCommands, type ComposerCommandsDeps } from '../../../src/renderer/client/composables/useComposerCommands';
import type { SendDrafts } from '../../../src/renderer/client/composables/useSendDrafts';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { TOWER_STATUS_PROMPT, TOWER_TEARDOWN_PROMPT } from '../../../src/renderer/core/lib';

const pushWarning = vi.spyOn(warningsStore(), 'pushWarning');

function setup() {
  let generation = 0;
  const drafts = {
    currentGeneration: vi.fn(() => generation),
    nextGeneration: vi.fn(() => ++generation),
    loadIntoComposer: vi.fn(),
    clearAfterDispatch: vi.fn(),
    restoreAtOrigin: vi.fn(),
    restoreUnsent: vi.fn(),
  } satisfies SendDrafts;
  const focusWhenReady = vi.fn();
  const host = {
    openFeedback: vi.fn(),
    startNewSession: vi.fn(),
    toggleSideChat: vi.fn(),
    armSideChatFocus: vi.fn(() => ({ focusWhenReady })),
    openSideChat: vi.fn(async (): Promise<{ sessionId: string | null; sent: boolean }> => ({ sessionId: 's1', sent: true })),
  };
  const gates = { passCommandGates: vi.fn(async () => true) };
  const pipeline = {
    createPromptEnvelope: (input: PromptEnvelopeContent) => ({
      text: input.text,
      snapshot: input.snapshot,
      attachments: input.attachments ?? [],
      skills: input.skills ?? [],
    }),
    startSessionAndActivateSkill: vi.fn(async () => ({ sessionId: 'created', activated: true })),
    sendPrompt: vi.fn(async (): Promise<SendOutcome> => 'ok'),
    steerPrompt: vi.fn(async (): Promise<SendOutcome> => 'ok'),
    activateSkill: vi.fn(async () => true),
    sendTowerPrompt: vi.fn(async () => {}),
    wouldEnqueuePrompt: vi.fn(() => false),
    wouldSteerPrompt: vi.fn(() => false),
  };
  const swarm = ref(false);
  const modes = {
    swarmMode: computed(() => swarm.value),
    toggleGoalMode: vi.fn(),
    toggleSwarmMode: vi.fn(() => { swarm.value = !swarm.value; }),
    setSwarmMode: vi.fn((on: boolean) => { swarm.value = on; }),
    setTowerMode: vi.fn(async () => {}),
    toggleTowerMode: vi.fn(async () => {}),
  };
  const goals = {
    createGoal: vi.fn<ComposerCommandsDeps['goals']['createGoal']>(async () => ({ sessionId: 's1', promptRejected: false })),
    controlGoal: vi.fn(),
  };
  const sessionActions = { compact: vi.fn(), forkSession: vi.fn(), reloadSession: vi.fn(), undo: vi.fn() };
  const exportSession = vi.fn(async () => {});
  const runPluginCommand = vi.fn(async () => false);
  const { runCommand } = createComposerCommands({
    host: () => host,
    drafts,
    gates,
    pipeline,
    modes: modes as unknown as ComposerCommandsDeps['modes'],
    goals,
    sessionActions,
    exportSession,
    runPluginCommand,
  });
  const run = (cmd: string, extra: Partial<Parameters<typeof runCommand>[0]> = {}) =>
    runCommand({ cmd, attachments: [], ...extra });
  return { run, drafts, host, focusWhenReady, gates, pipeline, swarm, modes, goals, sessionActions, exportSession, runPluginCommand };
}

const image = { kind: 'image' as const, fileId: 'f1', name: 'a.png' };

beforeEach(() => {
  pushWarning.mockClear();
  sessionsStore().setActiveSessionId('s1');
});

afterEach(() => {
  sessionsStore().setActiveSessionId(undefined);
});

describe('runCommand', () => {
  it('routes the plain commands', async () => {
    const { run, host, sessionActions, exportSession, pipeline } = setup();
    for (const cmd of ['/feedback', '/new', '/fork', '/reload', '/export', '/undo']) await run(cmd);

    expect(host.openFeedback).toHaveBeenCalledOnce();
    expect(host.startNewSession).toHaveBeenCalledOnce();
    expect(sessionActions.forkSession).toHaveBeenCalledExactlyOnceWith();
    expect(sessionActions.reloadSession).toHaveBeenCalledExactlyOnceWith();
    expect(exportSession).toHaveBeenCalledOnce();
    expect(sessionActions.undo).toHaveBeenCalledExactlyOnceWith();
    expect(pipeline.activateSkill).not.toHaveBeenCalled();
  });

  it('lets a plugin command win over the built-in ones, but not over a picked skill', async () => {
    const { run, runPluginCommand, sessionActions, pipeline } = setup();
    runPluginCommand.mockResolvedValue(true);

    await run('/undo');
    expect(sessionActions.undo).not.toHaveBeenCalled();

    await run('/review now', { skillName: 'review', skillPath: '/skills/review' });
    expect(runPluginCommand).toHaveBeenCalledOnce();
    expect(pipeline.activateSkill).toHaveBeenCalledOnce();
  });

  it.each([
    [undefined, 'commands.compact.requiresSession'],
    ['duplicate', 'commands.compactQueue.alreadyQueued'],
    ['compacting', 'commands.compactQueue.compacting'],
  ] as const)('explains why /compact did not run (%s)', async (result, title) => {
    const { run, sessionActions, drafts, gates } = setup();
    sessionActions.compact.mockReturnValue(result);

    await run('/compact keep the API notes', { attachments: [image] });

    expect(gates.passCommandGates).toHaveBeenCalledWith(expect.objectContaining({ attachments: [] }), undefined);
    expect(sessionActions.compact).toHaveBeenCalledWith('keep the API notes');
    expect(drafts.loadIntoComposer).toHaveBeenCalledWith(expect.objectContaining({ attachments: [image] }));
    expect(pushWarning).toHaveBeenCalledWith({ severity: 'warning', title });
  });

  it('keeps the composer as it is when /compact preserves the draft', async () => {
    const { run, sessionActions, drafts } = setup();
    sessionActions.compact.mockReturnValue('duplicate');

    await run('/compact', { preserveDraft: true });

    expect(drafts.loadIntoComposer).not.toHaveBeenCalled();
    expect(pushWarning).toHaveBeenCalledOnce();
  });

  it('turns swarm mode on and off without toggling it twice', async () => {
    const { run, swarm, modes } = setup();
    await run('/swarm on');
    await run('/swarm on');
    expect(swarm.value).toBe(true);
    expect(modes.toggleSwarmMode).toHaveBeenCalledOnce();

    await run('/swarm off');
    expect(modes.setSwarmMode).toHaveBeenCalledExactlyOnceWith(false);
    await run('/swarm');
    expect(modes.toggleSwarmMode).toHaveBeenCalledTimes(2);
  });

  it('sends, queues or steers a swarm prompt', async () => {
    const { run, pipeline, drafts, swarm } = setup();
    await run('/swarm audit the repo', { editText: 'edit' });
    expect(swarm.value).toBe(true);
    expect(pipeline.sendPrompt).toHaveBeenLastCalledWith(expect.anything(), 'edit', undefined);
    expect(drafts.nextGeneration).toHaveBeenCalledTimes(1);

    await run('/swarm audit the repo', { delivery: 'queue' });
    expect(pipeline.sendPrompt).toHaveBeenLastCalledWith(expect.anything(), undefined, { recoverConflicts: true, forceQueue: true });
    expect(drafts.nextGeneration).toHaveBeenCalledTimes(1);

    pipeline.steerPrompt.mockResolvedValue('rejected');
    await run('/swarm audit the repo', { delivery: 'steer' });
    expect(pipeline.steerPrompt).toHaveBeenCalledWith(expect.anything(), undefined, 's1');
    expect(drafts.restoreUnsent).toHaveBeenCalledExactlyOnceWith(2, 's1', expect.objectContaining({ text: '/swarm audit the repo' }));
  });

  it('routes the tower commands', async () => {
    const { run, modes, pipeline } = setup();
    for (const cmd of ['/tower on', '/tower off', '/tower', '/tower release-1', '/tower status', '/tower teardown']) await run(cmd);

    expect(modes.setTowerMode.mock.calls).toEqual([[true], [false], [true, 'release-1']]);
    expect(modes.toggleTowerMode).toHaveBeenCalledOnce();
    expect(pipeline.sendTowerPrompt.mock.calls).toEqual([[TOWER_STATUS_PROMPT], [TOWER_TEARDOWN_PROMPT]]);
  });

  it('controls, toggles and creates a goal', async () => {
    const { run, goals, modes, drafts } = setup();
    await run('/goal pause');
    expect(goals.controlGoal).toHaveBeenCalledExactlyOnceWith('pause');
    await run('/goal');
    expect(modes.toggleGoalMode).toHaveBeenCalledOnce();

    goals.createGoal.mockResolvedValue({ sessionId: null, promptRejected: false });
    await run('/goal ship it', { delivery: 'steer', editText: 'edit' });
    expect(goals.createGoal).toHaveBeenCalledWith(expect.anything(), { delivery: 'steer', editText: 'edit' });
    expect(drafts.restoreUnsent).toHaveBeenCalledExactlyOnceWith(1, undefined, expect.objectContaining({ text: '/goal ship it' }));
  });

  it('stops at the gates without touching the send order', async () => {
    const { run, gates, goals, pipeline, drafts } = setup();
    gates.passCommandGates.mockResolvedValue(false);

    await run('/goal ship it');
    await run('/swarm audit');
    await run('/tower status');

    expect(goals.createGoal).not.toHaveBeenCalled();
    expect(pipeline.sendPrompt).not.toHaveBeenCalled();
    expect(pipeline.sendTowerPrompt).not.toHaveBeenCalled();
    expect(drafts.nextGeneration).not.toHaveBeenCalled();
  });

  it('opens a side chat, restores an unsent one and always hands focus back', async () => {
    const { run, host, drafts, focusWhenReady, gates } = setup();
    await run('/btw');
    expect(host.toggleSideChat).toHaveBeenCalledOnce();

    host.openSideChat.mockResolvedValueOnce({ sessionId: 's1', sent: false });
    await run('/btw what is this');
    expect(drafts.restoreUnsent).toHaveBeenCalledExactlyOnceWith(1, 's1', expect.objectContaining({ text: '/btw what is this' }));
    expect(focusWhenReady).toHaveBeenCalledTimes(1);

    host.openSideChat.mockRejectedValueOnce(new Error('offline'));
    await expect(run('/btw again')).rejects.toThrow('offline');
    expect(focusWhenReady).toHaveBeenCalledTimes(2);

    gates.passCommandGates.mockResolvedValue(false);
    await run('/btw blocked');
    expect(focusWhenReady).toHaveBeenCalledTimes(3);
  });

  it('keeps the draft when a side chat has no session to attach to', async () => {
    sessionsStore().setActiveSessionId(undefined);
    const { run, host, drafts } = setup();

    await run('/btw hello');

    expect(drafts.loadIntoComposer).toHaveBeenCalledOnce();
    expect(pushWarning).toHaveBeenCalledWith({ severity: 'warning', title: 'sideChat.requiresSession' });
    expect(host.openSideChat).not.toHaveBeenCalled();
  });

  it('sends what the user typed after a picked skill as its arguments, without the pill that picked it', async () => {
    const { run, pipeline } = setup();
    const pill = '[quote](kimi-code://skill/quote?path=%2Fskills%2Fquote%2FSKILL.md)';
    const picked = { skillName: 'quote', skillPath: '/skills/quote/SKILL.md', skillPicked: true };

    await run(`/skill:quote ${pill} "budget $5" USD`, { ...picked, restoreText: 'quote "budget $5" USD' });
    await run(`/skill:quote ${pill}`, { ...picked, restoreText: 'quote' });
    await run(`/skill:quote please run ${pill} now`, { ...picked, restoreText: 'please run quote now' });

    expect(pipeline.activateSkill.mock.calls.map((call) => call[1])).toEqual(['"budget $5" USD', undefined, `please run ${pill} now`]);
  });

  it('keeps a leading pill that is not the one the skill was picked with', async () => {
    const { run, pipeline } = setup();
    const pill = '[quote](kimi-code://skill/quote?path=%2Fskills%2Fquote%2FSKILL.md)';

    await run(`/skill:quote ${pill} now`, { skillName: 'quote', restoreText: `/skill:quote ${pill} now` });
    await run(`/skill:quote ${pill} now`, { skillName: 'quote', skillPath: '/other/quote/SKILL.md', skillPicked: true, restoreText: 'quote now' });

    expect(pipeline.activateSkill.mock.calls.map((call) => call[1])).toEqual([`${pill} now`, `${pill} now`]);
  });

  it('activates an unknown command as a skill and restores it on failure', async () => {
    const { run, pipeline, drafts } = setup();
    pipeline.activateSkill.mockResolvedValue(false);

    await run('/skill:review  the diff ', { attachments: [image] });

    expect(pipeline.activateSkill).toHaveBeenCalledWith('review', 'the diff', [image], undefined, { snapshot: undefined, skillPath: undefined });
    await vi.waitFor(() => expect(drafts.restoreUnsent).toHaveBeenCalledExactlyOnceWith(1, 's1', expect.objectContaining({ attachments: [image] })));
  });
});
