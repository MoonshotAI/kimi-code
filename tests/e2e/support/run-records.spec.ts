import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { RECORD_DATA } from './record-data';
import type { ReportedAttachment } from './run-record';
import RunRecords from './run-records';

function attemptOf(file: string, attachments: readonly ReportedAttachment[]) {
  return {
    test: { title: 'runs a command', location: { file: join('/runner', file), line: 5 }, annotations: [], repeatEachIndex: 0, titlePath: () => ['', 'acp', file, 'runs a command'] },
    result: { status: 'passed' as const, duration: 10, retry: 0, workerIndex: 0, startTime: new Date(), errors: [], attachments, steps: [] },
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
