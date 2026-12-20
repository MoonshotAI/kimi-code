import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { evidenceText, failureEvidence } from '../support/failure-evidence';
import type { RecordData } from '../support/record-data';
import { RECORD_DATA } from '../support/record-data';
import type { RecordStep, RunRecord } from '../support/run-record';
import RunRecords from '../support/run-records';

const file = 'self-test/expect-reply.spec.ts';
const title = 'expectReply negative: does not take an earlier reply';
const secret = 'private prompt';
const location = `${file}:25`;
const error = 'Timed out waiting for the second message';

function step(index: number, action: string, failure?: string): RecordStep {
  return { index, title: action, action, startMs: index * 5, endMs: index * 5 + 10, location, status: failure ? 'failed' : 'passed', error: failure };
}

function sample(): RunRecord {
  return {
    schema: 1, case: { file, title, id: title, line: 5, intent: null, source: null, notes: null, project: 'web', platform: 'linux', surface: 'web', variant: null },
    run: { commit: null, runId: null, runAttempt: null, event: 'local', pr: null, job: null, shard: null, rerun: false },
    attempt: { status: 'failed', durationMs: 99, retry: 0, repeat: 0, startedAt: '2026-12-15T00:00:00Z', worker: 0 },
    steps: [step(1, 'launch'), step(2, 'send'), step(3, 'queue'), step(4, 'queue', error)],
    failure: { step: 4, message: error, log: [], stack: null, expected: null, actual: null, frame: null },
    closing: { ran: false, problems: [] }, model: [], setup: null, disk: null, media: [], logs: [], metrics: [], problems: [],
  };
}

test('a queue failure before expectReply leaves reply attribution untested', () => {
  const record = sample();
  const evidence = failureEvidence(record)!;
  expect(evidence).toMatchObject({ phase: 'unseen', action: 'queue', step: 4, target: 'expectReply', calls: [] });
  expect(evidenceText(evidence)).toContain('未见目标 expectReply');
  expect(failureEvidence({ ...record, case: { ...record.case, file: 'scenarios/turn/queue.spec.ts' } })?.phase).toBe('action');
  expect(failureEvidence({ ...record, attempt: { ...record.attempt, status: 'passed' } })).toBeUndefined();
});

test('a legacy self-test is identified by its file and declaration even if its driver is no longer installed', () => {
  const record = sample();
  const old = { ...record.case, file: 'self-test/retired-action.spec.ts', title: 'retiredAction negative: rejects an invalid selection' };
  const steps = [...record.steps.slice(0, 3), step(4, 'retiredAction', error)];
  expect(failureEvidence({ ...record, case: old, steps })).toMatchObject({ phase: 'target', target: 'retiredAction' });
  expect(failureEvidence({ ...record, case: { ...old, file }, steps })?.target).toBeUndefined();
});

test('an assertion can precede the action it observes, including when the action succeeded', () => {
  const record = sample();
  for (const reason of [undefined, 'unexpected error']) {
    const steps = [...record.steps.slice(0, 3), step(4, 'expect', error), step(5, 'secondTerminal.expectReply', reason)];
    expect(failureEvidence({ ...record, steps })).toMatchObject({
      phase: 'related', related: 5, calls: [5], relatedStatus: reason ? 'failed' : 'passed',
    });
    expect(failureEvidence({ ...record, steps: [...steps, step(6, 'expectReply')] })?.phase).not.toBe('related');
    expect(failureEvidence({ ...record, steps: steps.slice(0, 4) })?.phase).toBe('unknown');
  }
});

test('two expected failures followed by a cleanup error do not implicate the last refusal', () => {
  const record = sample();
  const steps = [step(1, 'launch'), step(2, 'expectReply', 'expected rejection'), step(3, 'expect'), step(4, 'expectReply', 'another rejection'), step(5, 'closing')];
  expect(failureEvidence({ ...record, steps })).toMatchObject({ phase: 'unknown', calls: [2, 4] });
  const cleanup = { home: 'failed' as const, pending: [], samples: [] };
  expect(failureEvidence({ ...record, steps, closing: { ran: true, problems: [] }, desktopCleanup: cleanup })?.phase).toBe('cleanup');
  expect(failureEvidence({ ...record, steps: [...record.steps, step(5, 'queue', error)] })?.phase).toBe('unknown');
  expect(failureEvidence({ ...record, problems: ['missing evidence'] })?.phase).toBe('unknown');
  expect(failureEvidence({ ...record, attempt: { ...record.attempt, status: 'timedOut' } })?.phase).toBe('unknown');
});

