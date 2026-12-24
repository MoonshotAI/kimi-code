import { until } from '@moonshot-ai/testkit/fixtures';
import { call, held, say, type FakeModel, type Lane, type ReplyStep } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { formatCoordinatorState } from '#/features/project/projectStateText';
import type { ProjectThreadRecord } from '#/features/project/projectTypes';
import { missingThreadTask, THREAD_ROLE_REMOVED, threadRoleBlock } from '#/features/project/threadTask';
import { IAgentSkillService } from '#/features/skill/skillService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const send = (engine: ProjectEngine, to: string, content: string) =>
  engine.messaging.sendMessage({ fromAgentId: MAIN_AGENT_ID, to, summary: content, content });

const compactionsOf = (engine: ProjectEngine, id: string) => engine.thread(id).compactions?.map(({ state }) => state);

const lastWords = (lane: Lane) => lane.requests().at(-1)!.userTextsSinceReply.join('\n');

/** A thread that answered its brief and has nothing to do. */
async function idleThread(engine: ProjectEngine, model: FakeModel, title: string, ...replies: ReplyStep[]) {
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane(title);
  lane.script(say(`${title} is ready.`), ...replies);
  const { id } = await engine.create(title);
  await engine.untilStatus(id, 'idle');
  return { id, lane };
}

test('the coordinator compacts an idle thread: no turn, no report, no slot, and messages wait in order', async ({ open, model }) => {
  const engine = await open({ project: { maxConcurrentThreads: 1 } });
  const { id, lane } = await idleThread(engine, model, 'Alpha', held('summary', say('The port is 8123.')), say('One.'), say('Two.'));
  engine.lane('Beta').script(say('Beta is ready.'));
  await until('the report arrived', () => model.requests('main').length === 1);
  const before = engine.thread(id);

  model.script(call('ThreadCompact', { thread_id: id, keep: 'the port' }), say('Compacting it.'));
  await engine.prompt(MAIN_AGENT_ID, 'Make room in Alpha.');
  await model.hold('summary').reached();
  expect(lastWords(lane)).toContain('the port');
  expect(compactionsOf(engine, id)).toEqual(['running']);

  const beta = await engine.create('Beta');
  await engine.untilStatus(beta.id, 'idle');
  await send(engine, id, 'first message');
  await engine.prompt(id, 'second message');
  expect(engine.thread(id).status).toBe('queued');
  expect(lane.requests()).toHaveLength(2);

  model.hold('summary').release();
  await until('both were answered', () => lane.requests().length === 4);
  const after = await engine.untilStatus(id, 'idle');
  expect(compactionsOf(engine, id)).toEqual(['done']);
  const [, , one, two] = lane.requests();
  expect(one!.rawBody).toContain('The port is 8123.');
  expect(one!.userTextsSinceReply.join('\n')).toContain('first message');
  expect(one!.rawBody).not.toContain('second message');
  expect(two!.userTextsSinceReply.join('\n')).toContain('second message');
  expect(after.usage!.turns).toBe(before.usage!.turns + 2);
  expect(after.usage!.output).toBeGreaterThan(before.usage!.output);
});

test('compacting a done thread leaves it done and tells the coordinator nothing', async ({ open, model }) => {
  const engine = await open();
  const { id } = await idleThread(engine, model, 'Alpha', say('Short.'));
  await engine.threads.configure(id, { status: 'done' });
  const turn = engine.thread(id).lastTurn;
  await until('the report arrived', () => model.requests('main').length === 1);
  await engine.threads.compact(id, { by: 'coordinator' });
  await until('it is compacted', () => compactionsOf(engine, id)?.[0] === 'done');
  expect(engine.thread(id)).toMatchObject({ status: 'done', lastTurn: turn });
  expect(model.requests('main')).toHaveLength(1);
});

