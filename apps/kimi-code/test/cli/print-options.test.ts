import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createGitRepository, fakeMcpServer, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { agent, bash, call, exitPlanMode, fakeModelConfig, held, say, selectTools, write, writePlan, type ModelRequest } from '@moonshot-ai/testkit/model';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { preparePrintRun, restoreAfterPrintRuns, startPrint } from '../helpers/print-run';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

restoreAfterPrintRuns();

function mentions(request: ModelRequest | undefined, phrases: readonly string[]): string[] {
  const sent = JSON.stringify(request?.body);
  return phrases.filter((phrase) => sent.includes(phrase));
}

async function writeSkill(directory: string, name: string): Promise<void> {
  await mkdir(join(directory, name), { recursive: true });
  await writeFile(join(directory, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Use for ${name}.\n---\nSteps.\n`);
}

function review(prompt: string) {
  return agent({ prompt, description: 'Review', run_in_background: true });
}

test('kimi -p -m uses that model for the session, also when it is continued, and leaves new sessions on the default', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('a'), say('b'), say('c'));
  await model.listen();
  const { models = {} } = fakeModelConfig(model);
  const [configured] = Object.values(models);
  await preparePrintRun(testHome, model, { models: { ...models, fast: { ...configured!, model: 'fast-model' } } });

  await startPrint('one', { model: 'fast' }).done;
  await startPrint('two', { continue: true }).done;
  await startPrint('three').done;
  await expect(startPrint('four', { model: 'missing' }).done).rejects.toThrow('Model "missing" is not configured in config.toml.');

  expect(model.requests().map((request) => (request.body as { model: string }).model)).toEqual(['fast-model', 'fast-model', configured!.model]);
});

test('kimi -p offers the skills of the user and the project, and only those of --skills-dir when it is given', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('a'), say('b'));
  await writeSkill(join(testHome.dataDir, 'skills'), 'user-skill');
  await writeSkill(join(testHome.workspace, '.kimi-code', 'skills'), 'project-skill');
  await writeSkill(join(testHome.root, 'team'), 'team-skill');
  await preparePrintRun(testHome, model);

  await startPrint('one').done;
  await startPrint('two', { skillsDirs: ['../team'] }).done;

  const skills = ['user-skill', 'project-skill', 'team-skill'];
  expect(model.requests('main').map((request) => mentions(request, skills))).toEqual([['user-skill', 'project-skill'], ['team-skill']]);
});

test('kimi -p runs the agent that --agent or --agent-file names, keeps it when continued, and lists the agents when the name is unknown', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('a'), say('b'), say('c'), say('d'));
  await mkdir(join(testHome.dataDir, 'agents'));
  await writeFile(join(testHome.dataDir, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews changes.\n---\nYou review changes.\n');
  await writeFile(join(testHome.workspace, 'writer.md'), '---\nname: writer\ndescription: Writes docs.\n---\nYou write docs.\n');
  await preparePrintRun(testHome, model);

  await startPrint('one', { agent: 'reviewer' }).done;
  await startPrint('two', { continue: true }).done;
  await startPrint('three', { agentFiles: ['writer.md'] }).done;
  await startPrint('four').done;
  await expect(startPrint('five', { agent: 'nobody' }).done).rejects.toThrow(/Unknown agent profile: "nobody"\. Available profiles: .*reviewer/);

  const roles = ['You review changes.', 'You write docs.'];
  expect(model.requests('main').map((request) => mentions(request, roles))).toEqual([[roles[0]], [roles[0]], [roles[1]], []]);
});

test('kimi -p gives the model the instructions of the user, the project and enabled plugins, and SYSTEM.md replaces the built-in prompt', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('a'), say('b'));
  const plugin = join(testHome.root, 'citations');
  await mkdir(plugin);
  await writeFile(join(plugin, 'kimi.plugin.json'), JSON.stringify({ name: 'citations', version: '1.0.0', systemPrompt: 'Always cite sources.' }));
  await mkdir(join(testHome.dataDir, 'plugins'), { recursive: true });
  await writeFile(join(testHome.dataDir, 'plugins', 'installed.json'), JSON.stringify({
    version: 1,
    plugins: [{ id: 'citations', root: plugin, source: 'local-path', enabled: true, installedAt: '2026-01-01T00:00:00.000Z' }],
  }));
  await writeFile(join(testHome.dataDir, 'AGENTS.md'), 'Answer briefly.\n');
  await writeFile(join(testHome.workspace, 'AGENTS.md'), 'Use tabs here.\n');
  await preparePrintRun(testHome, model);

  await startPrint('one').done;
  await writeFile(join(testHome.dataDir, 'SYSTEM.md'), 'You are the release bot.\n');
  await startPrint('two').done;

  const instructions = ['Always cite sources.', 'Answer briefly.', 'Use tabs here.'];
  expect(mentions(model.requests('main')[0], instructions)).toEqual(instructions);
  expect(model.requests('main')[1]?.texts('system').join('\n').trim()).toBe('You are the release bot.');
});

test('kimi -p --add-dir resolves the directory from where the command was started and tells the model about it', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('a'));
  await mkdir(join(testHome.root, 'shared-library'));
  await preparePrintRun(testHome, model);

  await startPrint('one', { addDirs: ['../shared-library'] }).done;

  expect(mentions(model.requests('main')[0], ['shared-library'])).toHaveLength(1);
});

test('kimi -p -w starts from --worktree-base, and an unknown base fails without asking the model', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(bash('cat notes.txt'), say('Done'));
  await createGitRepository(testHome.workspace, { files: { 'notes.txt': 'from main\n' }, branches: { release: { 'notes.txt': 'from release\n' } } });
  await preparePrintRun(testHome, model);

  await startPrint('Read the notes.', { worktree: 'fix-auth', worktreeBase: 'release' }).done;
  expect(model.requests('main')[1]?.texts('tool').join('\n')).toContain('from release');
  expect(process.exitCode).toBeUndefined();

  const failed = startPrint('Read the notes.', { worktree: 'fix-other', worktreeBase: 'missing' });
  await failed.done;
  expect(process.exitCode).toBe(1);
  expect(failed.stderr.text()).toContain('"missing" is not a commit, branch or tag in this repository.');
  expect(model.requests('main')).toHaveLength(2);
});

test('kimi -p does not start in Plan mode when default_plan_mode is on', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  const notes = join(testHome.workspace, 'notes.txt');
  model.script(write({ path: notes, content: 'changed\n' }), say('Done'));
  await preparePrintRun(testHome, model, { defaultPlanMode: true });

  const run = startPrint('Change the notes.');
  await run.done;

  expect(await readFile(notes, 'utf8')).toBe('changed\n');
  expect(run.stderr.text()).toContain('default_plan_mode is not applied in print mode');
});

test('a session in Plan mode stays in it after kimi -p wrote a plan nobody could approve', { timeout: TIMEOUTS.server * 3 }, async ({ model, testHome }) => {
  model.script(say('Ready.'), writePlan('# Plan\n\nShip it.\n'), exitPlanMode(), say('The plan is ready.'));
  await preparePrintRun(testHome, model);
  const server = await KapProcess.start({ home: testHome });
  const { id } = await server.createSession();
  await server.prompt(id, 'Hello.');
  await server.waitIdle(id);
  await server.rest.post(`/api/v1/sessions/${id}/profile`, { agent_config: { plan_mode: true } });
  await server.close();

  const run = startPrint('Write the plan.', { session: id });
  await run.done;

  expect(run.stderr.text()).toContain(`review it with \`kimi -r ${id}\``);
  expect(model.requests('main')[3]?.texts('tool').at(-1)).toContain('plan mode stays active');
  const reopened = await KapProcess.start({ home: testHome });
  const { agent: reopenedAgent } = await reopened.rest.post<{ readonly agent: { readonly plan_mode: boolean } }>(`/api/v1/sessions/${id}/profile`, {});
  await reopened.close();
  expect(reopenedAgent.plan_mode).toBe(true);
});

