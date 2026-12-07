import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const RESULTS_FILE = 'NIGHTLY_RESULTS_FILE';

function headline(error) {
  if (error === undefined) return '';
  return [error.name, error.message].filter(part => typeof part === 'string' && part !== '').join(': ');
}

export function nightlyResults({ modules, unhandledErrors, reason, shard, platform = process.platform }) {
  const errors = [];
  const failures = [];
  for (const module of modules.toSorted((a, b) => (a.moduleId < b.moduleId ? -1 : 1))) {
    const project = module.project.name;
    const file = module.relativeModuleId;
    for (const error of module.errors()) errors.push(`${project} ${file}：${headline(error)}`);
    for (const suite of module.children.allSuites()) {
      for (const error of suite.errors()) errors.push(`${project} ${file} > ${suite.fullName}：${headline(error)}`);
    }
    for (const test of module.children.allTests('failed')) {
      failures.push({ project, file, title: `${file} > ${test.fullName}`, status: 'failed', note: headline(test.result().errors?.[0]) });
    }
  }
  for (const error of unhandledErrors) errors.push(`用例以外的未处理错误：${headline(error)}`);
  if (reason === 'interrupted') errors.push('运行被中断，有些用例可能没跑');
  return {
    suite: 'unit',
    platform,
    shard: shard === undefined || shard.count <= 1 ? null : { current: shard.index, total: shard.count },
    status: errors.length + failures.length === 0 ? 'passed' : 'failed',
    errors,
    failures,
  };
}

export default class NightlyResultsReporter {
  onInit(vitest) {
    this.shard = vitest.config.shard;
  }

  onTestRunEnd(modules, unhandledErrors, reason) {
    const file = process.env[RESULTS_FILE];
    if (file === undefined || file === '') return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(nightlyResults({ modules, unhandledErrors, reason, shard: this.shard }), null, 2)}\n`);
  }
}