test('the coordinator is refused while the thread is busy, asks the user, waits, compacts or is empty', async ({ open, model }) => {
  const engine = await open({ project: { maxConcurrentThreads: 1 } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(held('work', say('Done.')), held('summary', say('Short.')));
  engine.lane('Beta').script(
    call('AskUserQuestion', { questions: [{ question: 'Which port?', header: 'Port', options: [{ label: '1', description: 'One' }, { label: '2', description: 'Two' }] }] }),
  );
  const refused = (id: string) => engine.threads.compact(id, { by: 'coordinator' }).then(() => 'accepted', (error: unknown) => (error as Error).message);
  const alpha = await engine.create('Alpha');
  await model.hold('work').reached();
  expect(await refused(alpha.id)).toContain('it is working');
  const beta = await engine.create('Beta');
  expect(await refused(beta.id)).toContain('waits to start');
  const empty = await engine.create('Gamma', { autoStart: false });
  expect(await refused(empty.id)).not.toBe('accepted');

  model.hold('work').release();
  await engine.untilStatus(alpha.id, 'idle');
  await engine.untilStatus(beta.id, 'waiting_on_you');
  expect(await refused(beta.id)).toContain('answer from the user');
  await engine.threads.compact(alpha.id, { by: 'coordinator' });
  await model.hold('summary').reached();
  expect(await refused(alpha.id)).toContain('being compacted already');
  model.hold('summary').release();
  await until('it is compacted', () => compactionsOf(engine, alpha.id)?.[0] === 'done');
});

test('the user compacts a working thread after its turn, before what waits, also with every place taken', async ({ open, model }) => {
  const engine = await open({ project: { maxConcurrentThreads: 1 } });
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(held('work', say('Done.')), say('The summary.'), say('After.'));
  const { id } = await engine.create('Alpha');
  await model.hold('work').reached();
  await engine.prompt(id, 'what waits');
  expect(await engine.threads.compact(id, { by: 'user', instruction: 'the names' })).toMatchObject({ acceptedAs: 'queue' });
  model.hold('work').release();
  await until('everything is answered', () => lane.requests().length === 3);
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()[1]!.userTextsSinceReply.join('\n')).toContain('the names');
  expect(lane.requests()[2]!.rawBody).toContain('The summary.');
  expect(lastWords(lane)).toContain('what waits');
  expect(engine.thread(id).compactions).toBeUndefined();
});

test('stopping, deleting and a failure end a compaction without losing what waits', async ({ open, model }) => {
  const engine = await open();
  const { id, lane } = await idleThread(engine, model, 'Alpha', held('first', say('Lost.')), say('Later.'));
  await engine.threads.compact(id, { by: 'coordinator' });
  await model.hold('first').reached();
  await engine.prompt(id, 'what waits');
  await engine.threads.stop(id, { by: 'user' });
  await until('the compaction ended', () => compactionsOf(engine, id)?.[0] === 'failed');
  expect(engine.thread(id)).toMatchObject({ status: 'stopped' });
  expect(engine.thread(id).compactions![0]!.reason).toBeUndefined();
  expect(lane.requests()).toHaveLength(2);
  await engine.threads.retry(id);
  await until('it goes on', () => lane.requests().length === 3);
  expect(lastWords(lane)).toContain('what waits');
  await engine.untilStatus(id, 'idle');

  lane.script(held('second', say('Lost.')));
  await engine.threads.compact(id, { by: 'coordinator' });
  await model.hold('second').reached();
  await engine.threads.delete(id);
  expect(await engine.threads.get(id)).toBeUndefined();
});

test('the app closing during a compaction: it counts as failed and what waited starts by itself', async ({ open, model }) => {
  const engine = await open();
  const { id, lane } = await idleThread(engine, model, 'Alpha', held('summary', say('Lost.')), say('Later.'));
  await engine.threads.configure(id, { status: 'done' });
  await engine.threads.compact(id, { by: 'coordinator' });
  await model.hold('summary').reached();
  await send(engine, id, 'what waits');
  await engine.restart();
  await getOrRestoreAgent(engine.session, MAIN_AGENT_ID);
  await until('it was answered', () => lane.requests().length === 3);
  await engine.untilStatus(id, 'idle');
  expect(lastWords(lane)).toContain('what waits');
  expect(lane.requests()[2]!.rawBody).toContain('Alpha is ready.');
  expect(compactionsOf(engine, id)).toEqual(['failed']);
});

test('a skill for a working thread waits for its turn to end, survives a restart and runs once', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(held('work', say('Lost.')), say('Used it.'));
  const { id } = await engine.create('Alpha', { readOnly: true });
  await model.hold('work').reached();
  const skills = (await getOrRestoreAgent(engine.session, id))!.accessor.get(IAgentSkillService);
  const activated = await skills.activate({ name: 'update-config', args: 'theme', promptId: 'skill-1', delivery: 'queue' });
  expect(activated).toMatchObject({ state: 'queued', steered: false });
  await engine.restart();
  await engine.threads.continueInterrupted();
  await until('the skill was used', () => lane.requests().some((request) => request.rawBody.includes('User activated the skill')));
  await engine.untilStatus(id, 'idle');
  expect(lane.requests().at(-1)!.rawBody.split('User activated the skill')).toHaveLength(2);
});

