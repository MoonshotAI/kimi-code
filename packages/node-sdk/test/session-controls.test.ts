import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { held, say, todoList, withUsage, write, writePlan } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import type { Session } from '#/index';

import { harnessFixtures, nextEvent, runTurn, type HarnessFixtures } from './harness-fixtures';

const test = base.extend<HarnessFixtures>(harnessFixtures());

describe('modes of a session', () => {
  test('start in plan mode, keep writes to the plan file, and hand the plan to the host until the mode ends', async ({ harness, model, testHome }) => {
    model.script(
      writePlan('# Plan\n1. Look around\n'),
      write({ path: 'early.txt', content: 'too early' }),
      say('The plan is ready.'),
    );
    const session = await harness.createSession({ workDir: testHome.workspace, permission: 'yolo', planMode: true });
    expect(await session.getPlan()).toMatchObject({ content: '' });

    await runTurn(session, 'plan the work');

    const plan = await session.getPlan();
    expect(plan).toMatchObject({ content: '# Plan\n1. Look around\n', path: expect.any(String) });
    await expect(readFile(join(testHome.workspace, 'early.txt'))).rejects.toMatchObject({ code: 'ENOENT' });

    await session.clearPlan();
    expect(await session.getPlan()).toEqual({ ...plan, content: '' });
    expect(await session.getStatus()).toMatchObject({ planMode: true });

    await session.setPlanMode(false);
    expect(await session.getPlan()).toBeNull();
    expect(await session.getStatus()).toMatchObject({ planMode: false });

    await session.setPlanMode(true);
    expect(await session.getStatus()).toMatchObject({ planMode: true });
    await expect(session.setPlanMode(true)).rejects.toMatchObject({ code: 'session.plan_mode_invalid' });
  });

  test('turn swarm mode on for one task, or until the host turns it off', async ({ harness, model, testHome }) => {
    model.script(say('Split up.'), say('Still split.'));
    const session = await harness.createSession({ workDir: testHome.workspace });
    const swarmMode = async () => (await session.getStatus()).swarmMode;

    const ended = nextEvent(session, 'turn.ended');
    await session.swarm('check every package');
    expect(await swarmMode()).toBe(true);
    await ended;
    expect(model.request(0).userTextsSinceReply).toEqual(['check every package']);
    expect(await swarmMode()).toBe(false);

    await session.setSwarmMode(true, 'manual');
    await runTurn(session, 'check them again');
    expect(await swarmMode()).toBe(true);
    await session.setSwarmMode(false, 'manual');
    expect(await swarmMode()).toBe(false);
  });

  test('send the chosen thinking effort with the next request', async ({ harness, model, testHome }) => {
    await harness.setConfig({ ...{
      models: { deep: { provider: 'testkit', model: 'deep-model', maxContextSize: 262_144, capabilities: ['thinking'], supportEfforts: ['low', 'high'], defaultEffort: 'low' } },
    }, promptPrediction: { enabled: false } });
    model.script(say('Thought briefly.'), say('Thought hard.'));
    const session = await harness.createSession({ workDir: testHome.workspace, model: 'deep' });
    await runTurn(session, 'think about it');
    await session.setThinking(' high ');
    model.expectCacheBreak('the user changed the thinking effort', { at: 'header' });
    await runTurn(session, 'think harder');

    expect(await session.getStatus()).toMatchObject({ model: 'deep', thinkingEffort: 'high' });
    expect(model.requests().map(({ body }) => (body as { thinking?: { effort?: string } }).thinking?.effort)).toEqual(['low', 'high']);
  });
});

