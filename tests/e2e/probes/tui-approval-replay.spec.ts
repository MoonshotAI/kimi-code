import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { RECORD_DATA, type RecordData } from '../support/record-data';
import { CastRecorder, REPLAY_TYPES, TRUNCATED_MARKER } from '../support/replay';
import type { RunRecord } from '../support/run-record';
import RunRecords from '../support/run-records';

const timeout = 'Error: Timed out after 30000 ms waiting for the transcript to record "Approved:" (last value: undefined)';
const command = 'echo private-sentinel';
const frame = (text: string) => `\x1b[?2026h\x1b[2J\x1b[H${text}\x1b[?2026l`;
const panel = frame(`──────────\r\n▶ Run this command?\r\n$ ${command}\r\n\r\n▶ 1. Approve once\r\n3. Reject\r\n↵ confirm`);
const notice = frame(`Approved: Running: ${command}`);
const reply = frame('The long answer.');

function cast(outputs: string[], { key = '1', before = panel, truncated = false, late = false, previous = false } = {}): string {
  let now = 0;
  const recording = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' }, { now: () => now++ });
  if (truncated) recording.mark(TRUNCATED_MARKER);
  if (previous) {
    recording.mark('用户批准');
    recording.output(panel);
    recording.input('1');
    recording.output(notice);
  }
  recording.mark('用户批准');
  recording.output(before);
  recording.input(key);
  if (late) now += 31_000;
  for (const output of outputs) recording.output(output);
  return recording.render();
}

let sequence = 0;
async function report(text: string | undefined, { surface = 'tui', error = timeout, passed = false, previous = false } = {}) {
  const directory = test.info().outputPath('evidence-' + ++sequence);
  const summary = join(directory, 'summary.md');
  const messages: string[] = [];
  const reporter = new RunRecords({ directory, summary, diagnostic: message => messages.push(message) });
  reporter.onBegin({ rootDir: directory, projects: [{ name: 'tui', use: { surface } }], shard: null });
  const file = 'self-test/expect-tool.spec.ts';
  const title = 'expectTool positive: the command moves off the screen';
  const startTime = new Date('2026-12-20T00:00:00Z');
  const calls = previous ? ['01', '02'] : ['01'];
  const data: RecordData = {
    timeOrigin: startTime.getTime(), launches: 1, steps: [], requests: [], setup: {}, disk: [],
    closing: { ran: false, problems: [] }, recordings: [{ name: 'tui-1.cast', startedAt: 0 }],
    calls: calls.map(step => ({ step, action: 'approve', client: 0, phase: 'driver', outcome: step === calls.at(-1) ? 'threw' : 'returned' })),
  };
  reporter.onTestEnd(
    { title, titlePath: () => ['', 'tui', file, title], annotations: [], location: { file, line: 1 }, repeatEachIndex: 0 },
    {
      startTime, status: passed ? 'passed' : 'failed', duration: 30001, retry: 0, workerIndex: 0, errors: passed ? [] : [{ message: error }],
      steps: calls.map(step => ({
        title: '用户批准', category: 'test.step', params: { step, action: 'approve', args: [] },
        startTime, duration: step === calls.at(-1) ? 30000 : 1, error: step === calls.at(-1) ? { message: error } : undefined, steps: [], attachments: [],
      })),
      attachments: [
        { name: RECORD_DATA, contentType: 'application/json', body: Buffer.from(JSON.stringify(data)) },
        ...(text ? [{ name: 'tui-1.cast', contentType: REPLAY_TYPES.cast, body: Buffer.from(text) }] : []),
      ],
    },
  );
  const flushed = reporter.onEnd();
  expect(await flushed).toBeUndefined();
  const folder = join(directory, 'records/tui');
  const name = readdirSync(folder).find(item => item.endsWith('.json'))!;
  const record = JSON.parse(readFileSync(join(folder, name), 'utf8')) as RunRecord;
  return { record, immediate: flushed === undefined, messages: [messages.join(''), existsSync(summary) ? readFileSync(summary, 'utf8') : '', readFileSync(join(folder, name.replace('.json', '.md')), 'utf8')] };
}

test('a coalesced TUI approval remains a timeout with the same safe frame evidence in all reports', async () => {
  const { record, messages } = await report(cast([frame('Running') + notice + reply]));
  expect(record.failure).toMatchObject({ step: 1, message: timeout });
  expect(record.attempt.status).toBe('failed');
  expect(record.diagnosis).toMatchObject({ phase: 'unseen', step: 1, action: 'approve', target: 'expectTool' });
  expect(record.tuiApproval).toEqual({ step: 1, firstFrame: 2, inLastFrame: false });
  for (const text of messages) {
    expect(text).toContain('第 2 帧出现与命令文字相符的批准行，末帧已不见');
    expect(text).not.toContain('private-sentinel');
  }
});

test('a split frame can still be visible when the observation window ends', async () => {
  const { record } = await report(cast([notice.slice(0, 5), notice.slice(5, -3), notice.slice(-3) + '\x1b[?25l']));
  expect(record.tuiApproval).toEqual({ step: 1, firstFrame: 1, inLastFrame: true });
});

test('an earlier approval with the same title cannot supply a later receipt', async () => {
  const previous = { previous: true };
  const missed = await report(cast([reply], previous), previous);
  expect(missed.record.failure?.step).toBe(2);
  expect(missed.record.tuiApproval).toBeUndefined();
  const matched = await report(cast([notice], previous), previous);
  expect(matched.record.tuiApproval).toEqual({ step: 2, firstFrame: 1, inLastFrame: true });
});

test('a passing negative case, an unrelated timeout and a missing recording stay synchronous', async () => {
  for (const result of [
    await report(cast([notice]), { passed: true }),
    await report(cast([notice]), { surface: 'web' }),
    await report(cast([notice]), { error: 'Error: another failure\n' + timeout }),
    await report(undefined),
  ]) {
    expect(result.immediate).toBe(true);
    expect(result.record.tuiApproval).toBeUndefined();
  }
});

test('an uncertain replay never substitutes for the original error', async () => {
  const other = frame('Approved: Running: another');
  const partial = notice.slice(0, -8);
  const hidden = notice.replace('Approved:', '\x1b[8mApproved:');
  const samples = {
    missing: cast([reply]),
    wrongKey: cast([notice], { key: '2' }),
    incomplete: cast([partial]),
    overwritten: cast([partial + reply.slice(8)]),
    hidden: cast([hidden]),
    concealedTarget: cast([notice], { before: panel.replace(command, '\x1b[8m' + command) }),
    description: cast([notice], { before: panel.replace(command, command + '\r\n  description') }),
    oldReceipt: cast([notice], { before: panel.replace('──────────', `Approved: Running: ${command}\r\n──────────`) }),
    shortened: cast([notice.replace(command, 'echo…')]),
    wrongCommand: cast([other]),
    differentScope: cast([notice.replace('Approved:', 'Approved for session:')]),
    conflict: cast([notice, other]),
    truncated: cast([notice], { truncated: true }),
    unsupported: cast([notice]).replace('"version":3', '"version":4'),
    tooLate: cast([notice], { late: true }),
  };
  for (const [name, text] of Object.entries(samples)) {
    const { record } = await report(text);
    expect(record.tuiApproval, name).toBeUndefined();
    expect(record.failure?.message, name).toBe(timeout);
    expect(record.diagnosis?.action, name).toBe('approve');
  }
});

test('invalid recording syntax still trips the original run record check', async () => {
  await expect(report('not valid JSON')).rejects.toThrow('could not be read');
});
