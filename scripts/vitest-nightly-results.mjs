import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const RESULTS_FILE = 'NIGHTLY_RESULTS_FILE';
export const RESULTS_SUITE = 'NIGHTLY_RESULTS_SUITE';
export const SUITES = ['unit', 'perf'];

function headline(error) {
  if (error === undefined) return '';
  return [error.name, error.message].filter(part => typeof part === 'string' && part !== '').join(': ');
}

export function runEnvironment(env = process.env) {
  const image = [env.ImageOS, env.ImageVersion].filter(part => part !== undefined && part !== '').join(' ');
  return { node: process.version, arch: process.arch, image: image === '' ? null : image };
}

function fileCounts(project, file, tests) {
  const count = states => tests.filter(test => states.includes(test.result().state)).length;
  return { project, file, passed: count(['passed']), failed: count(['failed']), skipped: count(['skipped', 'pending']) };
}

export function nightlyResults({ modules, unhandledErrors, reason, shard, warningsByTask, suite = 'unit', platform = process.platform, environment = runEnvironment() }) {
  if (!SUITES.includes(suite)) throw new Error(`${RESULTS_SUITE} must be one of ${SUITES.join(', ')}, not ${suite}`);
  const errors = [];
  const failures = [];
  const files = [];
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
    const tests = [...module.children.allTests()];
    const entry = fileCounts(project, file, tests);
    if (warningsByTask?.size) {
      const owners = [module, ...module.children.allSuites(), ...tests];
      const pairs = new Set(owners.flatMap(owner => [...(warningsByTask.get(owner.id) ?? [])]));
      if (pairs.size) entry.missingServices = [...pairs].toSorted((a, b) => a.localeCompare(b));
    }
    files.push(entry);
  }
  for (const error of unhandledErrors) errors.push(`用例以外的未处理错误：${headline(error)}`);
  if (reason === 'interrupted') errors.push('运行被中断，有些用例可能没跑');
  return {
    schema: 2,
    suite,
    platform,
    shard: shard === undefined || shard.count <= 1 ? null : { current: shard.index, total: shard.count },
    status: errors.length + failures.length === 0 ? 'passed' : 'failed',
    environment,
    errors,
    failures,
    files,
  };
}

export default class NightlyResultsReporter {
  missingServices = new Map();

  warningsByTask = new Map();

  onUserConsoleLog({ type, content, taskId }) {
    if (type !== 'stderr') return;
    for (const [, consumer, service] of content.matchAll(/^\[createInstance\] ([\w.-]+) depends on ([\w.-]+) which is NOT registered\.$/gm)) {
      const id = `${consumer} → ${service}`;
      this.missingServices.set(id, (this.missingServices.get(id) ?? 0) + 1);
      if (taskId) {
        if (!this.warningsByTask.has(taskId)) this.warningsByTask.set(taskId, new Set());
        this.warningsByTask.get(taskId).add(id);
      }
    }
  }

  onInit(vitest) {
    this.shard = vitest.config.shard;
  }

  onTestRunEnd(modules, unhandledErrors, reason) {
    const file = process.env[RESULTS_FILE];
    if (file === undefined || file === '') return;
    mkdirSync(dirname(file), { recursive: true });
    const suite = process.env[RESULTS_SUITE] || undefined;
    const report = nightlyResults({ modules, unhandledErrors, reason, shard: this.shard, suite, warningsByTask: this.warningsByTask });
    if (this.missingServices.size) report.missingServices = Object.fromEntries(this.missingServices);
    writeFileSync(file, `${JSON.stringify(report)}\n`);
  }
}