describe('what a session reports about its work', () => {
  test('covers the to-do list and the tokens of the turns so far', async ({ harness, model, testHome }) => {
    model.script(
      withUsage({ input: 100, output: 7 }, todoList([{ title: 'Read the code', status: 'done' }, { title: 'Write the test', status: 'in_progress' }])),
      withUsage({ input: 200, output: 5 }, say('Working on it.')),
    );
    const session = await harness.createSession({ workDir: testHome.workspace, permission: 'yolo' });
    expect(await session.getTodos()).toEqual([]);

    await runTurn(session, 'track the work');

    expect(await session.getTodos()).toEqual([{ title: 'Read the code', status: 'done' }, { title: 'Write the test', status: 'in_progress' }]);
    const usage = await session.getUsage();
    expect(usage.total).toMatchObject({ inputOther: 300, output: 12 });
    expect(usage.byModel).toEqual({ testkit: usage.total });
  });

  test('lists the local machine and every declared environment with its type', async ({ harness, testHome }) => {
    await harness.setConfig({ ...{ environments: { 'build-box': { type: 'ssh', host: 'build.example.test', defaultCwd: '/srv' }, sandbox: { command: 'sandbox-shell' } } }, promptPrediction: { enabled: false } });
    const session = await harness.createSession({ workDir: testHome.workspace });

    const { environments } = await session.listEnvironments();

    expect(environments.map(({ environmentId, type }) => ({ environmentId, type })).toSorted((a, b) => a.environmentId.localeCompare(b.environmentId))).toEqual([
      { environmentId: 'build-box', type: 'ssh' },
      { environmentId: 'local', type: 'local' },
      { environmentId: 'sandbox', type: 'command' },
    ]);
    expect(environments.find(({ environmentId }) => environmentId === 'local')).toMatchObject({ status: 'ready' });
  });

  test('follows a goal the host edits and cancels', async ({ harness, model, testHome }) => {
    const session = await harness.createSession({ workDir: testHome.workspace });
    const created = await session.createGoal({ objective: 'Ship the feature' });
    await session.pauseGoal();

    expect(await session.editGoalObjective({ objective: 'Ship the feature with tests' })).toMatchObject({ goalId: created.goalId, objective: 'Ship the feature with tests' });
    expect((await session.getGoal()).goal).toMatchObject({ goalId: created.goalId, objective: 'Ship the feature with tests' });

    expect(await session.cancelGoal()).toMatchObject({ goalId: created.goalId });
    expect((await session.getGoal()).goal).toBeNull();
    await expect(session.cancelGoal()).rejects.toMatchObject({ code: 'goal.not_found' });
    expect(model.requests()).toEqual([]);
  });

  test('ends a manual compaction the host cancels and keeps the history', async ({ harness, model, testHome }) => {
    model.script(say('First answer.'), say('Second answer.'));
    const compaction = model.lane('compaction');
    compaction.script(held('summary', say('A summary.')));
    const session = await harness.createSession({ workDir: testHome.workspace });
    await runTurn(session, 'first question');

    await session.compact();
    await model.hold('summary').reached();
    await expect(session.importContext('notes', 'notes.md')).rejects.toMatchObject({ code: 'turn.agent_busy' });
    await expect(harness.reloadSession({ id: session.id })).rejects.toMatchObject({ code: 'turn.agent_busy' });
    const cancelled = nextEvent(session, 'compaction.cancelled');
    await session.cancelCompaction();
    await cancelled;

    await runTurn(session, 'second question');
    expect(model.requests('compaction')).toMatchObject([{ state: 'aborted' }]);
    expect(model.requests('main').at(-1)?.texts('assistant')).toEqual(['First answer.']);
  });
});

const INVALID_INPUTS: readonly [string, (session: Session) => Promise<unknown>, object][] = [
  ['an unknown permission mode', (session) => session.setPermission('sometimes' as never), { code: 'session.permission_mode_invalid' }],
  ['a plan mode that is not a boolean', (session) => session.setPlanMode('on' as never), { code: 'session.plan_mode_invalid' }],
  ['a swarm mode that is not a boolean', (session) => session.setSwarmMode('on' as never, 'manual'), { code: 'request.invalid' }],
  ['a tower mode that is not a boolean', (session) => session.setTowerMode('on' as never), { code: 'request.invalid' }],
  ['a tower base that is not a string', (session) => session.setTowerMode(true, 7 as never), { code: 'request.invalid' }],
  ['a prompt without parts', (session) => session.prompt([]), { code: 'request.prompt_input_empty' }],
  ['a blank text part', (session) => session.prompt([{ type: 'text', text: ' ' }]), { code: 'request.prompt_input_empty' }],
  ['a blank image URL', (session) => session.prompt([{ type: 'image_url', imageUrl: { url: ' ' } }]), { code: 'request.prompt_input_empty' }],
  ['a blank video URL', (session) => session.prompt([{ type: 'video_url', videoUrl: { url: ' ' } }]), { code: 'request.prompt_input_empty' }],
  ['a steer with an empty prompt id', (session) => session.steer('go on', { promptId: '' }), { name: 'TypeError' }],
  ['a skill prompt with an empty prompt id', (session) => session.promptWithSkills('go on', [], { promptId: '' }), { name: 'TypeError' }],
  ['a plugin command without a name', (session) => session.activatePluginCommand('demo', ' '), { code: 'request.invalid' }],
  ['a plugin command without a plugin', (session) => session.activatePluginCommand(' ', 'greet'), { code: 'request.invalid' }],
  ['a contributed command without a name', (session) => session.runCommand(' '), { code: 'request.invalid', message: 'Command name cannot be empty' }],
  ['a contributed command that does not exist', (session) => session.runCommand('missing'), { code: 'request.invalid' }],
  ['blank text to import', (session) => session.importContext(' ', 'notes.md'), { code: 'request.invalid', details: { reason: 'import_content_empty' } }],
  ['an import without a source', (session) => session.importContext('notes', ' '), { code: 'request.invalid', details: { reason: 'import_source_empty' } }],
  ['an import larger than the context window', (session) => session.importContext('x'.repeat(6_000_000), 'notes.md'), { code: 'context.overflow' }],
];

test('a session rejects invalid input with a usable code and changes nothing', async ({ harness, model, testHome }) => {
  const session = await harness.createSession({ workDir: testHome.workspace });
  const before = await session.getStatus();

  for (const [input, act, error] of INVALID_INPUTS) {
    await expect(act(session), input).rejects.toMatchObject(error);
  }

  expect(await session.getStatus()).toEqual(before);
  expect((await session.getContext()).history).toEqual([]);
  expect(model.requests()).toEqual([]);
});