test.for(['status', 'pause', 'next Ship the release'])('kimi -p "/goal %s" starts no goal and is an ordinary message', { timeout: TIMEOUTS.server }, async (subcommand, { model, testHome }) => {
  model.script(say('Answer'));
  await preparePrintRun(testHome, model);

  const run = startPrint(`/goal ${subcommand}`);
  await run.done;

  expect(model.requests('main')[0]?.userTextsSinceReply).toEqual([`/goal ${subcommand}`]);
  expect(run.stdout.text()).toBe('• Answer\n\n');
  expect(run.stderr.text()).not.toContain('Goal [');
  expect(process.exitCode).toBeUndefined();
});

test('kimi -p names the config section it ignores, and runs on a model from the environment when config.toml cannot be read', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('First'), say('Second'));
  await preparePrintRun(testHome, model, { loopControl: { max_steps_per_turn: 'many' } });

  const ignored = startPrint('one');
  await ignored.done;
  expect(ignored.stdout.text()).toBe('• First\n\n');
  expect(ignored.stderr.text()).toContain('Warning: Ignored invalid config section [loop_control]: max_steps_per_turn');

  await writeFile(join(testHome.dataDir, 'config.toml'), '[[[broken');
  vi.stubEnv('KIMI_MODEL_NAME', 'env-model');
  vi.stubEnv('KIMI_MODEL_API_KEY', 'env-key');
  vi.stubEnv('KIMI_MODEL_BASE_URL', model.baseUrl);
  const broken = startPrint('two');
  await broken.done;
  expect(broken.stdout.text()).toBe('• Second\n\n');
  expect(broken.stderr.text()).toMatch(/Error: Failed to parse .*config\.toml/);
});

