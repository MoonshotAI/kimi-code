import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { RECORD_DATA, type RecordData } from '../support/record-data';
import type { ReportedStep, RunRecord } from '../support/run-record';
import RunRecords from '../support/run-records';
import { WINDOWS_CLEANUP, type DesktopCleanup } from '../support/windows-desktop';

function replay(directory: string, status: 'passed' | 'failed', cleanup?: DesktopCleanup, steps: readonly ReportedStep[] = []) {
  mkdirSync(directory, { recursive: true });
  const writer = new RunRecords({ directory, diagnostic: () => {} });
  writer.onBegin({ rootDir: directory, projects: [{ name: 'desktop', use: { surface: 'desktop' } }], shard: null });
  const file = 'self-test/expect-task.spec.ts';
  const title = 'checks a background command';
  const data: RecordData = {
    expectsDesktopCleanup: true, timeOrigin: Date.now(), launches: 1,
    steps: [], requests: [], setup: {}, recordings: [],
    disk: [{ kind: 'added', path: 'build.txt', declared: true }],
    closing: { ran: true, problems: [] },
  };
  const attachment = (name: string, value: unknown) => ({ name, contentType: 'application/json', body: Buffer.from(JSON.stringify(value)) });
  const publish = () => writer.onTestEnd(
    { title, titlePath: () => ['', 'desktop', file, title], annotations: [], location: { file, line: 1 }, repeatEachIndex: 0 },
    {
      status, duration: 100, retry: 0, workerIndex: 0, startTime: new Date(),
      steps, errors: status === 'failed' ? [{ message: 'EPERM: unlink bash.exe' }] : [],
      attachments: [attachment(RECORD_DATA, data), ...(cleanup ? [attachment(WINDOWS_CLEANUP, cleanup)] : [])],
    },
  );
  return { writer, publish };
}

test('a late unlink failure survives in the report beside the earlier disk and closing checks', () => {
  const folder = test.info().outputPath('evidence');
  const cleanup: DesktopCleanup = {
    home: 'failed', pending: [1],
    samples: [{ launch: 1, phase: 'remove', timeMs: 40_510, shells: [] }],
    firstFailure: { code: 'EPERM', image: 'bash.exe', status: 'queried', timeMs: 40_510, owners: [{ pid: 5804, started: '123456', observed: false }] },
  };
  const { writer, publish } = replay(folder, 'failed', cleanup);
  publish();
  expect(writer.onEnd()).toBeUndefined();
  const path = join(folder, 'records', 'desktop');
  const filename = readdirSync(path).find(name => name.endsWith('.json'))!;
  const record = JSON.parse(readFileSync(join(path, filename), 'utf8')) as RunRecord;
  expect(record.failure?.message).toContain('EPERM');
  expect(record.closing).toEqual({ ran: true, problems: [] });
  expect(record.disk).toEqual([{ kind: 'added', path: 'build.txt', declared: true }]);
  expect(record.desktopCleanup).toEqual(cleanup);
  const markdown = readFileSync(join(path, filename.replace('.json', '.md')), 'utf8');
  expect(markdown).toContain('5804@123456');
  expect(markdown).toContain('bash.exe');
  expect(markdown).toContain('EPERM');
});

test('missing, incomplete or failed cleanup cannot be reported as a pass', () => {
  const removed = { home: 'removed', samples: [], pending: [] } as const;
  for (const [i, value] of [undefined, { ...removed, pending: [1] }, { ...removed, home: 'failed' as const }].entries()) {
    const { writer, publish } = replay(test.info().outputPath('invalid-' + i), 'passed', value);
    expect(publish).toThrow('run record problems');
    expect(writer.onEnd()).toEqual({ status: 'failed' });
  }
  const clean = replay(test.info().outputPath('clean'), 'passed', removed);
  clean.publish();
  expect(clean.writer.onEnd()).toBeUndefined();
});

test('a cleanup failure after an expected rejection keeps the action number and the report index separate', () => {
  const folder = test.info().outputPath('late');
  const cleanup: DesktopCleanup = {
    home: 'failed', pending: [],
    samples: [{ launch: 1, phase: 'before-stop', step: 2, timeMs: 100, shells: [] }],
  };
  const step = { category: 'test.step', startTime: new Date(), duration: 1, attachments: [], steps: [] };
  const { publish } = replay(folder, 'failed', cleanup, [
    { ...step, title: 'launch', params: { action: 'launch' } },
    { ...step, title: 'send', params: { step: '01', action: 'send' } },
    { ...step, title: 'expect refusal', category: 'expect' },
    { ...step, title: 'stop', params: { step: '02', action: 'stopTask' }, error: { message: 'already stopped' } },
  ]);
  publish();
  const path = join(folder, 'records', 'desktop');
  const filename = readdirSync(path).find(name => name.endsWith('.json'))!;
  const result = JSON.parse(readFileSync(join(path, filename), 'utf8')) as RunRecord;
  expect(result.failure?.step).toBeNull();
  expect(result.steps[3]).toMatchObject({ action: 'stopTask', status: 'failed', error: 'already stopped' });
  expect(result.desktopCleanup?.samples[0]).toMatchObject({ driverStep: 2, step: 4 });
  expect(readFileSync(join(path, filename.replace('.json', '.md')), 'utf8')).toContain('步骤 4');
});
