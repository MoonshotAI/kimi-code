import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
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
import { basename, dirname, join, normalize } from 'pathe';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { IAgentEnvironmentService, IBootstrapService } from '#/index';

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
const planCopies = async () => {
  const files = await readdir(join(root, 'home'), { recursive: true });
  const copies = files.map(normalize).filter((file) => /\/v\d+\.md$/.test(file)).toSorted();
  return Promise.all(copies.map(async (file) => [file.split('/').slice(-3).join('/'), await readFile(join(root, 'home', file), 'utf8')]));
};
const planNotes = () => model().requests('main').map(({ remindersSinceReply }) => remindersSinceReply.flatMap((text) => {
  if (text.startsWith('Plan mode is no longer active')) return ['over'];
  if (text.startsWith('Plan mode still active')) return ['short'];
  if (!text.startsWith('Plan mode is active')) return [];
  return [text.includes('Re-entering Plan Mode') ? 'plan exists' : 'full'];
}).join());
const tracked = (event: string) => telemetry.filter((record) => record.event === event).map(({ properties }) => properties);

async function submitPlan(text: string, answer: Answer, { approaches, after = [say('Understood.')] }: {
  readonly approaches?: Parameters<typeof exitPlanMode>[0];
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

it('a subagent is read-only while the main agent is in plan mode and can write after ExitPlanMode', async () => {
  await open('auto');
  await session.rpc.enterPlan({});
  const plan = await planPath();
  const notes = join(root, 'notes.txt');
  await writeFile(notes, 'initial');

  model()
    .lane('subagent')
    .script(
      batch(
        write({ path: notes, content: 'from spawn' }),
        edit({ path: notes, old_string: 'initial', new_string: 'edited' }),
        write({ path: plan, content: '# Hijacked plan\n' }),
        call('CronCreate', { cron: '0 9 * * *', prompt: 'Check the build.' }),
        taskStop('bash-abc12345'),
      ),
      say('Blocked in plan mode.'),
    );
  const [spawnResult] = await ask(
    'Delegate investigation.',
    subagent({ subagent_type: 'coder', description: 'Try mutations', prompt: 'Try writing.' }),
  );
  const childId = /agent_id:\s*([^\s]+)/.exec(spawnResult ?? '')?.[1];
  expect(childId).toBeDefined();

  const spawnToolTexts = model().requests('subagent').at(-1)!.texts('tool');
  expect(spawnToolTexts).toHaveLength(5);
  for (const denied of spawnToolTexts.slice(0, 3)) {
    expect(denied).toContain('ERROR');
    expect(denied).toContain('Plan mode is active on the main agent. Subagents are read-only');
  }
  expect(spawnToolTexts[3]).toContain('ERROR');
  expect(spawnToolTexts[4]).toContain('TaskStop is not available while plan mode is active on the main agent');
  expect(await readFile(notes, 'utf8')).toBe('initial');

  model()
    .lane('subagent')
    .script(
      batch(
        write({ path: notes, content: 'from resume in plan' }),
        edit({ path: notes, old_string: 'initial', new_string: 'resumed edit' }),
      ),
      say('Still blocked on resume.'),
    );
  await ask(
    'Resume while still in plan mode.',
    call('Agent', { resume: childId, description: 'Retry in plan', prompt: 'Retry writing.' }),
  );
  const planResumeTexts = model().requests('subagent').at(-1)!.texts('tool').slice(-2);
  for (const denied of planResumeTexts) {
    expect(denied).toContain('ERROR');
    expect(denied).toContain('Plan mode is active on the main agent. Subagents are read-only');
  }
  expect(await readFile(notes, 'utf8')).toBe('initial');

  await ask('Write the plan.', writePlan(PLAN));
  await submitPlan('Review the plan.', { decision: 'approved' });
  expect(await session.rpc.getPlan({})).toBeNull();

  model()
    .lane('subagent')
    .script(write({ path: notes, content: 'written after plan exit' }), say('Written.'));
  await ask(
    'Resume after plan approval.',
    call('Agent', { resume: childId, description: 'Apply change', prompt: 'Now write the notes.' }),
  );
  expect(await readFile(notes, 'utf8')).toBe('written after plan exit');
});

it('a saved plan stays readable when the tools run on another machine', async () => {
  const remote = new Map<string, string>();
  await open('yolo', agentService(IAgentEnvironmentService, stubPlanEnvironment({ fs: createMapFs(remote), tempDir: '/remote/tmp' })));
  await session.rpc.enterPlan({});
  const plan = normalize(await planPath());
  const [, refused] = await ask('Plan the change.', writePlan(PLAN), write({ path: '/remote/work/main.ts', content: 'new' }));
  expect(refused).toContain('You may only write to the current plan file');
  expect([...remote]).toEqual([]);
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

it('every plan waits for the user, whatever the settings and earlier answers allow', async () => {
  const rule = (decision: 'allow' | 'deny', pattern: string) => ({ decision, scope: 'user', pattern }) as const;
  await open('yolo', permissionRulesServices([rule('allow', 'ExitPlanMode'), rule('deny', 'Write')]));
  const options = [{ label: 'Approach A', description: 'Small change.' }, { label: 'Approach B' }];
  let saved = '';

  for (const mode of ['yolo', 'auto', 'manual'] as const) {
    await session.rpc.setPermission({ mode });
    await session.rpc.enterPlan({});
    saved = await planPath();
    expect(await ask('Plan the change.', writePlan(PLAN))).toEqual([expect.not.stringContaining('ERROR')]);
    const { resolved } = await submitPlan('Show me.', { decision: 'approved', scope: 'session', selectedLabel: 'Approach B' }, { approaches: options });
    expect(resolved).toEqual([expect.objectContaining({ outcome: 'approved', chosen_option: 'Approach B' })]);
    expect(await session.rpc.getPlan({})).toBeNull();
  }

  expect(questions()).toHaveLength(3);
  expect(questions()).toMatchObject(Array.from({ length: 3 }, () => ({
    toolName: 'ExitPlanMode',
    action: 'Presenting plan and exiting plan mode',
    display: { plan: PLAN, options: [{ label: 'Approach A' }, { label: 'Approach B' }] },
  })));
  const approved = model().requests('main').at(-1)!.texts('tool').at(-1);
  expect(approved).toContain('Plan mode deactivated');
  expect(approved).toContain(`Plan saved to: ${saved}`);
  expect(approved).toContain(`## Approved Plan:\n${PLAN.trim()}`);
  const [refused] = await ask('Change it.', write({ path: join(root, 'main.ts'), content: 'new' }));
  expect(refused).toContain('denied by permission rule');
});

it('turning a plan down ends the turn, but commands already asked for still run under the usual permissions', async () => {
  await open('yolo');
  await session.rpc.enterPlan({});
  await ask('Plan the change.', writePlan(PLAN));

  const approval = session.takeApprovalRequest();
  const ended = session.untilTurnEnd();
  await send('Show me, then clean up.', batch(exitPlanMode(), bash('rm build.log')));
  (await approval).respond({ decision: 'rejected', selectedLabel: 'Reject' });
  await ended;
  expect(await session.rpc.getPlan({})).not.toBeNull();

  const toolResults = (await session.persistedWireRecords()).flatMap(({ type, event }) =>
    type === 'context.append_loop_event' && (event as { type: string }).type === 'tool.result' ? [event] : [],
  );
  expect(toolResults).toContainEqual(
    expect.objectContaining({
      result: {
        output: 'Plan rejected by user. Plan mode remains active.',
        isError: true,
        stopTurn: true,
      },
    }),
  );

  const [rejection, cleaned] = await ask('What happened?');
  expect(rejection).toContain('Plan rejected by user. Plan mode remains active.');
  expect(cleaned).toContain('the command ran');
  expect(questions()).toMatchObject([{ toolName: 'ExitPlanMode' }]);

  await session.rpc.setPermission({ mode: 'manual' });
  const command = session.takeApprovalRequest();
  const answered = ask('Clean up again.', bash('rm build.log'));
  (await command).respond({ decision: 'rejected' });
  expect((await answered).at(-1)).not.toContain('the command ran');
  expect(questions().at(-1)).toMatchObject({ toolName: 'Bash' });
});

it('the plan and every version shown to the user are kept on disk, also across a restart', async () => {
  await open('auto');
  await session.rpc.enterPlan({});
  const plan = await planPath();
  const id = basename(plan, '.md');
  expect(normalize(plan)).toMatch(/\/agents\/main\/plans\/[a-z0-9-]+\.md$/);
  expect(await readdir(dirname(plan))).toEqual([]);
  expect(model().requests()).toEqual([]);

  await ask('Plan the change.', writePlan('# A first idea'));
  await session.rpc.clearPlan({});
  expect(await session.rpc.getPlan({})).toMatchObject({ path: plan, content: '' });
  expect(await readFile(plan, 'utf8')).toBe('');
  await ask('Start over.', writePlan(PLAN));
  expect(await planCopies()).toEqual([]);
  await submitPlan('Show me.', { decision: 'rejected', selectedLabel: 'Revise' });
  expect(await planCopies()).toEqual([[`plan/${id}/v1.md`, PLAN]]);

  const live = session;
  session = await live.resumeFromWire();
  await live.dispose();
  expect(await session.rpc.getPlan({})).toMatchObject({ path: plan, content: PLAN });
  const revised = `${PLAN}2. Check it.\n`;
  await ask('Add a check.', writePlan(revised));
  await submitPlan('Show me again.', { decision: 'approved' });

  expect(await planCopies()).toEqual([[`plan/${id}/v1.md`, PLAN], [`plan/${id}/v2.md`, revised]]);
  expect(await readFile(plan, 'utf8')).toBe(revised);
  const shown = (await session.persistedWireRecords()).filter(({ type }) => type === 'plan.revision');
  expect(shown).toMatchObject([PLAN, revised].map((content, index) => ({
    id, version: index + 1, key: `plan/${id}/v${index + 1}.md`, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'),
  })));
});

it('a session saved by an earlier version goes on with its plan', async () => {
  await open('auto');
  await session.rpc.enterPlan({});
  const plans = dirname(await planPath());
  await session.dispose();
  await writeFile(join(plans, 'existing-plan.md'), PLAN);
  await open('auto');
  await session.restore([
    { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 0 },
    { type: 'plan_mode.enter', agentId: 'main', id: 'existing-plan' },
  ]);

  expect(await session.rpc.getPlan({})).toMatchObject({ id: 'existing-plan', content: PLAN });
  expect(normalize(await planPath())).toBe(join(plans, 'existing-plan.md'));
  await ask('Continue.');
  expect(planNotes()).toEqual(['plan exists']);
  expect(model().request(0).remindersSinceReply.join()).toContain('Read the existing plan file');
});

it('the model hears about plan mode when it starts, now and then while it lasts, and once when it is over', async () => {
  await open('yolo');
  await ask('Plan first.', call('EnterPlanMode', {}, { invalid: true }));
  expect(model().request(0).view.tools.map(({ name }) => name)).not.toContain('EnterPlanMode');
  expect(await session.rpc.getPlan({})).toBeNull();
  expect(planNotes()).toEqual(['', '']);

  await session.rpc.enterPlan({});
  await ask('Plan the change.', bash('git status'), bash('git log'), bash('git diff'), writePlan(PLAN));
  expect(planNotes().slice(2)).toEqual(['full', '', 'short', '', 'short']);
  expect(model().requests('main').at(-1)!.remindersSinceReply.join()).toContain(`Plan file: ${await planPath()}`);

  await ask('Never mind that.');
  expect(planNotes().at(-1)).toBe('full');
  expect(await session.rpc.undoHistory({ count: 1 })).toBe(1);
  model().expectCacheBreak('the undone question');
  await ask('Is it ready?');
  expect(model().requests('main').at(-1)!.texts('user').at(-1)).toContain('Plan mode is active');

  await submitPlan('Show me.', { decision: 'approved' }, { after: [bash('git status'), say('Done.')] });
  await ask('Thanks.');
  expect(planNotes().slice(9)).toEqual(['full', 'over', '', '']);
});

it('the user turns plan mode on and off, and every client sees it', async () => {
  await open('yolo');
  const shown = () => (session.newEvents() as readonly { event: string; args: { planMode?: boolean } }[])
    .filter(({ event, args }) => event === 'agent.status.updated' && args.planMode !== undefined).map(({ args }) => args.planMode);

  await session.rpc.enterPlan({});
  await expect(Promise.resolve().then(() => session.rpc.enterPlan({}))).rejects.toThrow('Already in plan mode');
  expect(shown()).toEqual([true]);
  await session.rpc.cancelPlan({});
  expect(shown()).toEqual([false]);
  expect(await session.rpc.getPlan({})).toBeNull();
  await ask('Change it.', write({ path: join(root, 'main.ts'), content: 'new' }));
  expect(await readFile(join(root, 'main.ts'), 'utf8')).toBe('new');
});
