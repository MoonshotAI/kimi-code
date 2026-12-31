import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import {
  agent as delegate,
  batch,
  call,
  edit,
  exitPlanMode,
  read,
  say,
  taskStop,
  write,
  writePlan,
  type Step,
} from '@moonshot-ai/testkit/model';
import { join, normalize } from 'pathe';
import { afterEach, beforeEach, expect, it } from 'vitest';

import {
  createCommandRunner,
  execEnvServices,
  homeDirServices,
  hostEnvironmentServices,
  openTestAgent,
  permissionModeServices,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';

const model = useTestkitModel();
const PLAN = '# Plan\n\n1. Update the source file.\n';

let root: string;
let session: TestAgentContext;
let sessions: TestAgentContext[];

beforeEach(async () => {
  root = normalize(await mkdtemp(join(tmpdir(), 'plan-subagent-')));
  sessions = [];
});

afterEach(async () => {
  for (const opened of sessions) await opened.dispose();
  await rm(root, { recursive: true, force: true });
});

async function open(): Promise<void> {
  session = await openTestAgent(
    homeDirServices(join(root, 'home')),
    hostEnvironmentServices(join(root, 'home')),
    permissionModeServices('yolo'),
    execEnvServices({ processRunner: createCommandRunner('') }),
    { model: model(), cwd: root },
  );
  sessions.push(session);
}

async function ask(text: string, ...steps: Step[]): Promise<readonly string[]> {
  const earlier = model().requests('main').at(-1)?.texts('tool').length ?? 0;
  const ended = session.untilTurnEnd();
  model().script(...steps, say('Done.'));
  await session.rpc.prompt({ input: [{ type: 'text', text }] });
  await ended;
  return model().requests('main').at(-1)!.texts('tool').slice(earlier);
}

async function approvePlan(): Promise<void> {
  const approval = session.takeApprovalRequest();
  const ended = session.untilTurnEnd();
  model().script(writePlan(PLAN), exitPlanMode(), say('Plan approved.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Present the plan.' }] });
  (await approval).respond({ decision: 'approved' });
  await ended;
}

async function activePlanPath(): Promise<string> {
  const plan = await session.rpc.getPlan({});
  if (plan === null || plan.path === null) throw new Error('Expected an active plan file');
  return plan.path;
}

function childTools(prompt: string): readonly string[] {
  const request = model().requests().filter((entry) => entry.firstUserText.includes(prompt)).at(-1);
  if (request === undefined) throw new Error(`No subagent request matched ${prompt}`);
  return request.texts('tool');
}

async function fileExists(path: string): Promise<boolean> {
  return readFile(path, 'utf8').then(
    () => true,
    () => false,
  );
}

const approvals = () => session.allEvents.filter(({ event }) => event === 'requestApproval');

it('blocks workspace writes from coder subagents in plan mode while allowing read-only exploration', async () => {
  await open();
  const source = join(root, 'sample-source.txt');
  const childOut = join(root, 'example-marker-output.txt');
  await writeFile(source, 'original');
  await session.rpc.enterPlan({});
  const planPath = await activePlanPath();

  model().scriptFor(
    'Try delegated edits',
    batch(
      read(source),
      write({ path: childOut, content: 'child write' }),
      edit({ path: source, old_string: 'original', new_string: 'edited' }),
      taskStop('bash-abc12345'),
      write({ path: planPath, content: PLAN }),
    ),
    say('Coder finished.'),
  );
  const [delegated] = await ask(
    'Delegate edits.',
    delegate({ description: 'Edit files', prompt: 'Try delegated edits', subagent_type: 'coder' }),
  );

  expect(delegated).toContain('status: completed');
  const coderResults = childTools('Try delegated edits');
  expect(coderResults[0]).toContain('original');
  expect(coderResults[1]).toContain(`You may only write to the current plan file: ${planPath}`);
  expect(coderResults[2]).toContain(`You may only write to the current plan file: ${planPath}`);
  expect(coderResults[3]).toContain('TaskStop is not available in plan mode.');
  expect(coderResults[4]).not.toContain('ERROR');
  expect(await fileExists(childOut)).toBe(false);
  expect(await readFile(source, 'utf8')).toBe('original');
  expect(await readFile(planPath, 'utf8')).toBe(PLAN);

  model().scriptFor('Explore the source', read(source), say('Explored.'));
  const [explored] = await ask(
    'Explore.',
    delegate({ description: 'Explore', prompt: 'Explore the source', subagent_type: 'explore' }),
  );
  expect(explored).not.toContain('ERROR');
  expect(childTools('Explore the source')[0]).toContain('original');
  expect(approvals()).toEqual([]);
  expect(await session.rpc.getPlan({})).not.toBeNull();
});

