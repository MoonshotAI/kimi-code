import { expect, test } from '@playwright/test';

import { scenarioLocation, type RecordData } from './record-data';
import { CastRecorder, REPLAY_TYPES } from './replay';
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
  recordings: [],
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
    replays: [],
    logs: [],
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

test('records the pending step when the attempt fails before Playwright reports its duration', () => {
  const message = 'Browser tool page.element.click → PAGE_NOT_READY';
  const record = buildRecord(input({
    attempt: { ...input().attempt, status: 'failed' },
    errors: [{ message }],
    steps: [
      step('检查浏览器对话框', 'test.step', 150, -1),
      step('After Hooks', 'hook', 200, 200, {
        steps: [step('收尾检查', 'test.step', 215, 20, { params: { action: 'closing' } })],
      }),
    ],
  }));
  expect(record.steps[0]).toMatchObject({ startMs: 150, endMs: 215, status: 'failed', interrupted: true });
  expect(record.failure).toMatchObject({ step: 1, message });
  expect(recordProblems(record)).toEqual([]);
  expect(renderMarkdown(record)).toContain('| 检查浏览器对话框 | 中断 | 0.1 秒 | — |');
});

test('preserves normal wall durations and records the observed interval only for a completed rollback', () => {
  const normal = step('normal', 'test.step', 50, 4);
  const instant = step('instant', 'expect', 54, 0);
  const rolledBack = step('rolled back', 'expect', 55, -5);
  const record = buildRecord(input({ steps: [normal, instant, rolledBack], elapsedMsOf: () => 7.8 }));

  expect(record.steps.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[50, 54], [54, 54], [55, 63]]);
  expect(record.steps[0]).not.toHaveProperty('wallDurationMs');
  expect(record.steps[1]).not.toHaveProperty('wallDurationMs');
  expect(record.steps[2]).toMatchObject({ status: 'passed', wallDurationMs: -5 });
  expect(recordProblems(record)).toEqual([]);
  expect(renderMarkdown(record)).toContain('Playwright 原始耗时为 -5 毫秒');
});

test('a completed step with a clock rollback does not hide or invent an interrupted assertion', () => {
  const message = 'the actual failure';
  const record = buildRecord(input({
    attempt: { ...input().attempt, status: 'failed' },
    errors: [{ message }],
    steps: [
      step('completed', 'expect', 90, -1),
      step('failed', 'test.step', 91, -1, { error: { message } }),
    ],
    elapsedMsOf: () => 0,
  }));

  expect(record.steps.map(item => item.status)).toEqual(['passed', 'failed']);
  expect(record.steps.some(item => item.interrupted)).toBe(false);
  expect(record.failure).toMatchObject({ step: 2, message });
  expect(recordProblems(record)).toEqual([]);
});

