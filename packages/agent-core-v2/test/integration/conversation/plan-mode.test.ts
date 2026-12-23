import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import {
  agent as subagent,
  bash,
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
import { dirname, join, normalize } from 'pathe';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';

import { stubBootstrap } from '../../app/bootstrap/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { createMapFs, stubPlanEnvironment } from '../../features/plan/stubs';
import {
  agentService,
  appService,
  createCommandRunner,
  execEnvServices,
  homeDirServices,
  hostEnvironmentServices,
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

type Mode = Parameters<typeof permissionModeServices>[0];
type Answer = Parameters<Awaited<ReturnType<TestAgentContext['takeApprovalRequest']>>['respond']>[0];

const model = useTestkitModel();
const PLAN = '# Plan\n\n1. Do the thing.\n';
const APPROACHES = [
  { label: 'Approach A', description: 'Small change.' },
  { label: 'Approach B', description: 'Larger change.' },
];

let root: string;
let session: TestAgentContext;
let telemetry: TelemetryRecord[];

beforeEach(async () => {
  root = normalize(await realpath(await mkdtemp(join(tmpdir(), 'plan-mode-'))));
  await mkdir(join(root, 'home'));
  await symlink(join(root, 'home'), join(root, 'alias'), 'junction');
  telemetry = [];
});

afterEach(async () => {
  await session.dispose();
  await rm(root, { recursive: true, force: true });
});

async function open(mode: Mode, ...inputs: TestAgentInput[]): Promise<void> {
  session = await openTestAgent(
    homeDirServices(join(root, 'home')),
    hostEnvironmentServices(join(root, 'home')),
    telemetryServices(recordingTelemetry(telemetry)),
    permissionModeServices(mode),
    execEnvServices({ processRunner: createCommandRunner('the command ran') }),
    ...inputs,
    { model: model() },
  );
}

async function send(text: string, ...steps: Step[]): Promise<void> {
  model().script(...steps);
  await session.rpc.prompt({ input: [{ type: 'text', text }] });
}

async function ask(text: string, ...steps: Step[]): Promise<readonly string[]> {
  const earlier = model().requests('main').at(-1)?.texts('tool').length ?? 0;
  const ended = session.untilTurnEnd();
  await send(text, ...steps, say('Done.'));
  await ended;
  return model().requests('main').at(-1)!.texts('tool').slice(earlier);
}

async function planPath(): Promise<string> {
  const path = (await session.rpc.getPlan({}))?.path;
  if (path === undefined || path === null) throw new Error('Expected an active plan');
  return path;
}

const questions = () => session.allEvents.filter(({ event }) => event === 'requestApproval').map(({ args }) => args);
const tracked = (event: string) => telemetry.filter((record) => record.event === event).map(({ properties }) => properties);

async function submitPlan(text: string, answer: Answer, { approaches, after = [say('Understood.')] }: {
  readonly approaches?: typeof APPROACHES;
  readonly after?: readonly Step[];
} = {}): Promise<{ readonly resolved: unknown }> {
  const reviewed = tracked('plan_resolved').length;
  const approval = session.takeApprovalRequest();
  const ended = session.untilTurnEnd();
  await send(text, exitPlanMode(approaches), ...after);
  const { respond } = await approval;
  expect(await session.rpc.getPlan({})).not.toBeNull();
  respond(answer);
  await ended;
  return { resolved: tracked('plan_resolved').slice(reviewed) };
}

it('in plan mode the model can write the plan and look around, but not change anything else', async () => {
  const allow = (pattern: string) => ({ decision: 'allow', scope: 'user', pattern }) as const;
  await open('manual', permissionRulesServices([allow('Read'), allow('Bash'), allow('CronCreate')]));
  const source = join(root, 'main.ts');
  await writeFile(source, 'old');
  await session.rpc.enterPlan({});
  const plan = await planPath();
  const throughAlias = normalize(plan).replace(join(root, 'home'), join(root, 'alias'));
  expect(throughAlias).not.toBe(plan);

  const results = await ask(
    'Plan the change.',
    batch(
      write({ path: source, content: 'new' }),
      edit({ path: source, old_string: 'old', new_string: 'new' }),
      write({ path: join(dirname(throughAlias), 'other.md'), content: 'new' }),
      taskStop('bash-abc12345'),
      call('CronCreate', { cron: '0 9 * * *', prompt: 'Check the build.' }),
      call('CronDelete', { id: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }),
      write({ path: throughAlias, content: PLAN }),
      edit({ path: plan, old_string: 'the thing', new_string: 'one thing' }),
      read(source),
      bash('git status'),
      call('CronList', {}),
    ),
  );

  const [writeSource, editSource, writeOther, stopTask, createCron, deleteCron, ...allowed] = results;
  for (const refused of [writeSource, editSource, writeOther]) {
    expect(refused).toContain('ERROR');
    expect(refused).toContain(`You may only write to the current plan file: ${plan}. Call ExitPlanMode`);
  }
  expect(stopTask).toContain('TaskStop is not available in plan mode. Call ExitPlanMode');
  expect(createCron).toMatch(/CronCreate is not available in plan mode .* Call ExitPlanMode first/);
  expect(deleteCron).toMatch(/CronDelete is not available in plan mode .* Call ExitPlanMode first/);
  expect(allowed.map((result) => result.includes('ERROR'))).toEqual([false, false, false, false, false]);
  expect(allowed[2]).toContain('old');
  expect(allowed[3]).toContain('the command ran');
  expect(await readFile(source, 'utf8')).toBe('old');
  expect(await readFile(plan, 'utf8')).toBe('# Plan\n\n1. Do one thing.\n');
  expect(questions()).toEqual([]);
});

it('plan mode lasts until the user approves the plan, whatever else they answer', async () => {
  await open('auto');
  await session.rpc.enterPlan({});
  const plan = await planPath();
  await ask('Plan the change.', writePlan(PLAN));

  const dismissed = await submitPlan('Show me.', { decision: 'cancelled' });
  expect(model().requests('main').at(-1)!.texts('tool').at(-1)).toContain('Plan approval dismissed. Plan mode remains active.');
  expect(dismissed.resolved).toEqual([expect.objectContaining({ outcome: 'dismissed' })]);

  const revise = await submitPlan('Show me again.', { decision: 'rejected', selectedLabel: 'Revise', feedback: 'Add verification.' });
  expect(model().requests('main').at(-1)!.texts('tool').at(-1)).toContain('Add verification.');
  expect(revise.resolved).toEqual([expect.objectContaining({ outcome: 'revise', has_feedback: true })]);

  const rejected = await submitPlan('Once more.', { decision: 'rejected' }, { after: [] });
  expect(rejected.resolved).toEqual([expect.objectContaining({ outcome: 'rejected' })]);
  expect(await planPath()).toBe(plan);

  const approved = await submitPlan('And now?', { decision: 'approved', selectedLabel: 'Approach B' }, { approaches: APPROACHES });
  const results = model().requests('main').at(-1)!.texts('tool');
  expect(results.at(-2)).toContain('Plan rejected by user. Plan mode remains active.');
  expect(results.at(-1)).toContain('Selected approach: Approach B');
  expect(results.at(-1)).not.toContain('ERROR');
  expect(approved.resolved).toEqual([expect.objectContaining({ outcome: 'approved', chosen_option: 'Approach B' })]);
  expect(await session.rpc.getPlan({})).toBeNull();

  expect(questions()).toMatchObject([
    { toolName: 'ExitPlanMode', display: { kind: 'plan_review', plan: PLAN, path: plan } },
    { toolName: 'ExitPlanMode' },
    { toolName: 'ExitPlanMode' },
    { toolName: 'ExitPlanMode', display: { options: APPROACHES } },
  ]);
  expect(tracked('plan_submitted')).toMatchObject([
    { has_options: false, mode: 'plan' }, { has_options: false }, { has_options: false }, { has_options: true },
  ]);
});

it('after plan mode the model can change files again', async () => {
  await open('manual', permissionRulesServices([{ decision: 'allow', scope: 'user', pattern: 'Write' }]));
  const source = join(root, 'main.ts');
  await session.rpc.enterPlan({});
  const first = await planPath();
  await ask('Plan the change.', writePlan(PLAN));

  const approved = await submitPlan('Show me.', { decision: 'approved' }, { after: [write({ path: source, content: 'new' }), say('Done.')] });
  expect(approved.resolved).toEqual([expect.objectContaining({ outcome: 'approved' })]);
  expect(approved.resolved).not.toEqual([expect.objectContaining({ chosen_option: expect.anything() })]);
  expect(await readFile(source, 'utf8')).toBe('new');

  await session.rpc.enterPlan({});
  expect(await planPath()).not.toBe(first);
  await ask('Plan the next one.', writePlan(PLAN));
  const left = await submitPlan('Show me.', { decision: 'rejected', selectedLabel: 'Reject and Exit' }, { after: [] });
  expect(left.resolved).toEqual([expect.objectContaining({ outcome: 'rejected_and_exited' })]);
  expect(await session.rpc.getPlan({})).toBeNull();
  const [rejection, written] = await ask('Just do it.', write({ path: source, content: 'newer' }));
  expect(rejection).toContain('Plan rejected by user. Plan mode deactivated.');
  expect(written).not.toContain('ERROR');
});

it('a plan is only put to the user when there is one', async () => {
  await open('auto', appService(IBootstrapService, stubBootstrap(join(root, 'home'), process.env, { nonInteractive: true })));

  const [notPlanning] = await ask('Leave plan mode.', exitPlanMode());
  expect(notPlanning).toContain('ExitPlanMode can only be called while plan mode is active.');
  await session.rpc.enterPlan({});
  const [, blank] = await ask('Show me the plan.', writePlan('  \n'), exitPlanMode());
  expect(blank).toContain('No plan file found.');
  expect(tracked('plan_submitted')).toEqual([]);

  const [, unreviewed] = await ask('Now show me the plan.', writePlan(PLAN), exitPlanMode());
  expect(unreviewed).toContain('Nobody can review this plan in a non-interactive run, so plan mode stays active');
  expect(await session.rpc.getPlan({})).toMatchObject({ content: PLAN });
  expect(tracked('plan_submitted')).toHaveLength(1);
  expect(tracked('plan_resolved')).toEqual([]);
  expect(questions()).toEqual([]);
});

it('a subagent cannot write workspace files while the main agent is in plan mode', async () => {
  await open('yolo');
  await session.rpc.enterPlan({});
  const plan = await planPath();
  const notes = join(root, 'notes.txt');
  model().lane('subagent').script(write({ path: notes, content: 'from the subagent' }), say('Blocked.'));
  await ask('Collect notes.', subagent({ description: 'Collect notes', prompt: 'Write the notes.', subagent_type: 'coder' }));

  expect(model().requests('subagent').at(-1)!.texts('tool')[0]).toContain(`You may only write to the current plan file: ${plan}`);
  await expect(readFile(notes, 'utf8')).rejects.toThrow();
  expect(await session.rpc.getPlan({})).not.toBeNull();
});

it('a saved plan stays readable when the tools run on another machine', async () => {
  const remote = new Map<string, string>();
  await open('yolo', agentService(IAgentEnvironmentService, stubPlanEnvironment({ fs: createMapFs(remote), tempDir: '/remote/tmp' })));
  await session.rpc.enterPlan({});
  const plan = normalize(await planPath());
  await ask('Plan the change.', writePlan(PLAN));
  await submitPlan('Show me.', { decision: 'approved' });

  const others = [
    join(dirname(plan), 'nested', 'plan.md'),
    join(dirname(plan), 'plan.txt'),
    plan.replace(join('agents', 'main'), join('agents', 'agent-0')),
    plan.replace('test-session', 'another-session'),
  ];
  for (const path of [plan, ...others]) remote.set(path, 'the copy on the other machine');
  const results = await ask('What was the plan?', batch(...[plan, ...others].map((path) => read(path))));

  expect(results[0]).toContain('Do the thing.');
  expect(results.slice(1)).toEqual(others.map(() => expect.stringContaining('the copy on the other machine')));
  const [written] = await ask('Update the plan.', write({ path: plan, content: 'changed' }));
  expect(written).not.toContain('ERROR');
  expect(remote.get(plan)).toBe('changed');
  expect(await readFile(plan, 'utf8')).toBe(PLAN);
});