test('how full a thread is: measured after a turn, less after a compaction, known after a restart', async ({ open, model }) => {
  const engine = await open();
  const { id, lane } = await idleThread(engine, model, 'Alpha');
  const { context } = engine.thread(id);
  expect(context!.limit).toBeGreaterThan(0);
  const full = engine.threads.contextPercent(id)!;
  expect(full).toBe(Math.round((context!.tokens / context!.limit) * 100));

  await engine.restart((file) => {
    Object.assign(file.threads[0]!, { context: { tokens: context!.limit * 0.823, limit: context!.limit } });
  });
  expect(await engine.threads.list()).toHaveLength(1);
  expect(engine.threads.contextPercent(id)).toBe(82);
  model.script(call('ThreadList', {}), say('Seen.'));
  await engine.prompt(MAIN_AGENT_ID, 'How full are they?');
  await until('the list was read', () => model.requests('main').at(-1)!.texts('tool').join('').includes('% full'));
  expect(model.requests('main').at(-1)!.texts('tool').join('\n')).toContain('"context":"82% full"');
  expect(model.requests('main').at(-1)!.rawBody).toContain(`Alpha (${id}): 80% full`);

  lane.script(say('Short.'));
  await engine.threads.compact(id, { by: 'coordinator' });
  await until('it is compacted', () => compactionsOf(engine, id)?.[0] === 'done');
  await until('it is measured', () => (engine.threads.contextPercent(id) ?? 0) < 82);
});

test('after a compaction a thread still has its whole brief and its present role, once, also after a restart', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  const brief = `Start of the brief. ${'Check the next route. '.repeat(400)}End of the brief.`;
  lane.script(say('Ready.'), say('A short summary.'), say('One.'), say('Two.'), say('A second summary.'), say('Three.'));
  const { id } = await engine.create('Alpha', { brief, rolePrompt: 'Be a careful tester.' });
  await engine.untilStatus(id, 'idle');
  await engine.threads.configure(id, { rolePrompt: 'Be a strict reviewer.' });

  const answered = async (text: string, requests: number) => {
    await engine.prompt(id, text);
    await until(`${text} is answered`, () => lane.requests().length === requests);
    await engine.untilStatus(id, 'idle');
    return lane.requests().at(-1)!.texts('user').join('\n');
  };
  const compact = async () => {
    await engine.threads.compact(id, { by: 'user' });
    await until('it is compacted', () => !engine.threads.isCompacting(id));
  };
  const expectTask = (told: string) => {
    expect(told.split(brief)).toHaveLength(2);
    expect(told.lastIndexOf('Be a strict reviewer.')).toBeGreaterThan(told.lastIndexOf('Be a careful tester.'));
  };
  await compact();
  const first = await answered('first', 3);
  expect(first).toContain('A short summary.');
  expectTask(first);
  await engine.restart();
  expectTask(await answered('second', 4));
  await engine.threads.configure(id, { rolePrompt: '' });
  await compact();
  const last = await answered('third', 6);
  expect(last.split(brief)).toHaveLength(2);
  expect(last.lastIndexOf('Your role was removed.')).toBeGreaterThan(last.lastIndexOf('<thread_role>'));
});

test('a thread is told again only what its conversation no longer says in full', () => {
  const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }], toolCalls: [] });
  const thread = { title: 'Alpha', brief: 'Check every route and name the slowest.', rolePrompt: 'Be strict.' };
  const told = user(`${threadRoleBlock('Be strict.')}\n\n# Alpha\n\n${thread.brief}`);
  expect(missingThreadTask(thread, [told])).toBeUndefined();
  const again = missingThreadTask(thread, [user('Check every')])!;
  expect(again).toContain(thread.brief);
  expect(again).toContain(threadRoleBlock('Be strict.'));
  expect(missingThreadTask(thread, [user('Check every'), user(again)])).toBeUndefined();
  expect(missingThreadTask(thread, [told, user(threadRoleBlock('Be kind.'))])).toContain('Be strict.');
  expect(missingThreadTask({ ...thread, rolePrompt: undefined }, [told])).toContain(THREAD_ROLE_REMOVED);
  expect(missingThreadTask({ ...thread, rolePrompt: undefined }, [told, user(THREAD_ROLE_REMOVED)])).toBeUndefined();
});

test('the state for the coordinator names at most ten nearly full threads, in steps', () => {
  const thread = (index: number, tokens: number | undefined, status: ProjectThreadRecord['status'] = 'idle') => ({
    id: `t${String(index)}`,
    title: `Part ${String(index)}`,
    brief: '',
    status,
    ...(tokens === undefined ? {} : { context: { tokens, limit: 1000 } }),
    createdAt: index,
    updatedAt: index,
  });
  const state = (threads: readonly ProjectThreadRecord[]) =>
    formatCoordinatorState({ mode: 'never', canUseWorktrees: true, threads, readyToMerge: [] });
  expect(state([thread(1, 790), thread(2, undefined)])).not.toContain('nearly full');
  expect(state([thread(1, 804)])).toBe(state([thread(1, 844)]));
  const text = state([thread(0, 990, 'done'), ...Array.from({ length: 12 }, (_, index) => thread(index + 1, 800 + index * 10))]);
  expect(text.match(/% full$/gm)).toHaveLength(10);
  expect(text).toContain('- 3 more, see ThreadList');
  expect(text).not.toContain('Part 0 ');
});