test('a negative wall duration still fails without a valid measured interval', () => {
  for (const elapsed of [undefined, -1, NaN, Infinity]) {
    const record = buildRecord(input({ steps: [step('incomplete', 'expect', 90, -1)], elapsedMsOf: () => elapsed }));
    expect(recordProblems(record)).toEqual(['step 1 ends before it starts']);
  }
  const corrupt = buildRecord(input({ steps: [step('corrupt', 'expect', 90, NaN)], elapsedMsOf: () => 2 }));
  expect(recordProblems(corrupt)).toEqual(['step 1 has invalid timing']);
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

test('checks that the terminal replay marks every action step once and in order', () => {
  const marked = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' });
  marked.mark('用户发送「Append hi.」');
  const record = buildRecord(input({ replays: [{ name: 'tui-1.cast', contentType: REPLAY_TYPES.cast, text: marked.render() }] }));
  expect(record.problems, '每个动作步骤都有标记时不报问题').toEqual([]);
  const unmarked = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' });
  const missing = buildRecord(input({ replays: [{ name: 'tui-1.cast', contentType: REPLAY_TYPES.cast, text: unmarked.render() }] }));
  expect(missing.problems, '少一个标记时报出对不上的那一步').toEqual([
    'the replay has 0 step marker(s) for 1 action step(s); they first differ at action 1: the step is "用户发送「Append hi.」", the marker is null',
  ]);
  expect(buildRecord(input()).problems, '没有回放（Web、Desktop 或 E2E_RECORD=off）时不检查标记').toEqual([]);
});

test('checks the second terminal’s markers against its own actions across a main terminal restart', () => {
  const first = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' });
  const second = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' });
  const reopened = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' });
  first.mark('重启');
  second.mark('另一个终端发送消息');
  reopened.mark('检查回复');
  const steps = [
    step('另一个终端发送消息', 'test.step', 100, 10, { params: { action: 'secondTerminal.send' } }),
    step('重启', 'test.step', 200, 10, { params: { action: 'restart' } }),
    step('检查回复', 'test.step', 300, 10, { params: { action: 'expectReply' } }),
  ];
  const replays = [
    { name: 'tui-1.cast', contentType: REPLAY_TYPES.cast, text: first.render() },
    { name: 'tui-2.cast', contentType: REPLAY_TYPES.cast, text: reopened.render() },
    { name: 'tui-second-terminal.cast', contentType: REPLAY_TYPES.cast, text: second.render() },
  ];
  expect(buildRecord(input({ steps, replays })).problems, '两边的回放分别按各自的步骤顺序核对').toEqual([]);
  second.mark('多余的步骤');
  replays[2] = { name: 'tui-second-terminal.cast', contentType: REPLAY_TYPES.cast, text: second.render() };
  expect(buildRecord(input({ steps, replays })).problems, '第二个终端里多录的标记会被发现').toContainEqual(expect.stringContaining('2 step marker(s) for 1 action step(s)'));
});

test('puts the product log lines on the steps they were written in, and quotes the lines before the failure', () => {
  const log = [
    `${new Date(START.getTime() + 50).toISOString()} INFO  kimi-code starting`,
    `${new Date(START.getTime() + 150).toISOString()} INFO  turn started`,
    '  a continuation line without a time',
    `${new Date(START.getTime() + 210).toISOString()} ERROR turn failed`,
    '',
  ].join('\n');
  const failed = input({
    attempt: { retry: 0, repeat: 0, status: 'failed', startedAt: START.toISOString(), durationMs: 500, worker: 0 },
    errors: [{ message: 'boom' }],
    logs: [{ name: 'product-log-kimi-code.log', sha256: 'hash', text: log }],
  });
  const steps = [...failed.steps];
  steps[2] = { ...(steps[2] as ReportedStep), error: { message: 'boom' } };
  const record = buildRecord({ ...failed, steps });
  expect(record.logs, '日志按时间落到步骤上，没有时间的行跟着上一行').toEqual([
    { name: 'product-log-kimi-code.log', sha256: 'hash', lines: 4, timed: 3, steps: [{ step: 1, first: 1, last: 1 }, { step: 2, first: 2, last: 3 }, { step: 4, first: 4, last: 4 }] },
  ]);
  expect(record.failure?.log, '失败段引用到失败那一步结束为止的日志，再往后带几行').toEqual([
    `[product-log-kimi-code.log] ${new Date(START.getTime() + 50).toISOString()} INFO  kimi-code starting`,
    `[product-log-kimi-code.log] ${new Date(START.getTime() + 150).toISOString()} INFO  turn started`,
    '[product-log-kimi-code.log]   a continuation line without a time',
    `[product-log-kimi-code.log] ${new Date(START.getTime() + 210).toISOString()} ERROR turn failed`,
  ]);
  expect(renderMarkdown(record), 'Markdown 的失败段带上日志').toContain('失败前后的产品日志：');
});

test('quotes the last 30 log lines written by the end of the failed step and the 10 after it, not up to the end of the attempt', () => {
  const at = (ms: number) => new Date(START.getTime() + ms).toISOString();
  const before = Array.from({ length: 45 }, (_, index) => `${at(150 + index)} INFO before ${index + 1}`);
  const after = Array.from({ length: 15 }, (_, index) => `${at(250 + index)} INFO after ${index + 1}`);
  const failed = input({
    attempt: { retry: 0, repeat: 0, status: 'failed', startedAt: START.toISOString(), durationMs: 500, worker: 0 },
    errors: [{ message: 'boom' }],
    logs: [{ name: 'kimi.log', sha256: 'hash', text: [...before, ...after].join('\n') }],
  });
  const steps = [...failed.steps];
  steps[2] = { ...(steps[2] as ReportedStep), error: { message: 'boom' } };
  const record = buildRecord({ ...failed, steps });
  expect(record.failure?.step, '前提：失败的是在 200 毫秒结束的第 2 步，整次尝试到 500 毫秒').toBe(2);
  expect(record.failure?.log, '只引用到失败那一步结束为止的最后 30 行，再往后 10 行').toEqual([...before.slice(15), ...after.slice(0, 10)].map((line) => `[kimi.log] ${line}`));
});

test('counts an action the scenario runs inside an assertion when it checks the replay markers', () => {
  const cast = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' });
  cast.mark('用户发送「Append hi.」');
  cast.mark('用户发送「/help」');
  const nested = step('Expect "rejects.toThrow"', 'expect', 300, 20, {
    location: { file: FILE, line: 14 },
    steps: [step('用户发送「/help」', 'test.step', 301, 10, { params: { action: 'send', step: '02', args: ['/help'] }, error: { message: 'not allowed' } })],
  });
  const steps = [...input().steps];
  steps.splice(4, 0, nested);
  const record = buildRecord(input({ steps, replays: [{ name: 'tui-1.cast', contentType: REPLAY_TYPES.cast, text: cast.render() }] }));
  expect(record.problems, '断言里跑的动作也打了标记，核对时要算上').toEqual([]);
});

test('keeps earlier Desktop exits and never invents a duration for a pending close', () => {
  const common = { exitMs: 75, exitCode: 0, signal: null, processCloseMs: 80, pipesReleasedMs: null, observedMs: 100 };
  const desktopShutdown = [
    { ...common, launch: 1, context: 'fulfilled', contextMs: 83 },
    { ...common, launch: 2, context: 'pending', contextMs: null, processCloseMs: null, pipesReleasedMs: 10_088, observedMs: 20_088 },
  ] as const;
  const record = buildRecord(input({ data: { ...DATA, launches: 2, desktopShutdown } }));
  expect(record.desktopShutdown).toEqual(desktopShutdown);
  expect(recordProblems(record)).toEqual([]);
  const markdown = renderMarkdown(record);
  expect(markdown).toContain('Playwright 关闭完成于 83 ms');
  expect(markdown).toContain('观察至 20088 ms 仍未完成');
});

test('refuses a passing record without a clean Desktop exit or with an unexplained close', () => {
  const clean = { launch: 1, exitMs: 70, exitCode: 0, signal: null, processCloseMs: 72, pipesReleasedMs: null, observedMs: 75 };
  const record = buildRecord(input());
  for (const context of ['pending', 'rejected'] as const) {
    const item = { ...clean, context, contextMs: context === 'pending' ? null : 75 };
    expect(recordProblems({ ...record, desktopShutdown: [item] })).toHaveLength(1);
  }
  const item = { ...clean, exitCode: 19, context: 'fulfilled' as const, contextMs: 75 };
  expect(recordProblems({ ...record, desktopShutdown: [item] })).toContain('Desktop launch 1 has no clean exit');
});

const timeoutMessage = 'WaitTimeoutError: Timed out after 20000 ms waiting for a request to reach hold "list"';
const wait = { name: 'list', beforeUnit: 1, waitStartedAt: 16_568, timeoutMs: 20_000, timedOutAt: 36_568, teardownStartedAt: 36_600, observedAt: 43_000 };

function timedOutHold(holdTimeout?: RecordData['holdTimeout'], requests = DATA.requests) {
  return buildRecord(input({
    attempt: { ...input().attempt, status: 'failed', durationMs: 42_211 },
    data: { ...DATA, requests, holdTimeout, closing: { ran: false, problems: [] } },
    errors: [{ message: timeoutMessage }],
    steps: input().steps.slice(0, 2),
  }));
}

test('reports the matching request arriving after the timeout and distinguishes teardown from a lost request', () => {
  const late = {
    ...DATA.requests[0]!, index: 1, state: 'aborted' as const,
    receivedAt: 38_536, replyStartedAt: 38_540, settledAt: 40_399,
  };
  const record = timedOutHold({ ...wait, requestIndex: 1, reachedAt: 38_541 }, [...DATA.requests, late]);
  expect(record.failure).toMatchObject({
    message: timeoutMessage, step: null,
    hold: { name: 'list', beforeUnit: 1, waitStartedMs: 15_568, timedOutMs: 35_568, reachedMs: 37_541,
      teardownStartedMs: 35_600, observedMs: 42_000, requestIndex: 1 },
  });
  const markdown = renderMarkdown(record);
  expect(markdown).toContain('等待模型挂起点超时');
  expect(markdown).toContain('请求 #1 在超时后 1968 毫秒收到');
  expect(markdown).toContain('收尾期间中止');
  expect(record.attempt.status).toBe('failed');
});

test('keeps a request that did not reach the pause separate from a wait with no matching request', () => {
  const early = { ...DATA.requests[0]!, receivedAt: 16_580, replyStartedAt: 16_600, settledAt: null, state: 'streaming' as const };
  const waiting = timedOutHold({ ...wait, requestIndex: 0 }, [early]);
  expect(renderMarkdown(waiting)).toContain('请求 #0 在超时前已收到');
  expect(renderMarkdown(waiting)).toContain('截至记录时未到达挂起点');
  expect(renderMarkdown(timedOutHold(wait, [early]))).toContain('截至记录时未见匹配的请求');
  expect(renderMarkdown(timedOutHold({ ...wait, requestIndex: 0, reachedAt: 37_000 }, [early]))).toContain('超时后 432 毫秒到达挂起点');
});

test('does not infer a model timeout from the error text, an unrelated call or inconsistent evidence', () => {
  for (const record of [timedOutHold(), timedOutHold({ ...wait, requestIndex: 9 }), timedOutHold({ ...wait, reachedAt: 1 })]) {
    expect(renderMarkdown(record)).not.toContain('等待模型挂起点超时');
  }
});

test('does not guess the order of an abort and teardown rounded to the same millisecond', () => {
  const aborted = { ...DATA.requests[0]!, state: 'aborted' as const, settledAt: wait.teardownStartedAt - 0.35 };
  const record = timedOutHold({ ...wait, requestIndex: 0 }, [aborted]);
  expect(renderMarkdown(record)).toContain('中止与开始收尾在同一毫秒，先后未确认');
  expect(renderMarkdown(record)).not.toContain('收尾期间中止');
});

test('requires the matching request and pause to fall within the observation window', () => {
  const request = { ...DATA.requests[0]!, state: 'aborted' as const, settledAt: wait.observedAt + 1 };
  const hold = { ...wait, requestIndex: 0 };
  expect(renderMarkdown(timedOutHold(hold, [request]))).not.toContain('等待模型挂起点超时');
  expect(renderMarkdown(timedOutHold({ ...hold, reachedAt: wait.timedOutAt + 1 }))).not.toContain('等待模型挂起点超时');
});
