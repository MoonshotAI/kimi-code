import { expect, test } from '@playwright/test';

import { scenarioLocation, type RecordData } from './record-data';
import { buildRecord, caseRows, recordProblems, renderMarkdown, type MediaFile, type RecordInput, type ReportedAttachment, type ReportedStep } from './run-record';

const START = new Date('2026-12-09T00:00:00.000Z');
const FILE = '/runner/work/repo/tests/e2e/scenarios/shell/run-command.spec.ts';

function step(title: string, category: string, at: number, duration: number, extra: Partial<ReportedStep> = {}): ReportedStep {
  return { title, category, startTime: new Date(START.getTime() + at), duration, attachments: [], steps: [], ...extra };
}

function frame(name: string): ReportedStep {
  return step(`Attach "${name}"`, 'test.attach', 0, 0, { attachments: [{ name, contentType: 'text/plain', body: Buffer.from(name) }] });
}

function fileOf(attachment: ReportedAttachment): MediaFile {
  return { name: attachment.name, contentType: attachment.contentType, sha256: `hash of ${attachment.name}`, bytes: attachment.body?.byteLength ?? 0 };
}

const DATA: RecordData = {
  timeOrigin: START.getTime() - 1_000,
  launches: 1,
  steps: [{ step: '01', before: 0, after: 1 }],
  requests: [
    {
      index: 0,
      lane: 'main',
      laneIndex: 0,
      state: 'finished',
      receivedAt: 1_150,
      replyStartedAt: 1_151,
      settledAt: 1_160,
      messages: 2,
      bytes: 100,
      tools: 3,
      lastUserText: 'Append hi.',
      reply: { kind: 'reply', label: 'say("Done.")', text: 'Done.' },
    },
  ],
  setup: { workspace: [] },
  disk: [{ path: 'out.txt', kind: 'added', declared: true }],
  closing: { ran: true, problems: [] },
};

function input(overrides: Partial<RecordInput> = {}): RecordInput {
  return {
    case: {
      id: 'shell/run-command.spec.ts › runs a command',
      file: 'scenarios/shell/run-command.spec.ts',
      line: 5,
      title: 'runs a command',
      intent: '批准后命令只跑一次',
      source: '#5327',
      notes: null,
      project: 'acp',
      surface: 'acp',
      variant: null,
      platform: 'linux',
    },
    run: { commit: null, runId: null, runAttempt: null, event: 'local', pr: null, job: null, shard: null, rerun: false },
    attempt: { retry: 0, repeat: 0, status: 'passed', startedAt: START.toISOString(), durationMs: 500, worker: 0 },
    startTime: START,
    steps: [
      step('Before Hooks', 'hook', 0, 1, { steps: [step('Fixture "session"', 'fixture', 0, 1)] }),
      step('启动产品，等到可以输入', 'test.step', 1, 100, { params: { action: 'launch' }, steps: [frame('00 启动完成.txt')] }),
      step('用户发送「Append hi.」', 'test.step', 101, 99, {
        params: { action: 'send', step: '01', args: ['Append hi.'] },
        location: { file: FILE, line: 9 },
        steps: [step('Expect "toBeVisible"', 'expect', 110, 5), frame('01 用户发送「Append hi.」之后.txt')],
      }),
      step('批准后模型只收到一行 hi', 'expect', 200, 1, { params: { expected: ['hi'] }, location: { file: FILE, line: 12 } }),
      step('After Hooks', 'hook', 201, 50, { steps: [step('Fixture "session"', 'fixture', 201, 50, { steps: [step('收尾检查', 'test.step', 202, 40, { params: { action: 'closing' } })] })] }),
    ],
    errors: [],
    data: DATA,
    media: [],
    metrics: [],
    problems: [],
    fileOf,
    ...overrides,
  };
}

test('records the actions, the assertions written in the scenario and the closing checks as the steps, each with its frame', () => {
  const record = buildRecord(input());
  expect(record.steps.map(({ index, title, action, status }) => ({ index, title, action, status }))).toEqual([
    { index: 1, title: '启动产品，等到可以输入', action: 'launch', status: 'passed' },
    { index: 2, title: '用户发送「Append hi.」', action: 'send', status: 'passed' },
    { index: 3, title: '批准后模型只收到一行 hi', action: 'expect', status: 'passed' },
    { index: 4, title: '收尾检查', action: 'closing', status: 'passed' },
  ]);
  expect(record.steps[1]).toMatchObject({ startMs: 101, endMs: 200, location: 'scenarios/shell/run-command.spec.ts:9', params: { args: ['Append hi.'] }, requests: [0], frame: { name: '01 用户发送「Append hi.」之后.txt' } });
  expect(record.steps[0]?.frame?.name).toBe('00 启动完成.txt');
  expect(record.steps[2]?.params).toEqual({ expected: ['hi'] });
  expect(recordProblems(record)).toEqual([]);
});

test('puts the fake model requests on the clock of the attempt', () => {
  const [request] = buildRecord(input()).model;
  expect(request).toMatchObject({ index: 0, receivedMs: 150, replyStartedMs: 151, settledMs: 160, lastUserText: 'Append hi.' });
});

