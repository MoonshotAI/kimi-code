import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';

import {
  bash,
  call,
  createGoal,
  glob,
  httpError,
  say,
  write,
  writePlan,
  type ScriptedStep,
  type Step,
} from '@moonshot-ai/testkit/model';
import { rgPath } from '@vscode/ripgrep';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IBootstrapService } from '#/app/bootstrap/bootstrap';

import { stubBootstrap } from '../../../../app/bootstrap/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../../../app/telemetry/stubs';
import {
  appService,
  createCommandRunner,
  execEnvServices,
  hostEnvironmentServices,
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  realHostServices,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../../../harness';

type Mode = Parameters<typeof permissionModeServices>[0];
type Rules = Parameters<typeof permissionRulesServices>[0];
type Answer = Parameters<Awaited<ReturnType<TestAgentContext['takeApprovalRequest']>>['respond']>[0];

const model = useTestkitModel();
const RAN = 'the command ran';
const UNREVIEWED_COMMAND = 'git clean -fdx';
const DANGEROUS_COMMAND = 'rm -rf /';

const rule = (decision: Rules[number]['decision'], pattern: string, reason?: string): Rules[number] => ({
  decision, pattern, scope: 'user', reason,
});
const verdict = (decision: 'allow' | 'deny' | 'escalate', risk: 'low' | 'medium' | 'high', reason = ''): ScriptedStep =>
  say(JSON.stringify({ decision, risk, reason }));

interface Situation {
  readonly mode: Mode;
  readonly rules?: Rules;
  readonly review?: ScriptedStep;
  readonly answer?: Answer;
  readonly nonInteractive?: boolean;
  readonly services?: readonly TestAgentInput[];
  readonly prepare?: (session: TestAgentContext) => Promise<unknown>;
}

async function attempt(step: Step, { mode, rules = [], review, answer, nonInteractive, services = [], prepare }: Situation) {
  const records: TelemetryRecord[] = [];
  const session = await openTestAgent(
    telemetryServices(recordingTelemetry(records)),
    permissionModeServices(mode),
    permissionRulesServices(rules),
    execEnvServices({ processRunner: createCommandRunner(RAN) }),
    ...(nonInteractive === true ? [appService(IBootstrapService, stubBootstrap('/tmp/kimi-code-agent-app-v2-test', process.env, { nonInteractive }))] : []),
    ...services,
    { model: model() },
  );
  try {
    await prepare?.(session);
    model().script(step, say('Done.'));
    if (review !== undefined) model().lane('side').script(review);
    const approval = session.takeApprovalRequest();
    const ended = session.untilTurnEnd();
    await session.rpc.prompt({ input: [{ type: 'text', text: 'Clean up the project.' }] });
    const request = await Promise.race([approval, ended.then(() => undefined)]);
    const asked = (request?.events as readonly { event: string; args: Record<string, unknown> }[] | undefined)
      ?.findLast(({ event }) => event === 'requestApproval')?.args;
    if (request !== undefined) {
      if (answer === undefined) throw new Error(`The user was asked unexpectedly: ${JSON.stringify(asked)}`);
      request.respond(answer);
    }
    await ended;
    const result = model().requests('main').at(-1)!.texts('tool').at(-1)!;
    return {
      result,
      ran: result.includes(RAN),
      asked,
      reviews: model().requests('side').length,
      decisions: records.filter(({ event }) => event === 'permission_policy_decision').map(({ properties }) => properties),
      trigger: records.find(({ event }) => event === 'auto_review_decision')?.properties?.['trigger_policy'],
      goal: (await session.rpc.getGoal({})).goal,
    };
  } finally {
    await session.dispose();
  }
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('before a tool call runs', () => {
  it('a harmless command runs without asking', async () => {
    const { ran, asked } = await attempt(bash('git status'), { mode: 'manual' });
    expect(ran).toBe(true);
    expect(asked).toBeUndefined();
  });

  it('a deny rule stops the call and tells the model why', async () => {
    const { result, ran, asked, decisions } = await attempt(bash('git push'), {
      mode: 'yolo', rules: [rule('deny', 'Bash', 'Ask the release team.')],
    });
    expect(ran).toBe(false);
    expect(asked).toBeUndefined();
    expect(result).toContain('Tool "Bash" was denied by permission rule. Reason: Ask the release team.');
    expect(decisions).toEqual([
      expect.objectContaining({
        turn_id: 0, tool_call_id: 'call_0_0', tool_name: 'Bash', permission_mode: 'yolo',
        policy_name: 'user-configured-deny', decision: 'deny',
      }),
    ]);
  });

  it.each([
    ['secrets/**', 'deny'],
    ['./secrets/**', 'deny'],
    ['././/secrets/**', 'deny'],
    ['/secrets/**', 'deny'],
    ['<project>/secrets/**', 'deny'],
    ['<project>/./secrets/keys/*', 'deny'],
    ['src/**', 'run'],
    ['<project>/src/**', 'run'],
    ['<project>/src/secrets/**', 'run'],
    ['<project>-old/secrets/**', 'run'],
  ])('a rule that protects a folder decides about the file search %s: %s', async (pattern, expected) => {
    vi.stubEnv('PATH', `${dirname(rgPath)}${delimiter}${process.env['PATH']}`);
    const { result } = await attempt(glob({ pattern: pattern.replace('<project>', process.cwd().replaceAll('\\', '/')) }), {
      mode: 'yolo',
      rules: [rule('deny', 'Glob(secrets/**)', 'Keys stay private.')],
      services: [hostEnvironmentServices('/nonexistent')],
    });
    expect(result).toContain(expected === 'run' ? RAN : 'Keys stay private.');
  });

  it.each(['secrets\\**', 'secrets\\keys/*'])('a rule that protects a folder refuses the file search %s on Windows', async (pattern) => {
    const { result } = await attempt(glob({ pattern }), {
      mode: 'yolo',
      rules: [rule('deny', 'Glob(secrets/**)', 'Keys stay private.')],
      services: [hostEnvironmentServices('/nonexistent', 'win32')],
    });
    expect(result).toContain('Keys stay private.');
  });

  it('the user is asked, and the call runs once approved', async () => {
    const { ran, asked, decisions } = await attempt(bash(DANGEROUS_COMMAND), { mode: 'yolo', answer: { decision: 'approved' } });
    expect(asked).toMatchObject({ toolName: 'Bash', display: { kind: 'command', command: DANGEROUS_COMMAND } });
    expect(ran).toBe(true);
    expect(decisions).toEqual([
      expect.objectContaining({ policy_name: 'dangerous-command-ask', decision: 'ask', dangerous_command: expect.anything() }),
    ]);
  });

  it.each([
    String.raw`powershell -NoProfile -Command "Remove-Item -Recurse -Force 'D:\sample-backup'"`,
    `powershell -NoProfile -EncodedCommand ${Buffer.from("Remove-Item -Recurse -Force 'D:\\sample-backup'", 'utf16le').toString('base64')}`,
    String.raw`cmd /c "rd /s /q D:\sample-backup"`,
    'rm -r /workspace/sample-backup',
  ])('asks before the command `%s` runs in yolo mode and never runs it when rejected', async (command) => {
    const { ran, asked, decisions } = await attempt(bash(command), {
      mode: 'yolo',
      answer: { decision: 'rejected' },
    });
    expect(asked).toMatchObject({ toolName: 'Bash', display: { kind: 'command', command } });
    expect(ran).toBe(false);
    expect(decisions).toEqual([
      expect.objectContaining({ policy_name: 'dangerous-command-ask', decision: 'ask' }),
    ]);
  });

  it('leaves files on disk while a recursive rm -r approval is pending in yolo mode', async () => {
    const root = await mkdtemp(join(process.cwd(), 'kc-danger-guard-'));
    const target = join(root, 'sample-backup');
    await mkdir(target);
    await writeFile(join(target, 'notes.txt'), 'keep me');
    const session = await openTestAgent(
      { cwd: root },
      permissionModeServices('yolo'),
      await realHostServices(),
      { model: model() },
    );
    try {
      model().script(bash(`rm -r '${target}'`), say('Done.'));
      const approval = session.takeApprovalRequest();
      const ended = session.untilTurnEnd();
      await session.rpc.prompt({ input: [{ type: 'text', text: 'Clean up the sample folder.' }] });
      const request = await Promise.race([approval, ended.then(() => undefined)]);
      expect(request).toBeDefined();
      expect(existsSync(join(target, 'notes.txt'))).toBe(true);
      request!.respond({ decision: 'rejected' });
      await ended;
      expect(existsSync(join(target, 'notes.txt'))).toBe(true);
    } finally {
      await session.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('a rejected call does not run, and the model gets the feedback', async () => {
    const { result, ran } = await attempt(bash('git push'), {
      mode: 'manual', answer: { decision: 'rejected', feedback: 'Not on a Friday.' },
    });
    expect(ran).toBe(false);
    expect(result).toContain('Not on a Friday.');
  });

  it('plan mode refuses to change other files, whatever the rules allow', async () => {
    const { result, asked, decisions } = await attempt(write({ path: 'src/index.ts', content: 'changed' }), {
      mode: 'yolo', rules: [rule('allow', 'Write')], prepare: (session) => session.rpc.enterPlan({}),
    });
    expect(result).toMatch(/plan mode/i);
    expect(result).toContain('ERROR');
    expect(asked).toBeUndefined();
    expect(decisions).toEqual([]);
  });

  it('plan mode writes the plan file without asking', async () => {
    const { result, asked, decisions } = await attempt(writePlan('# Plan'), {
      mode: 'manual', rules: [rule('ask', 'Write')], prepare: (session) => session.rpc.enterPlan({}),
    });
    expect(result).not.toContain('ERROR');
    expect(asked).toBeUndefined();
    expect(decisions).toEqual([]);
  });

  it.each([false, true])('a command the user typed runs even when the model may not use Bash (auto review: %s)', async (review) => {
    if (review) vi.stubEnv('KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW', '1');
    const rules = [rule('deny', 'Bash')];
    const session = await openTestAgent(
      permissionModeServices('yolo'),
      permissionRulesServices(rules),
      execEnvServices({ processRunner: createCommandRunner(RAN) }),
      { model: model() },
    );
    expect(await session.rpc.getPermission({})).toEqual({ mode: 'yolo', rules });
    expect(await session.rpc.runShellCommand({ command: DANGEROUS_COMMAND })).toMatchObject({ stdout: expect.stringContaining(RAN) });
    expect(model().requests()).toHaveLength(0);
    await session.dispose();
  });

  it('a goal the user does not want is not created, whatever the rules allow', async () => {
    const { result, asked, goal } = await attempt(createGoal('Ship the release'), {
      mode: 'yolo', rules: [rule('allow', 'CreateGoal')], answer: { decision: 'rejected', feedback: 'Not today.' },
    });
    expect(asked).toMatchObject({ toolName: 'CreateGoal' });
    expect(result).toContain('Not today.');
    expect(goal).toBeNull();
  });

  it('a deny rule still applies after the user approves the goal', async () => {
    const { result, asked, goal } = await attempt(createGoal('Ship the release'), {
      mode: 'manual', rules: [rule('deny', 'CreateGoal')], answer: { decision: 'approved' },
    });
    expect(asked).toMatchObject({ toolName: 'CreateGoal' });
    expect(result).toContain('Tool "CreateGoal" was denied by permission rule.');
    expect(goal).toBeNull();
  });
});

describe('auto review', () => {
  const enable = () => { vi.stubEnv('KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW', '1'); };
  const approved = { decision: 'approved' } as const;

  it.each([
    ['when it is turned off', false, 'yolo', bash(DANGEROUS_COMMAND), []],
    ['in Always Ask mode', true, 'manual', bash(UNREVIEWED_COMMAND), []],
    ['for a tool other than Bash or MCP', true, 'yolo', write({ path: '.git/config', content: '[core]' }), []],
    ['when the user wrote a rule to be asked', true, 'yolo', bash(UNREVIEWED_COMMAND), [rule('ask', 'Bash')]],
  ] satisfies [string, boolean, Mode, Step, Rules][])('leaves the question to the user %s', async (_, enabled, mode, step, rules) => {
    if (enabled) enable();
    const { asked, reviews } = await attempt(step, { mode, rules, answer: { decision: 'rejected' } });
    expect(asked).toBeDefined();
    expect(asked?.['approvalDetail']).toBeUndefined();
    expect(reviews).toBe(0);
  });

  it.each([
    ['a tool other than Bash or MCP that the mode allows', 'yolo', call('Lookup', {}, { invalid: true }), []],
    ['a command that a rule allows', 'auto', bash(UNREVIEWED_COMMAND), [rule('allow', 'Bash')]],
    ['a command that only reads', 'auto', bash('git status'), []],
    ['a command that a rule denies', 'yolo', bash(UNREVIEWED_COMMAND), [rule('deny', 'Bash')]],
  ] satisfies [string, Mode, Step, Rules][])('is not needed for %s', async (_, mode, step, rules) => {
    enable();
    const { asked, reviews } = await attempt(step, {
      mode, rules,
      prepare: async (session) => {
        await session.rpc.registerTool({ name: 'Lookup', description: 'Looks something up.', parameters: { type: 'object', properties: {} } });
        void session.untilToolCall({ output: 'found' }).catch(() => undefined);
      },
    });
    expect(asked).toBeUndefined();
    expect(reviews).toBe(0);
  });

  it.each([
    ['a dangerous command', 'yolo', bash(DANGEROUS_COMMAND), [], 'dangerous-command-ask'],
    ['a command the mode would have run', 'yolo', bash(UNREVIEWED_COMMAND), [], 'fallback-ask'],
    ['a command in Never Ask mode', 'auto', bash(UNREVIEWED_COMMAND), [], 'fallback-ask'],
    ['a command that a rule asks about, in Never Ask mode', 'auto', bash(UNREVIEWED_COMMAND), [rule('ask', 'Bash')], 'user-configured-ask'],
  ] satisfies [string, Mode, Step, Rules, string][])('lets %s run without asking', async (_, mode, step, rules, askedBy) => {
    enable();
    const { ran, asked, reviews, decisions, trigger } = await attempt(step, { mode, rules, review: verdict('allow', 'low') });
    expect(ran).toBe(true);
    expect(asked).toBeUndefined();
    expect(reviews).toBe(1);
    expect(decisions).toEqual([expect.objectContaining({ policy_name: 'auto-review', decision: 'approve', review_risk: 'low' })]);
    expect(trigger).toBe(askedBy);
  });

  it('also covers MCP tools', async () => {
    enable();
    const { result, asked, reviews } = await attempt(call('mcp__fs__write_file', {}, { invalid: true }), {
      mode: 'yolo', review: verdict('deny', 'high', 'Not requested.'),
      prepare: (session) => session.rpc.registerTool({ name: 'mcp__fs__write_file', description: 'Writes.', parameters: { type: 'object', properties: {} } }),
    });
    expect(result).toContain('Auto Review denied tool "mcp__fs__write_file"');
    expect(asked).toBeUndefined();
    expect(reviews).toBe(1);
  });

  const narrower = 'Do not retry it or work around the review; continue without this action if possible, or end your reply by stating the exact action and its target and asking the user to confirm.';
  const blocked = 'High-risk actions cannot be authorized through Auto Review. Do not retry it or work around the review; tell the user it was blocked.';
  it.each([
    ['yolo', 'low', narrower],
    ['yolo', 'medium', narrower],
    ['yolo', 'high', blocked],
    ['auto', 'low', narrower],
    ['auto', 'high', blocked],
  ] as const)('tells the model how to proceed after a denial (%s, %s risk)', async (mode, risk, guidance) => {
    enable();
    const { result, ran, asked, decisions } = await attempt(bash(DANGEROUS_COMMAND), {
      mode, review: verdict('deny', risk, 'Removing files was not requested.'),
    });
    expect(ran).toBe(false);
    expect(asked).toBeUndefined();
    expect(result).toContain(`Auto Review denied tool "Bash"; it was not executed. Removing files was not requested. ${guidance}`);
    expect(decisions).toEqual([expect.objectContaining({ policy_name: 'auto-review', decision: 'deny', review_risk: risk, dangerous_command: 'rm -rf' })]);
  });

  const escalation = verdict('escalate', 'medium', 'The scope is unclear.');
  const detail = 'Auto Review had escalated this action for confirmation (medium risk): The scope is unclear.';
  it('asks the user about an unclear command and shows why', async () => {
    enable();
    const { ran, asked, decisions } = await attempt(bash(UNREVIEWED_COMMAND), { mode: 'yolo', review: escalation, answer: approved });
    expect(asked).toMatchObject({ approvalDetail: { outcome: 'escalated', risk: 'medium', reason: 'The scope is unclear.' } });
    expect(ran).toBe(true);
    expect(decisions).toEqual([expect.objectContaining({ decision: 'ask', review_risk: 'medium' })]);
  });

  it.each([
    [{ decision: 'rejected' }, 'because the user rejected the approval request.'],
    [{ decision: 'rejected', feedback: 'Only delete generated/.' }, 'because the user rejected the approval request. User feedback: Only delete generated/.'],
    [{ decision: 'cancelled' }, 'because the approval request was cancelled.'],
  ] satisfies [Answer, string][])('explains an unclear command the user did not approve (%o)', async (answer, cause) => {
    enable();
    const { result, ran } = await attempt(bash(UNREVIEWED_COMMAND), { mode: 'yolo', review: escalation, answer });
    expect(ran).toBe(false);
    expect(result).toContain(`Tool "Bash" was not run ${cause}\n${detail}`);
  });

  it.each([
    ['in Never Ask mode', 'auto', false],
    ['when nobody can answer', 'yolo', true],
  ] as const)('does not run an unclear command %s', async (_, mode, nonInteractive) => {
    enable();
    const { result, ran, asked } = await attempt(bash(UNREVIEWED_COMMAND), { mode, nonInteractive, review: escalation });
    expect(ran).toBe(false);
    expect(asked).toBeUndefined();
    expect(result).toContain('Auto Review did not auto-run tool "Bash" because user authorization is ambiguous. The scope is unclear. Do not retry the same broad or irreversible action. Prefer a reversible or narrower alternative and continue autonomously; only stop to ask the user in your reply if this exact action and target are strictly required.');
  });

  it('leaves the call to the usual rules when the service cannot be reached', async () => {
    enable();
    const { asked, decisions } = await attempt(bash(DANGEROUS_COMMAND), {
      mode: 'yolo', review: httpError(400, { message: 'Bad request.' }), answer: approved,
    });
    expect(asked?.['approvalDetail']).toBeUndefined();
    expect(decisions).toEqual([expect.objectContaining({ policy_name: 'dangerous-command-ask', decision: 'ask' })]);
  });

  describe('that fails', () => {
    const failure = httpError(401, { message: 'The key expired.' });

    it('falls back to asking the user', async () => {
      enable();
      const { ran, asked, decisions } = await attempt(bash(UNREVIEWED_COMMAND), { mode: 'yolo', review: failure, answer: approved });
      expect(asked).toMatchObject({ approvalDetail: { outcome: 'failed', reason: expect.stringContaining('The key expired.') } });
      expect(ran).toBe(true);
      expect(decisions).toEqual([expect.objectContaining({ decision: 'ask', review_error: true })]);
    });

    it.each([
      [{ decision: 'rejected', feedback: 'Wait.' }, 'the user rejected the approval request', ' Reason: Wait.'],
      [{ decision: 'cancelled' }, 'the approval request was cancelled', ''],
    ] satisfies [Answer, string, string][])('explains a command the user did not approve (%o)', async (answer, cause, feedback) => {
      enable();
      const { result, ran } = await attempt(bash(UNREVIEWED_COMMAND), { mode: 'yolo', review: failure, answer });
      expect(ran).toBe(false);
      expect(result).toContain(`Tool "Bash" was not run because ${cause} (Auto Review failed: `);
      expect(result).toMatch(new RegExp(`The key expired\\..*\\)\\.${feedback}$`, 's'));
    });

    it.each([
      ['in Never Ask mode', 'auto', false],
      ['when nobody can answer', 'yolo', true],
    ] as const)('does not run the command %s and asks the model to say so', async (_, mode, nonInteractive) => {
      enable();
      const { result, ran, asked, decisions } = await attempt(bash(DANGEROUS_COMMAND), { mode, nonInteractive, review: failure });
      expect(ran).toBe(false);
      expect(asked).toBeUndefined();
      expect(result).toMatch(/Auto Review could not complete; the tool was not executed: .*The key expired\./);
      expect(result).toContain('inform the user in your response that Auto Review failed and include this reason.');
      expect(decisions).toEqual([expect.objectContaining({ review_error: true, dangerous_command: 'rm -rf' })]);
    });
  });
});
