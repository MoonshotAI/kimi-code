import { appendFileSync, writeFileSync } from 'node:fs';
import { basename, relative } from 'node:path';

import { git, slash, titleId } from './inventory.mjs';

export function header(runner, env = process.env) {
  const [commit, tree] = git('log', '-1', '--format=%H %T').trim().split(' ');
  return {
    schema: 1, runner, commit, tree: env.RECEIPT_TREE ?? tree, platform: process.platform,
    run: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), source: env.RECEIPT_SOURCE ?? basename(env.TEST_RECEIPT, '.jsonl'),
    stage: env.RECEIPT_STAGE ?? 'C', started: Date.now(),
  };
}

export function failureNotice(row, source) {
  if (!row.file || !source) return;
  const bad = status => ['failed', 'timedOut', 'interrupted'].includes(status);
  const failures = row.tests?.filter(t => bad(t[1])) ?? [];
  if (!failures.length && !row.loadErrors && !bad(row.status)) return;
  return { source, project: row.project, file: row.file, failed: failures.length || Number(bad(row.status)),
    loadErrors: row.loadErrors ?? 0, ids: row.id ? [row.id] : failures.slice(0, 3).map(t => t[0]) };
}

export function openLog(runner, path = process.env.TEST_RECEIPT) {
  if (!path) return () => {};
  let disabled = false;
  function save(data, initial = false) {
    if (disabled) return;
    try {
      const row = data();
      (initial ? writeFileSync : appendFileSync)(path, JSON.stringify(row) + '\n');
      if (process.env.RECEIPT_STAGE) {
        const notice = failureNotice(row, process.env.RECEIPT_SOURCE);
        if (notice) console.log('旧测试出现异常', JSON.stringify(notice));
      }
    } catch {
      disabled = true;
      console.warn('Could not save advisory test receipts.');
    }
  }
  save(() => header(runner), true);
  return save;
}

export function classify(state, errors) {
  if (state === 'failed' && errors?.some(e => /(?:test|hook) timed out|timeout of \d+ms exceeded/i.test(e?.message ?? ''))) return 'timedOut';
  return state ?? 'unknown';
}

export function moduleRow(module) {
  const project = module.project.name;
  const file = slash(relative(process.cwd(), module.moduleId));
  const tests = [];
  for (const test of module.children.allTests()) {
    const result = test.result();
    const position = test.location;
    const timing = test.diagnostic();
    tests.push([titleId(test.fullName), classify(result.state, result.errors),
      position?.line ?? 0, position?.column ?? 0, timing?.retryCount ?? 0]);
  }
  return { project, file, tests, loadErrors: module.errors().length, finished: Date.now() };
}

export default class VitestReceipt {
  save = openLog('vitest');

  onTestRunStart(specs) {
    this.save(() => ({ expected: specs.map(spec => [spec.project.name, slash(relative('.', spec.moduleId))]) }));
  }

  onTestModuleEnd(module) {
    this.save(() => moduleRow(module));
  }

  onTestRunEnd(modules, errors, reason) {
    this.save(() => ({ ended: Date.now(), errors: errors.length, reason, modules: modules.length }));
  }
}
