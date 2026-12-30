import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { dot } from 'node:test/reporters';

export default async function* nodeCoverage(events) {
  yield* dot(observe(events));
}

async function* observe(events) {
  const failures = [];
  const parents = new Set();
  let passed = 0;
  let fileTests = 0;
  let reportedTests = 0;
  let summary;
  let parentError = false;

  for await (const event of events) {
    yield event;
    const { type, data } = event;
    if (type === 'test:summary') {
      if (data.file) fileTests += data.counts.tests;
      else summary = data;
      continue;
    }
    if (type === 'test:start' && data.nesting > 0) parents.add(data.nesting - 1);
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const parent = parents.delete(data.nesting);
    if (data.details.type === 'test') reportedTests++;
    if (data.skip !== undefined || data.todo !== undefined) continue;
    if (parent || data.details.type === 'suite' || data.details.error?.failureType === 'hookFailed') {
      if (type === 'test:fail' && data.details.error?.failureType !== 'subtestsFailed') parentError = true;
      continue;
    }
    if (type === 'test:pass') {
      passed++;
    } else {
      const file = data.file ? relative(process.cwd(), data.file).replaceAll('\\', '/') : 'node:test';
      failures.push(`${file}:${data.line} › ${data.name}`);
    }
  }

  const complete = !parentError && summary?.counts.tests === fileTests && fileTests === reportedTests && summary.counts.cancelled === 0
    && summary.success === (failures.length === 0) && passed + failures.length > 0;
  try {
    writeFileSync(process.env.PI_TUI_TEST_RESULTS, JSON.stringify({ complete, passed, failures }));
  } catch {
    console.warn('::warning::未能写入 pi-tui 的插桩测试结果。');
  }
}

export function nodeResult(file, outcome) {
  const commandFailed = outcome === 'failure' ? true : outcome === 'success' ? false : undefined;
  try {
    const { complete, passed, failures } = JSON.parse(readFileSync(file, 'utf8'));
    if (complete === true && Number.isSafeInteger(passed) && passed >= 0
      && Array.isArray(failures) && failures.every(name => typeof name === 'string' && name.length > 0)
      && Number.isSafeInteger(passed + failures.length) && passed + failures.length > 0
      && outcome === (failures.length ? 'failure' : 'success')) {
      return { commandFailed, ran: passed + failures.length, failed: failures.length, failures };
    }
  } catch {}
  return { commandFailed };
}