it('blocks workspace writes from AgentSwarm coder subagents in plan mode', async () => {
  await open();
  await session.rpc.enterPlan({});
  const planPath = await activePlanPath();
  await session.rpc.enterSwarm({ trigger: 'manual' });

  for (const name of ['swarm-note-a.txt', 'swarm-note-b.txt']) {
    model().scriptFor(`Write ${name}`, write({ path: join(root, name), content: 'swarm write' }), say('Done.'));
  }
  const [result] = await ask(
    'Run the swarm.',
    call('AgentSwarm', {
      description: 'Write notes',
      subagent_type: 'coder',
      prompt_template: 'Write {{item}}',
      items: ['swarm-note-a.txt', 'swarm-note-b.txt'],
    }),
  );

  expect(result).toContain('<summary>completed: 2</summary>');
  for (const name of ['swarm-note-a.txt', 'swarm-note-b.txt']) {
    expect(childTools(`Write ${name}`)[0]).toContain(`You may only write to the current plan file: ${planPath}`);
    expect(await fileExists(join(root, name))).toBe(false);
  }
  expect(approvals()).toEqual([]);
  expect(await session.rpc.getPlan({})).not.toBeNull();
});

it('allows subagent workspace writes after the plan is approved', async () => {
  await open();
  const output = join(root, 'example-marker-output.txt');
  await session.rpc.enterPlan({});
  await approvePlan();
  expect(await session.rpc.getPlan({})).toBeNull();

  model().scriptFor('Write after approval', write({ path: output, content: 'written' }), say('Written.'));
  const [result] = await ask(
    'Implement.',
    delegate({ description: 'Write file', prompt: 'Write after approval', subagent_type: 'coder' }),
  );

  expect(result).not.toContain('ERROR');
  expect(await readFile(output, 'utf8')).toBe('written');
});

it('keeps guarding new and resumed subagents after a plan-mode session resumes', async () => {
  await open();
  const output = join(root, 'example-marker-output.txt');
  model().scriptFor(
    'Existing worker',
    say('Ready.'),
    write({ path: output, content: 'from resumed child' }),
    say('Tried.'),
    write({ path: output, content: 'after exit' }),
    say('Written.'),
  );
  const [spawned] = await ask(
    'Start a worker.',
    delegate({ description: 'Start worker', prompt: 'Existing worker', subagent_type: 'coder' }),
  );
  const childId = /agent_id: (\S+)/.exec(spawned!)?.[1];
  expect(childId).toBeDefined();

  await session.rpc.enterPlan({});
  await ask('Draft the plan.', writePlan(PLAN));
  const planPath = await activePlanPath();

  session = await session.resumeFromWire();
  sessions.push(session);

  await ask('Continue the worker.', delegate({ description: 'Continue', prompt: 'Continue', resume: childId! }));
  expect(childTools('Existing worker')[0]).toContain(`You may only write to the current plan file: ${planPath}`);

  model().scriptFor('New worker after resume', write({ path: output, content: 'from new child' }), say('Tried.'));
  await ask('Start another worker.', delegate({ description: 'New worker', prompt: 'New worker after resume', subagent_type: 'coder' }));
  expect(childTools('New worker after resume')[0]).toContain(`You may only write to the current plan file: ${planPath}`);
  expect(await fileExists(output)).toBe(false);

  await approvePlan();
  await ask('Finish the worker.', delegate({ description: 'Finish', prompt: 'Finish', resume: childId! }));
  expect(await readFile(output, 'utf8')).toBe('after exit');
});
