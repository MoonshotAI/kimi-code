import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import type { KapHarness } from '@moonshot-ai/testkit/kap';
import { call, held, say, withUsage } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { startProject } from './support/projects';
import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

const UNABLE = 40910;

async function addSkill(kap: KapHarness, name: string, header: string, text: string): Promise<void> {
  const dir = join(kap.home.workspace, '.kimi-code', 'skills', name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} for tests\n${header}---\n\n${text}\n`);
}

describe('Commands and context of project threads', () => {
  test('S-20 /compact in a thread waits for its turn, compacts only that thread, and what waits comes after it', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Sort the letters.', held('sorting', say('Sorted by date.')), held('summary', say('Letters are sorted by date.')), say('By name now.'));
    const thread = await scenario.createThread({ title: 'Letters', brief: 'Sort the letters.' });
    await model.hold('sorting').reached();

    const compact = (body: Readonly<Record<string, unknown>>) =>
      kap.rest.post<{ readonly accepted_as: string; readonly prompt_id: string }>(`${scenario.sessionPath}:compact`, body);
    expect(await compact({ agent_id: thread.id, instruction: 'Keep the dates.', prompt_id: 'compact-letters' })).toEqual({
      accepted_as: 'queue',
      prompt_id: 'compact-letters',
    });
    await scenario.promptThread(thread.id, 'Sort them by name.', 'by-name');
    model.hold('sorting').release();
    await model.hold('summary').reached();
    expect(lane.requests().at(-1)!.rawBody).toContain('Keep the dates.');
    expect(lane.requests()).toHaveLength(2);
    await expect(compact({ agent_id: thread.id })).rejects.toMatchObject({ code: UNABLE });

    model.hold('summary').release();
    await until('the waiting prompt to be answered', () => lane.requests().length === 3);
    await scenario.waitForThreads({ Letters: 'idle' });
    expect(lane.requests()[2]!.rawBody).toContain('Letters are sorted by date.');
    expect(lane.requests()[2]!.userTextsSinceReply.join('\n')).toContain('Sort them by name.');
    expect((await scenario.thread('Letters')).usage?.turns).toBe(2);
    await kap.waitIdle(scenario.sessionId);
    expect(JSON.stringify(await kap.turns(scenario.sessionId, thread.id))).toContain('Letters are sorted by date.');
    expect(JSON.stringify(await kap.turns(scenario.sessionId))).not.toContain('Letters are sorted by date.');
    await expect(compact({ agent_id: 'thread-nobody' })).rejects.toMatchObject({ code: 40401 });
  });

  test('S-20 a compaction that waits for the turn can be cancelled, and one that runs can be stopped', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Count the stamps.', held('counting', say('Forty stamps.')), held('summary', say('Never said.')), say('Still forty.'));
    const thread = await scenario.createThread({ title: 'Stamps', brief: 'Count the stamps.' });
    await model.hold('counting').reached();
    const compact = (promptId: string) =>
      kap.rest.post<{ readonly accepted_as: string }>(`${scenario.sessionPath}:compact`, { agent_id: thread.id, prompt_id: promptId });
    const abort = (promptId: string) => kap.rest.post(`${scenario.sessionPath}/agents/${thread.id}/queue/${promptId}:abort`);
    expect(await compact('later')).toMatchObject({ accepted_as: 'queue' });
    expect(await abort('later')).toEqual({ aborted: true });
    await expect(abort('later')).rejects.toMatchObject({ code: 40402 });
    model.hold('counting').release();
    await scenario.waitForThreads({ Stamps: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    expect(lane.requests()).toHaveLength(1);

    expect(await compact('now')).toMatchObject({ accepted_as: 'compact' });
    await model.hold('summary').reached();
    await scenario.patchThread(thread.id, { action: 'stop' });
    expect(await scenario.thread('Stamps')).toMatchObject({ status: 'idle' });
    await scenario.promptThread(thread.id, 'Count them again.');
    await until('the answer', () => lane.requests().length === 3);
    await scenario.waitForThreads({ Stamps: 'idle' });
    expect(lane.requests()[2]!.rawBody).toContain('Forty stamps.');
    await kap.waitIdle(scenario.sessionId);
  });

  test('S-21 a skill only the user may start waits for the working thread, survives a restart and shows there as a skill', async ({ kap, model }) => {
    await addSkill(kap, 'stamp', 'disable-model-invocation: true\n', 'Put a stamp on every letter. $ARGUMENTS');
    await addSkill(kap, 'route', 'type: flow\n', 'Plan the way of the letters.');
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Collect the letters.', held('collecting', say('Never said.')), say('Stamped in blue.'), say('The way is planned.'));
    const thread = await scenario.createThread({ title: 'Post', brief: 'Collect the letters.', read_only: true });
    await model.hold('collecting').reached();
    const activate = (name: string, body: Readonly<Record<string, unknown>>) =>
      kap.rest.post(`${scenario.sessionPath}/skills/${name}:activate`, { agent_id: thread.id, ...body });
    expect(await activate('stamp', { args: 'blue', prompt_id: 'stamp-1' })).toMatchObject({ activated: true, prompt_id: 'stamp-1' });
    expect(lane.requests()).toHaveLength(1);
    const socket = await kap.connect();
    await socket.subscribe(scenario.sessionId, { agentIds: [thread.id] });
    const queue = await socket.waitFor((frame) => frame.type === 'queue' && frame['agent_id'] === thread.id);
    expect(queue['inputs']).toMatchObject([{ prompt_id: 'stamp-1', content: [{ type: 'text', text: '/stamp blue' }], skills: [{ name: 'stamp', args: 'blue' }] }]);

    await kap.restart();
    expect(await scenario.thread('Post')).toMatchObject({ status: 'interrupted' });
    expect(lane.requests()).toHaveLength(1);
    await kap.rest.post(`${scenario.sessionPath}/threads:continue`, { thread_ids: [thread.id] });
    await until('the skill to run', () => lane.requests().length === 2);
    await scenario.waitForThreads({ Post: 'idle' });
    expect(lane.requests()[1]!.rawBody.split('Put a stamp on every letter. blue')).toHaveLength(2);
    const shown = (await kap.turns(scenario.sessionId, thread.id)).flatMap((turn) => turn.items as readonly { readonly origin?: unknown }[]);
    expect(shown.map((item) => item.origin)).toContainEqual(expect.objectContaining({ kind: 'skill', name: 'stamp', args: 'blue' }));

    await activate('route', {});
    await until('the flow to run', () => lane.requests().length === 3);
    await scenario.waitForThreads({ Post: 'idle' });
    expect(lane.requests()[2]!.rawBody).toContain('Plan the way of the letters.');
    expect(model.requests('main').some((request) => request.rawBody.includes('Put a stamp'))).toBe(false);
    await expect(activate('nothing', {})).rejects.toMatchObject({ code: 40415 });
    await kap.waitIdle(scenario.sessionId);
  });

  test('S-22 ThreadCompact returns at once, starts no turn and no report, and messages wait for it', async ({ kap, model }) => {
    const scenario = await startProject(kap, { max_concurrent_threads: 1 });
    const lane = model.scriptFor('Weigh the parcels.', say('All weighed.'), held('summary', say('Parcel nine weighs 4 kg.')), say('Weighed again.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const thread = await scenario.createThread({ title: 'Scales', brief: 'Weigh the parcels.' });
    await until('the report', async () => (await scenario.projectMessages('main')).length === 1);
    await scenario.waitForCoordinator();

    model.script(
      call('ThreadCompact', { thread_id: thread.id, keep: 'the weight of parcel nine' }),
      call('SendMessage', { to: thread.id, summary: 'Again', content: 'Weigh them again.' }),
      say('Told the scales.'),
    );
    await kap.prompt(scenario.sessionId, 'Have them weighed again.');
    await model.hold('summary').reached();
    await scenario.waitForCoordinator();
    const answers = model.requests('main').at(-1)!.texts('tool');
    expect(answers.join('\n')).toContain('Compaction started');
    const { compaction_id: compactionId } = JSON.parse(answers.find((text) => text.includes('compaction_id'))!) as { compaction_id: string };
    expect(await scenario.thread('Scales')).toMatchObject({ status: 'queued', compactions: [{ id: compactionId, state: 'running' }] });
    expect(lane.requests()).toHaveLength(2);

    model.hold('summary').release();
    await until('the message to be answered', () => lane.requests().length === 3);
    await scenario.waitForThreads({ Scales: 'idle' });
    await until('the second report', async () => (await scenario.projectMessages('main')).length === 2);
    expect(lane.requests()[2]!.rawBody).toContain('Parcel nine weighs 4 kg.');
    expect(await scenario.thread('Scales')).toMatchObject({ usage: { turns: 2 }, compactions: [{ id: compactionId, state: 'done' }] });
    await kap.waitIdle(scenario.sessionId);
    await kap.restart();
    expect(await scenario.thread('Scales')).toMatchObject({ status: 'idle', compactions: [{ id: compactionId, state: 'done' }] });
  });

  test('S-22 a compaction that the closing app cut off counts as failed, and the thread keeps its conversation', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Fold the maps.', say('Every map is folded.'), held('summary', say('Never said.')), say('Folded twice.'));
    const thread = await scenario.createThread({ title: 'Maps', brief: 'Fold the maps.' });
    await scenario.waitForThreads({ Maps: 'idle' });
    await scenario.waitForCoordinator();
    model.script(call('ThreadCompact', { thread_id: thread.id }), say('Compacting.'));
    await kap.prompt(scenario.sessionId, 'Make room.');
    await model.hold('summary').reached();
    await scenario.waitForCoordinator();
    await kap.restart();
    expect(await scenario.thread('Maps')).toMatchObject({ status: 'idle', compactions: [{ state: 'failed' }] });
    await scenario.promptThread(thread.id, 'Fold them again.');
    await until('the answer', () => lane.requests().length === 3);
    await scenario.waitForThreads({ Maps: 'idle' });
    expect(lane.requests()[2]!.rawBody).toContain('Every map is folded.');
    await kap.waitIdle(scenario.sessionId);
  });

  test('S-23 the coordinator hears which threads are nearly full, also right after a restart', async ({ kap, model }) => {
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const lane = model.scriptFor('Read the long book.', say('Read it.'));
    const thread = await scenario.createThread({ title: 'Reader', brief: 'Read the long book.' });
    await scenario.waitForThreads({ Reader: 'idle' });
    const stored = async () => {
      const file = join(kap.home.dataDir, 'sessions');
      for (const entry of await readdir(file, { recursive: true })) {
        if (!entry.endsWith(`${scenario.sessionId}/threads.json`)) continue;
        const { threads } = JSON.parse(await readFile(join(file, entry), 'utf8')) as { threads: { context?: { limit: number } }[] };
        return threads[0]?.context;
      }
      return undefined;
    };
    await until('the size to be stored', async () => (await stored()) !== undefined);
    const { limit } = (await stored())!;
    lane.script(withUsage({ input: Math.round(limit * 0.83), output: 1, cacheRead: 0, cacheWrite: 0 }, say('Read all of it.')));
    await scenario.promptThread(thread.id, 'Read it to the end.');
    await until('the second answer', () => lane.requests().length === 2);
    await scenario.waitForThreads({ Reader: 'idle' });
    await until('both reports', async () => (await scenario.projectMessages('main')).length === 2);
    await kap.waitIdle(scenario.sessionId);

    await kap.restart();
    model.script(call('ThreadList', {}), say('One is nearly full.'));
    await kap.prompt(scenario.sessionId, 'Who has room?');
    await kap.waitIdle(scenario.sessionId);
    const asked = model.requests('main').at(-1)!;
    expect(asked.rawBody).toContain(`Reader (${thread.id}): 80% full`);
    expect(asked.texts('tool').join('\n')).toContain('"context":"83% full"');
  });
});
