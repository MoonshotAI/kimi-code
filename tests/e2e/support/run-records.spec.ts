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
    const reporter = new RunRecords({ directory });
    reporter.onBegin({ rootDir: directory, shard: null, projects: [{ name: 'acp', use: { surface: 'acp' } }] });
    const driverTest = attemptOf('surfaces/acp-driver.spec.ts', []);
    expect(() => reporter.onTestEnd(driverTest.test, driverTest.result), '驱动单测本来就不挂补充数据，不算问题').not.toThrow();
    expect(reporter.onEnd(), '只有驱动单测时整轮不因记录失败').toBeUndefined();
    const missing = attemptOf('scenarios/shell/run-command.spec.ts', []);
    expect(() => reporter.onTestEnd(missing.test, missing.result), '场景没挂补充数据时报出问题').toThrow(/attached no record data/);
    const broken = attemptOf('scenarios/shell/run-command.spec.ts', [{ name: RECORD_DATA, contentType: 'application/json', body: Buffer.from('{') }]);
    expect(() => reporter.onTestEnd(broken.test, broken.result), '补充数据不是 JSON 时报出问题').toThrow(/record data attachment is not JSON/);
    expect(reporter.onEnd(), '记录不全时整轮失败').toEqual({ status: 'failed' });
    expect(readdirSync(join(directory, 'records', 'acp')).filter((name) => name.endsWith('.json')), '有问题的记录照样写出来').not.toHaveLength(0);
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
