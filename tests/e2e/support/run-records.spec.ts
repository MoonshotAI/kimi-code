import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { RECORD_DATA, type RecordData } from './record-data';
import { CastRecorder, REPLAY_TYPES } from './replay';
import type { ReportedAttachment, RunRecord } from './run-record';
import RunRecords from './run-records';

function attemptOf(file: string, attachments: readonly ReportedAttachment[]) {
  return {
    test: { title: 'runs a command', location: { file: join('/runner', file), line: 5 }, annotations: [], repeatEachIndex: 0, titlePath: () => ['', 'acp', file, 'runs a command'] },
    result: { status: 'passed' as const, duration: 10, retry: 0, workerIndex: 0, startTime: new Date('2026-12-09T00:00:00.000Z'), errors: [], attachments, steps: [] },
  };
}

test('fails the run when a scenario attempt leaves no record data, or record data that is not JSON', () => {
  const directory = mkdtempSync(join(tmpdir(), 'e2e-run-records-'));
  try {
    const diagnostics: string[] = [];
    const reporter = new RunRecords({ directory, diagnostic: (message) => diagnostics.push(message) });
    reporter.onBegin({ rootDir: directory, shard: null, projects: [{ name: 'acp', use: { surface: 'acp' } }] });
    const driverTest = attemptOf('surfaces/acp-driver.spec.ts', []);
    expect(() => reporter.onTestEnd(driverTest.test, driverTest.result), '驱动单测本来就不挂补充数据，不算问题').not.toThrow();
    expect(reporter.onEnd(), '只有驱动单测时整轮不因记录失败').toBeUndefined();
    const missing = attemptOf('scenarios/shell/run-command.spec.ts', []);
    expect(() => reporter.onTestEnd(missing.test, missing.result), '场景没挂补充数据时报出问题').toThrow(/attached no record data/);
    const broken = attemptOf('scenarios/shell/run-command.spec.ts', [{ name: RECORD_DATA, contentType: 'application/json', body: Buffer.from('{') }]);
    expect(() => reporter.onTestEnd(broken.test, broken.result), '补充数据不是 JSON 时报出问题').toThrow(/record data attachment is not JSON/);
    expect(reporter.onEnd(), '记录不全时整轮失败').toEqual({ status: 'failed' });
    expect(diagnostics).toEqual([expect.stringContaining('3 problem(s)')]);
    expect(readdirSync(join(directory, 'records', 'acp')).filter((name) => name.endsWith('.json')), '有问题的记录照样写出来').not.toHaveLength(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('only paired events for the same step can recover a negative duration', () => {
  const directory = mkdtempSync(join(tmpdir(), 'e2e-step-clock-'));
  try {
    const diagnostics: string[] = [];
    const reporter = new RunRecords({ directory, diagnostic: (message) => diagnostics.push(message) });
    reporter.onBegin({ rootDir: directory, shard: null, projects: [{ name: 'acp', use: { surface: 'acp' } }] });
    const attempt = attemptOf('surfaces/acp-driver.spec.ts', []);
    const step = { category: 'expect', title: 'Expect "toThrow"', startTime: attempt.result.startTime, duration: -1, steps: [], attachments: [] };
    reporter.onStepBegin(attempt.test, attempt.result, step);
    reporter.onStepEnd(attempt.test, attempt.result, step);
    reporter.onTestEnd(attempt.test, { ...attempt.result, steps: [step] });
    const folder = join(directory, 'records', 'acp');
    const [file] = readdirSync(folder).filter(name => name.endsWith('.json'));
    const record = JSON.parse(readFileSync(join(folder, file ?? ''), 'utf8')) as RunRecord;
    expect(record.steps[0]).toMatchObject({ status: 'passed', wallDurationMs: -1 });
    expect(record.steps[0]!.endMs).toBeGreaterThanOrEqual(record.steps[0]!.startMs);
    expect(record.problems).toEqual([]);

    const broken = attemptOf('surfaces/acp-incomplete.spec.ts', []);
    const pending = { ...step };
    reporter.onStepBegin(broken.test, broken.result, pending);
    const orphan = { ...step };
    reporter.onStepEnd(broken.test, broken.result, orphan);
    expect(() => reporter.onTestEnd(broken.test, { ...broken.result, steps: [pending, orphan] }))
      .toThrow(/step 1 ends before it starts.*step 2 ends before it starts/);
    expect(reporter.onEnd()).toEqual({ status: 'failed' });
    expect(diagnostics).toEqual([expect.stringContaining('2 problem(s)')]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('keeps each replay under recordings by its hash and gives it the moment it started on the clock of the attempt', () => {
  const directory = mkdtempSync(join(tmpdir(), 'e2e-run-records-'));
  try {
    const cast = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' });
    const castFile = join(directory, 'tui-1.cast');
    writeFileSync(castFile, cast.render());
    const data: RecordData = {
      timeOrigin: Date.parse('2026-12-09T00:00:00.000Z') - 1_000,
      launches: 1,
      steps: [],
      requests: [],
      setup: {},
      disk: null,
      closing: { ran: true, problems: [] },
      recordings: [{ name: 'tui-1.cast', startedAt: 1_250 }],
    };
    const reporter = new RunRecords({ directory });
    reporter.onBegin({ rootDir: directory, shard: null, projects: [{ name: 'tui', use: { surface: 'tui' } }] });
    const attempt = attemptOf('scenarios/shell/run-command.spec.ts', [
      { name: RECORD_DATA, contentType: 'application/json', body: Buffer.from(JSON.stringify(data)) },
      { name: 'tui-1.cast', contentType: REPLAY_TYPES.cast, path: castFile },
    ]);
    reporter.onTestEnd(attempt.test, attempt.result);
    expect(reporter.onEnd(), '回放齐全时整轮不因记录失败').toBeUndefined();
    const [written] = readdirSync(join(directory, 'records', 'acp')).filter((name) => name.endsWith('.json'));
    const record = JSON.parse(readFileSync(join(directory, 'records', 'acp', written ?? ''), 'utf8')) as RunRecord;
    const [media] = record.media;
    expect(media, '记录里的回放带开始时刻和存放位置').toMatchObject({ name: 'tui-1.cast', contentType: REPLAY_TYPES.cast, startMs: 250, file: `recordings/${media?.sha256 ?? ''}.cast` });
    expect(existsSync(join(directory, media?.file ?? 'missing')), '回放文件按哈希存进 recordings 目录').toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('points from the failure note to the exact step and the member inside the reporting shard', () => {
  const file = 'surfaces/acp-driver.spec.ts';
  const privateText = '@user\n::warning::keep-private';
  let trial = 0;
  function report(source: string, failedFile: string, { action = 'expectReply', testFile = file, overlap = false, ambiguous = false } = {}) {
    const directory = test.info().outputPath(String(++trial));
    const summary = join(directory, 'summary.md');
    const lines: string[] = [];
    const reporter = new RunRecords({ directory, summary, progressSource: source, diagnostic: message => lines.push(message) });
    reporter.onBegin({ rootDir: directory, shard: null, projects: [{ name: 'acp', use: { surface: 'acp' } }] });
    const { test: item, result } = attemptOf(testFile, []);
    const error = { message: privateText };
    const step = { category: 'test.step', title: privateText, startTime: result.startTime, duration: 2, steps: [], attachments: [] };
    reporter.onTestEnd(item, {
      ...result, status: 'failed', errors: [error],
      steps: [
        { ...step, location: { file, line: 12 }, params: { action: 'send' }, error: ambiguous ? error : undefined },
        { ...step, startTime: new Date(result.startTime.getTime() + (overlap ? 1 : 3)), location: { file: failedFile, line: 17 }, params: { action }, error },
      ],
    });
    expect(reporter.onEnd()).toBeUndefined();
    const member = readdirSync(join(directory, 'records', 'acp')).find(name => name.endsWith('.json'))!;
    const outputs = [lines.join(''), readFileSync(summary, 'utf8')];
    for (const output of outputs) {
      expect(output).toContain('E2E 失败定位');
      expect(output).toContain('acp/' + member);
      expect(output).not.toMatch(/@user|warning|private|runner/);
    }
    return outputs;
  }
  for (const output of report('e2e-results-windows-acp', 'C:\\runner\\tests\\e2e\\' + file)) {
    expect(output).toContain(file + ':17');
    expect(output).toContain('e2e-records-windows-acp → acp/');
  }
  for (const output of report('e2e-results-repeat-tui-acp', 'support/scenario.ts', { action: 'closing' })) {
    expect(output).toContain('第 1 步已通过');
    expect(output).toContain(file + ':12');
    expect(output).not.toContain(':17');
    expect(output).toContain('e2e-records-repeat-tui-acp → acp/');
  }
  for (const output of [
    ...report('e2e-results-acp', 'support/scenario.ts', { overlap: true }),
    ...report('e2e-results-acp', file, { ambiguous: true }),
  ]) {
    expect(output).toContain(file);
    expect(output).not.toContain(file + ':');
  }
  for (const source of ['', 'e2e-results-acp' + privateText]) {
    for (const output of report(source, '/private/runner/log.ts', { testFile: '/private/runner/foo.spec.ts' })) {
      expect(output).toContain('records/acp/');
      expect(output).not.toContain('e2e-records-');
    }
  }
});
