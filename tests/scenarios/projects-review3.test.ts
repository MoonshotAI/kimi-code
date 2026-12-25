import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTestHome, until, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapHarness } from '@moonshot-ai/testkit/kap';
import { call, fakeModelConfig, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { ProjectScenario, startProject, type ProjectDto } from './support/projects';
import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

async function addSkill(home: TestHome, name: string, text: string): Promise<void> {
  const dir = join(home.workspace, '.kimi-code', 'skills', name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} for tests\n---\n\n${text}\n`);
}

async function inProcess(model: FakeModel, run: (kap: KapProcess, scenario: ProjectScenario) => Promise<void>): Promise<void> {
  const home = await createTestHome('projects-review3');
  await model.listen();
  await writeKimiConfig(home.dataDir, fakeModelConfig(model));
  await addSkill(home, 'stamp', 'Put a stamp on every letter. $ARGUMENTS');
  await addSkill(home, 'route', 'Plan the way of the letters.');
  const kap = await KapProcess.start({ home });
  try {
    model.lane('main').unscripted({ reply: say('Noted.') });
    const project = await kap.rest.post<ProjectDto>('/api/v1/projects', { name: 'Review', workspace_path: home.workspace });
    const { session } = await kap.rest.post<{ readonly session: { readonly id: string } }>(`/api/v1/projects/${project.id}/sessions`, { set_as_primary: true });
    await run(kap, new ProjectScenario(kap as unknown as KapHarness, project, session.id));
  } finally {
    await kap.close();
    await home.remove();
  }
}

describe('Projects, third review', () => {
  test('a skill that waits for a thread and is sent again after a restart runs once', { timeout: 90_000 }, async ({ model }) => {
    await inProcess(model, async (kap, scenario) => {
      const lane = model.scriptFor('Collect the letters.', held('collecting', say('Never said.')));
      lane.unscripted({ reply: say('Stamped.') });
      const thread = await scenario.createThread({ title: 'Post', brief: 'Collect the letters.' });
      await model.hold('collecting').reached();
      const activate = () => kap.rest.post(`${scenario.sessionPath}/skills/stamp:activate`, { agent_id: thread.id, args: 'blue', prompt_id: 'stamp-1' });
      await activate();
      await kap.restart();
      expect(await scenario.thread('Post')).toMatchObject({ status: 'interrupted' });
      await activate();
      await kap.rest.post(`${scenario.sessionPath}/threads:continue`, { thread_ids: [thread.id] });
      await until('the skill to run', () => lane.requests().length >= 2);
      await scenario.waitForThreads({ Post: 'idle' });
      await kap.waitIdle(scenario.sessionId);
      const shown = (await kap.turns(scenario.sessionId, thread.id)).flatMap((turn) => turn.items as readonly { readonly origin?: { readonly kind?: string } }[]);
      expect(shown.filter((item) => item.origin?.kind === 'skill')).toHaveLength(1);
    });
  });

  test('the prompt id of a skill that ran is refused for another skill after a restart', { timeout: 90_000 }, async ({ model }) => {
    await inProcess(model, async (kap, scenario) => {
      const activate = (name: string, args: string) => kap.rest.post(`${scenario.sessionPath}/skills/${name}:activate`, { args, prompt_id: 'skill-1' });
      await activate('stamp', 'blue');
      await kap.waitIdle(scenario.sessionId);
      await expect(activate('route', 'red')).rejects.toMatchObject({ code: 40927 });
      await kap.restart();
      await expect(activate('stamp', 'blue')).resolves.toMatchObject({ activated: true });
      await expect(activate('route', 'red')).rejects.toMatchObject({ code: 40927 });
    });
  });

  test('after a restart the prompt id of a skill that ran is refused for another skill, other arguments and a plain text, before anything is sent again', { timeout: 90_000 }, async ({ model }) => {
    await inProcess(model, async (kap, scenario) => {
      const activate = (name: string, args: string) => kap.rest.post(`${scenario.sessionPath}/skills/${name}:activate`, { args, prompt_id: 'skill-1' });
      await activate('stamp', 'blue');
      await kap.waitIdle(scenario.sessionId);
      const ran = model.requests('main').length;
      await kap.restart();
      await expect(activate('route', 'blue')).rejects.toMatchObject({ code: 40927 });
      await expect(activate('stamp', 'red')).rejects.toMatchObject({ code: 40927 });
      await expect(kap.prompt(scenario.sessionId, 'Put a stamp on every letter.', { promptId: 'skill-1' })).rejects.toMatchObject({ code: 40927 });
      await expect(activate('stamp', 'blue')).resolves.toMatchObject({ activated: true, prompt_id: 'skill-1' });
      await kap.waitIdle(scenario.sessionId);
      expect(model.requests('main')).toHaveLength(ran);
    });
  });

  test('after a restart the prompt id of a skill that still waits is refused for another skill', { timeout: 90_000 }, async ({ model }) => {
    await inProcess(model, async (kap, scenario) => {
      const lane = model.scriptFor('Collect the letters.', held('collecting', say('Never said.')));
      lane.unscripted({ reply: say('Stamped.') });
      const thread = await scenario.createThread({ title: 'Post', brief: 'Collect the letters.' });
      await model.hold('collecting').reached();
      const activate = (name: string, args: string) => kap.rest.post(`${scenario.sessionPath}/skills/${name}:activate`, { agent_id: thread.id, args, prompt_id: 'stamp-1' });
      await activate('stamp', 'blue');
      await kap.restart();
      await expect(activate('route', 'blue')).rejects.toMatchObject({ code: 40927 });
      await expect(activate('stamp', 'red')).rejects.toMatchObject({ code: 40927 });
      await expect(activate('stamp', 'blue')).resolves.toMatchObject({ activated: true });
    });
  });

  test('a shorter text under a used prompt id is refused after a restart', { timeout: 90_000 }, async ({ model }) => {
    await inProcess(model, async (kap, scenario) => {
      await kap.prompt(scenario.sessionId, 'Delete the logs of last year.', { promptId: 'p-1' });
      await kap.waitIdle(scenario.sessionId);
      await expect(kap.prompt(scenario.sessionId, 'Delete the logs', { promptId: 'p-1' })).rejects.toMatchObject({ code: 40927 });
      await kap.restart();
      await expect(kap.prompt(scenario.sessionId, 'Delete the logs', { promptId: 'p-1' })).rejects.toMatchObject({ code: 40927 });
    });
  });

  test('a prompt that waits for a thread and is sent again after a restart runs once', { timeout: 90_000 }, async ({ model }) => {
    await inProcess(model, async (kap, scenario) => {
      const lane = model.scriptFor('Collect the letters.', held('collecting', say('Never said.')));
      lane.unscripted({ reply: say('Fine.') });
      const thread = await scenario.createThread({ title: 'Post', brief: 'Collect the letters.' });
      await model.hold('collecting').reached();
      const send = (text = 'Sort them.') => kap.prompt(scenario.sessionId, text, { agentId: thread.id, promptId: 'sort' });
      await send();
      await kap.restart();
      await send();
      await expect(send('Burn them.')).rejects.toMatchObject({ code: 40927 });
      await kap.rest.post(`${scenario.sessionPath}/threads:continue`, { thread_ids: [thread.id] });
      await until('it runs', () => lane.requests().length >= 2);
      await scenario.waitForThreads({ Post: 'idle' });
      await kap.waitIdle(scenario.sessionId);
      const items = (await kap.turns(scenario.sessionId, thread.id)).flatMap((turn) => turn.items);
      expect(items.filter((item) => item['text'] === 'Sort them.')).toHaveLength(1);
    });
  });

  test('a thread whose role may neither edit nor run commands does not write through a skill', async ({ kap, model }) => {
    await addSkill(kap.home as TestHome, 'stamp', 'Write stamp.txt.');
    const scenario = await startProject(kap);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const file = join(kap.home.workspace, 'stamp.txt');
    const lane = model.scriptFor('Collect the letters.', say('Ready.'), call('Write', { path: file, content: 'x' }), call('Bash', { command: `echo x > ${file}` }), say('Could not.'));
    const role = await scenario.addRoleThatChangesNothing('Looker');
    const thread = await scenario.createThread({ title: 'Post', brief: 'Collect the letters.', role });
    await scenario.waitForThreads({ Post: 'idle' });
    await kap.rest.post(`${scenario.sessionPath}/skills/stamp:activate`, { agent_id: thread.id, prompt_id: 'stamp-1' });
    await until('the tools answered', () => lane.requests().length === 4);
    await scenario.waitForThreads({ Post: 'idle' });
    await kap.waitIdle(scenario.sessionId);
    await expect(access(file)).rejects.toThrow();
  });
});