test('kimi -p stops before asking the model when api_key_env names a variable that is not set, and sends the key once it is', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('Answer'));
  await model.listen();
  const { providers = {} } = fakeModelConfig(model);
  const [name, provider] = Object.entries(providers)[0]!;
  await preparePrintRun(testHome, model, { providers: { [name]: { ...provider, apiKey: undefined, extra: { api_key_env: 'ACME_API_KEY' } } } });

  await expect(startPrint('hello').done).rejects.toThrow(`Provider "${name}" declares api_key_env = "ACME_API_KEY"`);
  expect(model.requests()).toEqual([]);

  vi.stubEnv('ACME_API_KEY', 'acme-key');
  await startPrint('hello').done;
  expect(model.requests()[0]?.authorization).toBe('Bearer acme-key');
});

test('KIMI_CODE_SWARM=1 lets kimi -p run agent swarms', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  const swarm = call('AgentSwarm', { description: 'Check items', prompt_template: 'Report {{item}}.', items: ['alpha', 'beta'] });
  model.script(swarm, say('Off'), swarm, say('On'));
  model.lane('subagent').script(say('one'), say('two'));
  await preparePrintRun(testHome, model);

  await startPrint('Check them.').done;
  expect(model.requests('subagent')).toEqual([]);
  vi.stubEnv('KIMI_CODE_SWARM', '1');
  await startPrint('Check them.').done;

  expect(model.requests('main')[3]?.texts('tool').join('\n')).toContain('completed: 2');
});

test('kimi -p uses the MCP servers of an untrusted project when require_trust is off', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(selectTools('mcp__tickets__next'), call('mcp__tickets__next', {}), say('Done'));
  const tickets = fakeMcpServer('tickets', { tools: [{ name: 'next', description: 'Next ticket', reply: { text: 'TICKET-7' } }] });
  await mkdir(join(testHome.workspace, '.kimi-code'));
  await writeFile(join(testHome.workspace, '.kimi-code', 'mcp.json'), JSON.stringify({ mcpServers: { tickets } }));
  await preparePrintRun(testHome, model, { extra: { workspace: { require_trust: false } } });
  vi.stubEnv('KIMI_CODE_TRUST_WORKSPACE', undefined);

  const run = startPrint('What is next?');
  await run.done;

  expect(model.requests('main')[2]?.texts('tool').join('\n')).toContain('TICKET-7');
  expect(run.stderr.text()).not.toContain('not trusted');
});

test.for([
  { source: 'config.toml', configured: 1, env: undefined },
  { source: 'KIMI_CODE_BACKGROUND_PRINT_MAX_TURNS', configured: 50, env: '1' },
])('kimi -p stops following up on finished background tasks at the limit from $source', { timeout: TIMEOUTS.server }, async ({ configured, env }, { model, testHome }) => {
  model.lane('subagent').script(held('files', say('Files are fine.')), held('docs', say('Never delivered.')));
  model.script(review('Review the files.'), say('First'), review('Review the docs.'), held('second', say('Second'))).unscripted({ reply: say('Never shown') });
  await preparePrintRun(testHome, model, { extra: { task: { print_max_turns: configured } } });
  vi.stubEnv('KIMI_CODE_BACKGROUND_PRINT_MAX_TURNS', env);

  const run = startPrint('Review it.');
  await vi.waitFor(() => {
    expect(run.stdout.text()).toBe('• First\n\n');
  }, { timeout: TIMEOUTS.wait });
  model.hold('files').release();
  await model.hold('docs').reached();
  model.hold('second').release();
  await run.done;

  expect(run.stdout.text()).toBe('• First\n\n• Second\n\n');
  expect(run.stderr.text()).toContain('print steer max turns reached (1), finishing');
});

test('kimi -p follows the background mode and the wait ceiling of the environment over config.toml', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.lane('subagent').script(held('files', say('Never delivered.')));
  model.script(review('Review the files.'), say('Waiting for the review.'));
  await preparePrintRun(testHome, model, { extra: { task: { print_background_mode: 'steer', print_wait_ceiling_s: 600 } } });
  vi.stubEnv('KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE', 'drain');
  vi.stubEnv('KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S', '1');

  const run = startPrint('Review it.');
  await run.done;

  expect(run.stdout.text()).toBe('• Waiting for the review.\n\n');
  expect(model.requests('subagent')[0]?.state).toBe('aborted');
});

test('kimi -p stops a subagent at [subagent] timeout_ms and a turn at max_steps_per_turn when they are set', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.lane('subagent').script(held('review', say('Never delivered.')));
  model.script(agent({ prompt: 'Review the files.', description: 'Review files' }), bash('echo last step'));
  await preparePrintRun(testHome, model, { loopControl: { max_steps_per_turn: 2 }, extra: { subagent: { timeout_ms: 300 } } });

  await expect(startPrint('Review it.').done).rejects.toThrow('Turn exceeded maxSteps=2');

  expect(model.requests('main')[1]?.texts('tool').join('\n')).toContain('Agent timed out after 300 ms.');
});