test('closing evidence preserves the check that failed and omits its contents', () => {
  const record = sample();
  const steps = [...record.steps.slice(0, 3), step(4, 'closing', error)];
  const closing = { ran: true, problems: [`Pasted image at main request 0: ${secret}`, `The fake Kimi services reported problems: ${secret}`] };
  const evidence = failureEvidence({ ...record, steps, closing })!;
  expect(evidence.phase).toBe('closing');
  expect(evidence.signals).toEqual(['粘贴图片核对', '服务替身对账']);
  expect(evidenceText(evidence)).not.toContain(secret);
});

test('a main request received during stop remains visible even if the request ends aborted', () => {
  const record = sample();
  const send = { ...step(3, 'send'), params: { args: [secret] } };
  const steps = [...record.steps.slice(0, 2), send, { ...step(4, 'stop', error), requests: [0] }];
  const request = { index: 0, lane: 'main', laneIndex: 0, state: 'aborted', receivedMs: 21, settledMs: 32, replyStartedMs: null, bytes: 12, messages: 1, tools: 0, lastUserText: secret, reply: null };
  const show = (lane: string, index: number) => evidenceText(failureEvidence({ ...record, steps, model: [{ ...request, lane, index }] })!);
  expect(show('main', 0)).toContain('主通道请求 #0，与上一步发送的文字相同，最终中止');
  expect(show('main', 0)).not.toContain(secret);
  expect(show('other', 0)).not.toContain('主通道请求');
  expect(show('main', 1)).not.toContain('主通道请求');
});

test('the reporter shows the same safe diagnosis locally, in Markdown and in the job summary', () => {
  const directory = test.info().outputPath('evidence');
  const summary = join(directory, 'summary.md');
  const lines: string[] = [];
  const writer = new RunRecords({ directory, summary, diagnostic: line => lines.push(line) });
  writer.onBegin({ rootDir: directory, projects: [{ name: 'web', use: { surface: 'web' } }], shard: null });
  const data: RecordData = { steps: [], requests: [], recordings: [], setup: {}, disk: [], closing: { ran: false, problems: [] }, timeOrigin: 0, launches: 1 };
  const record = sample();
  const startTime = new Date(record.attempt.startedAt);
  const original = error + secret;
  writer.onTestEnd(
    { title, titlePath: () => ['', 'web', file, title], annotations: [], location: { file, line: 5 }, repeatEachIndex: 0 },
    {
      ...record.attempt, startTime, duration: 99, workerIndex: 0, errors: [{ message: original }],
      attachments: [{ name: RECORD_DATA, body: Buffer.from(JSON.stringify(data)), contentType: 'application/json' }],
      steps: record.steps.map(s => ({
        title: s.title, category: 'test.step', params: { action: s.action }, startTime, duration: 5,
        error: s.error ? { message: original } : undefined, steps: [], attachments: [],
      })),
    },
  );
  expect(writer.onEnd()).toBeUndefined();
  const folder = join(directory, 'records/web');
  const name = readdirSync(folder).find(f => f.endsWith('.json'))!;
  const result = JSON.parse(readFileSync(join(folder, name), 'utf8')) as RunRecord;
  expect(result.attempt.status).toBe('failed');
  expect(result.failure?.message).toBe(original);
  const text = evidenceText(result.diagnosis!);
  expect(text).toContain('第 4 步 queue');
  expect(readFileSync(join(folder, name.replace('.json', '.md')), 'utf8')).toContain(text);
  for (const output of [lines.join(''), readFileSync(summary, 'utf8')]) {
    expect(output).toContain(text);
    expect(output).toContain(name);
    expect(output).not.toContain(secret);
  }
});