test('names the failed step with the expected and received values, and the frame shown at the failure', () => {
  const message = '批准后模型只收到一行 hi\n\nexpect(received).toEqual(expected)\n\nExpected: ["hi"]\nReceived: ["hi", "hi"]';
  const failed = input({
    attempt: { retry: 0, repeat: 0, status: 'failed', startedAt: START.toISOString(), durationMs: 500, worker: 0 },
    errors: [{ message, stack: `${message}\n    at run-command.spec.ts:12:5` }],
  });
  const steps = [...failed.steps];
  steps[3] = { ...(steps[3] as ReportedStep), error: { message } };
  steps[4] = step('After Hooks', 'hook', 201, 50, { steps: [step('Fixture "session"', 'fixture', 201, 50, { steps: [frame('03 失败时的画面.txt')] })] });
  const record = buildRecord({ ...failed, steps });
  expect(record.failure).toMatchObject({ step: 3, expected: '["hi"]', actual: '["hi", "hi"]', frame: { name: '03 失败时的画面.txt' } });
  expect(record.steps.map((each) => each.status)).toEqual(['passed', 'passed', 'failed']);
  expect(renderMarkdown(record)).toContain('- 哪一步：3 批准后模型只收到一行 hi（scenarios/shell/run-command.spec.ts:12）\n- 期望：["hi"]\n- 实际：["hi", "hi"]');
  expect(recordProblems(record)).toEqual([]);
});

test('names the step that raised the error of the attempt, not an earlier step whose rejection the scenario expected', () => {
  const message = '批准后模型只收到一行 hi\n\nExpected: ["hi"]\nReceived: []';
  const steps = [...input().steps];
  steps[2] = { ...(steps[2] as ReportedStep), error: { message: 'kimi acp rejected the prompt: unknown command /help' } };
  steps[3] = { ...(steps[3] as ReportedStep), error: { message } };
  const record = buildRecord(
    input({
      steps,
      attempt: { retry: 0, repeat: 0, status: 'failed', startedAt: START.toISOString(), durationMs: 500, worker: 0 },
      errors: [{ message }],
    }),
  );
  expect(record.failure?.step).toBe(3);
});

test('names the closing checks as the failed step when only they fail', () => {
  const problems = ['The workspace differs from what the scenario declared:\n- added stray.txt'];
  const steps = [...input().steps];
  steps[4] = step('After Hooks', 'hook', 201, 50, { steps: [step('Fixture "session"', 'fixture', 201, 50, { steps: [step('收尾检查', 'test.step', 202, 40, { params: { action: 'closing' }, error: { message: 'The scenario body passed, but the closing checks failed' } })] })] });
  const record = buildRecord(
    input({
      steps,
      attempt: { retry: 0, repeat: 0, status: 'failed', startedAt: START.toISOString(), durationMs: 500, worker: 0 },
      errors: [{ message: 'The scenario body passed, but the closing checks failed' }],
      data: { ...DATA, closing: { ran: true, problems } },
    }),
  );
  expect(record.failure?.step).toBe(4);
  expect(record.closing?.problems).toEqual(problems);
  expect(renderMarkdown(record)).toContain('## 收尾检查发现的问题');
});

test('reports a record whose model requests lack the times a settled or playing request must have', () => {
  const unsettled = { ...DATA, requests: DATA.requests.map((request) => ({ ...request, settledAt: null })) };
  const playing = { ...DATA, requests: DATA.requests.map((request) => ({ ...request, state: 'streaming' as const, replyStartedAt: null, settledAt: null })) };
  expect(recordProblems(buildRecord(input({ data: unsettled })))).toEqual(['model request #0 is finished but has no settled time']);
  expect(recordProblems(buildRecord(input({ data: playing })))).toEqual(['model request #0 is streaming but has no reply start time']);
});

test('reports a failed attempt without a failure, and a scenario without record data', () => {
  const record = buildRecord(input({ data: undefined }));
  expect(record.problems).toEqual(['the scenario attached no record data, so the model requests, setup and disk changes are missing']);
  expect(recordProblems({ ...record, attempt: { ...record.attempt, status: 'timedOut' } })).toEqual(['the attempt failed but the record has no failure']);
});

test('reads the intent, source and notes of each scenario from the case table, whatever the column order', () => {
  const readme = ['# 命令', '', '## 用例', '', '| 场景 | 来源 | 改动须知 | 保障什么 |', '|---|---|---|---|', '| `run-command` | #5327 | 契约 | 批准后命令只跑一次 |', '', '## 不在这里', '', '| `other` | #1 | x | y |'].join('\n');
  expect([...caseRows(readme)]).toEqual([['run-command', { intent: '批准后命令只跑一次', source: '#5327', notes: '契约' }]]);
});

test('finds the scenario line in a stack trace even when the checkout path has spaces', () => {
  const stack = [
    'Error',
    '    at callerLocation (/Users/example/My Projects/repo/tests/e2e/support/scenario.ts:228:10)',
    '    at async Promise.all (index 0)',
    '    at Object.run (/Users/example/My Projects/repo/tests/e2e/scenarios/shell/run-command.spec.ts:9:5)',
  ].join('\n');
  expect(scenarioLocation(stack)).toEqual({ file: '/Users/example/My Projects/repo/tests/e2e/scenarios/shell/run-command.spec.ts', line: 9, column: 5 });
  expect(scenarioLocation('Error\n    at D:\\a\\my repo\\tests\\e2e\\self-test\\reload.spec.ts:7:3')).toEqual({ file: 'D:\\a\\my repo\\tests\\e2e\\self-test\\reload.spec.ts', line: 7, column: 3 });
});
