import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { call, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IAgentShellCommandService } from '#/agent/shellCommand/shellCommand';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { COORDINATOR_TOOLS } from '#/features/project/coordinatorTools';
import { ISessionProjectService } from '#/features/project/projectSession';
import { IProjectStoreService } from '#/features/project/projectStore';
import { IAgentSkillService } from '#/features/skill/skillService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const mainIdle = (engine: ProjectEngine) =>
  until('the chat is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

async function ask(engine: ProjectEngine, model: FakeModel, prompt: string): Promise<readonly string[]> {
  const before = model.requests('main').length;
  await engine.prompt(MAIN_AGENT_ID, prompt);
  const request = await model.lane('main').waitForRequest(before);
  await mainIdle(engine);
  return request.view.tools.map((tool) => tool.name);
}

test('the coordinator is offered only its own tools, and a thread keeps all of its tools', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const offered = await ask(engine, model, 'hello');
  expect(offered.filter((name) => !COORDINATOR_TOOLS.has(name))).toEqual([]);
  for (const name of ['ThreadCreate', 'SendMessage', 'Read', 'Grep', 'Glob', 'Write', 'Edit', 'AskUserQuestion', 'Skill']) {
    expect(offered).toContain(name);
  }
  const lane = engine.lane('Alpha');
  lane.script(call('Bash', { command: 'echo from-the-thread' }), say('Done.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()[0]!.view.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['Bash', 'Agent', 'FetchURL', 'TaskList']));
  expect(lane.requests()[1]!.texts('tool').at(-1)).toContain('from-the-thread');
  const allowsMcp = async (agentId: string) =>
    (await getOrRestoreAgent(engine.session, agentId))!.accessor.get(IAgentToolPolicyService).isToolActive('mcp__files__read', 'mcp');
  expect([await allowsMcp(MAIN_AGENT_ID), await allowsMcp(id)]).toEqual([false, true]);
  await mainIdle(engine);
});

test('a refused call says to give the work to a thread, also inside a skill the user runs; the shell of the user works', async ({ open, model }) => {
  const engine = await open();
  const skill = join(engine.home.workspace, '.kimi-code', 'skills', 'release');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: release\ndescription: Releases the app\n---\n\nRun `make release`.\n');
  await engine.restart();
  model.script(
    call('Bash', { command: 'make release' }, { invalid: true }),
    call('FetchURL', { url: 'http://127.0.0.1:1/' }, { invalid: true }),
    call('Agent', { description: 'x', prompt: 'x' }, { invalid: true }),
    say('A thread should do it.'),
  );
  const main = (await getOrRestoreAgent(engine.session, MAIN_AGENT_ID))!;
  await main.accessor.get(IAgentSkillService).activate({ name: 'release' });
  const last = await model.lane('main').waitForRequest(3);
  await mainIdle(engine);
  expect(last.rawBody).toContain('Run `make release`');
  expect(last.texts('tool').map((text) => /may not use (\w+)\. Give this work to a thread/.exec(text)?.[1])).toEqual(['Bash', 'FetchURL', 'Agent']);

  const run = await main.accessor.get(IAgentShellCommandService).run({ command: 'echo by-the-user' });
  expect(run).toMatchObject({ stdout: expect.stringContaining('by-the-user') });
  expect(run.isError).not.toBe(true);
});

test('a chat that was offered more loses it when it joins a project, and gets it back when the project is deleted', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  engine.session = await engine.get(ISessionManager).create({
    workDir: engine.home.workspace,
    ensureMainAgent: true,
    mainAgentBinding: { profile: DEFAULT_AGENT_PROFILE_NAME, model: 'testkit' },
  });
  engine.sessionId = engine.session.id;
  const before = await ask(engine, model, 'before');
  expect(before).toContain('Bash');
  await engine.session.accessor.get(ISessionProjectService).bindProject(engine.projectId);
  await engine.get(IProjectStoreService).update(engine.projectId, { coordinatorSessionId: engine.sessionId });
  await until('the tools are taken back', async () => {
    const tools = (await engine.loop(MAIN_AGENT_ID)).settledTools() ?? [];
    return tools.every(({ name }) => COORDINATOR_TOOLS.has(name));
  });
  model.expectCacheBreak('the chat of a project has other tools');
  const inside = await ask(engine, model, 'inside');
  expect(inside).toContain('ThreadCreate');
  expect(inside).not.toContain('Bash');
  await engine.get(IProjectStoreService).delete(engine.projectId);
  await until('the tools are back', async () =>
    ((await engine.loop(MAIN_AGENT_ID)).settledTools() ?? []).some(({ name }) => name === 'Bash'),
  );
  model.expectCacheBreak('an ordinary chat has other tools');
  expect((await ask(engine, model, 'after')).toSorted()).toEqual(before.toSorted());
});

const ADDED_SINCE = new Set(['ThreadCompact', 'RoleWrite', 'RoleDelete']);

/** Drops the tools from every stored record, the way a version without them wrote the chat. */
function withoutAddedSince(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((entry) => !(typeof entry === 'string' ? ADDED_SINCE.has(entry) : ADDED_SINCE.has((entry as { name?: string } | null)?.name ?? '')))
      .map(withoutAddedSince);
  }
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutAddedSince(entry)]));
}

async function wireFiles(dir: string): Promise<readonly string[]> {
  const entries = await readdir(dir, { recursive: true });
  return entries.filter((entry) => entry.endsWith('wire.jsonl')).map((entry) => join(dir, entry));
}

/** The records of tool changes in every stored log of the chat. */
async function toolRecords(dir: string): Promise<number> {
  const texts = await Promise.all((await wireFiles(dir)).map((file) => readFile(file, 'utf8')));
  return texts.join('\n').split('\n').filter((line) => /"(tools\.settled|tool_select\.tools_changed)"/.test(line)).length;
}

const ADDED_SINCE_NOTICE = /<tools_(?:added|removed)>[^<]*(?:ThreadCompact|RoleWrite|RoleDelete)/;

test('a chat from before ThreadCompact, RoleWrite and RoleDelete gets them in full, and nothing else, once', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(say('Alpha is ready.'), say('The summary.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  await mainIdle(engine);
  const dir = engine.session.accessor.get(ISessionContext).sessionDir;
  await engine.reboot();
  for (const file of await wireFiles(dir)) {
    const lines = (await readFile(file, 'utf8')).split('\n').filter((line) => line.trim() !== '');
    await writeFile(file, `${lines.map((line) => JSON.stringify(withoutAddedSince(JSON.parse(line)))).join('\n')}\n`);
  }
  engine.session = (await engine.get(ISessionManager).resume(engine.sessionId))!;
  await until('the chat has the tools of this version', async () => {
    const settled = new Set(((await engine.loop(MAIN_AGENT_ID)).settledTools() ?? []).map(({ name }) => name));
    return [...ADDED_SINCE].every((name) => settled.has(name));
  });

  const before = model.requests('main').length;
  // The requests before the reboot came from this version and had the tools already, so the prompt cache holds.
  model.script(
    call('ThreadCompact', { thread_id: id }),
    call('Bash', { command: 'echo no' }, { invalid: true }),
    say('Done.'),
  );
  await engine.prompt(MAIN_AGENT_ID, 'Make room in Alpha.');
  const last = await model.lane('main').waitForRequest(before + 2);
  await mainIdle(engine);
  const first = model.requests('main')[before]!;
  const offered = first.view.tools.map((tool) => tool.name);
  expect(offered).toEqual(expect.arrayContaining([...ADDED_SINCE]));
  expect(offered.filter((name) => !COORDINATOR_TOOLS.has(name))).toEqual([]);
  await until('Alpha was compacted', () => engine.thread(id).compactions?.at(-1)?.state === 'done');
  expect(last.texts('tool').at(-1)).toMatch(/may not use Bash\. Give this work to a thread/);
  for (const request of model.requests('main').slice(before)) expect(request.rawBody).not.toMatch(ADDED_SINCE_NOTICE);

  const records = await toolRecords(dir);
  await ask(engine, model, 'again');
  await engine.restart();
  await ask(engine, model, 'and again');
  expect(await toolRecords(dir)).toBe(records);

  const policy = (await getOrRestoreAgent(engine.session, MAIN_AGENT_ID))!.accessor.get(IAgentToolPolicyService);
  expect(policy.isToolActive('RoleDelete')).toBe(true);
  await policy.setSessionDisabledTools(['RoleDelete']);
  expect(policy.isToolActive('RoleDelete')).toBe(false);
});
