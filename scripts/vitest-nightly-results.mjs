import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { outcomes } from './vitest-ci-evidence.mjs';
import { onVitestExit, writeSnapshot } from './vitest-exit.mjs';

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
    const errorsBefore = errors.length;
    for (const error of module.errors()) errors.push(`${project} ${file}：${headline(error)}`);
    for (const suite of module.children.allSuites()) {
      for (const error of suite.errors()) errors.push(`${project} ${file} > ${suite.fullName}：${headline(error)}`);
    }
    for (const test of module.children.allTests('failed')) {
      failures.push({ project, file, title: `${file} > ${test.fullName}`, status: 'failed', note: headline(test.result().errors?.[0]) });
    }
    const tests = [...module.children.allTests()];
    const entry = fileCounts(project, file, tests);
    if (errors.length === errorsBefore) {
      const ambiguous = [];
      entry.passedIds = outcomes([module], (_, id) => ambiguous.push(id)).passed;
      if (ambiguous.length) entry.ambiguousIds = ambiguous;
    }
    if (warningsByTask?.size) {
      const owners = [module, ...module.children.allSuites(), ...tests];
      const pairs = new Set(owners.flatMap(owner => [...(warningsByTask.get(owner.id) ?? [])]));
      if (pairs.size) entry.missingServices = [...pairs].toSorted((a, b) => a.localeCompare(b));
    }
    files.push(entry);
  }
  for (const error of unhandledErrors) errors.push(`用例以外的未处理错误：${headline(error)}`);
  if (reason === 'interrupted') errors.push('运行被中断，有些用例可能没跑');
  if (reason === 'failed' && !errors.length && !failures.length) errors.push('Vitest 报告运行失败，未提供具体用例或错误明细。');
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

function saveProvisional(file, report) {
  mkdirSync(dirname(file), { recursive: true });
  writeSnapshot(file, report.status === 'failed' ? report : {
    ...report, status: 'failed', errors: ['未收到 Vitest 进程的最终退出状态。'],
  });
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

  onTestRunStart(specifications) {
    this.discovered = specifications.length;
    if (!this.file) return;
    try {
      saveProvisional(this.file, nightlyResults({
        modules: [], unhandledErrors: [], reason: 'passed', shard: this.shard, suite: this.suite,
      }));
    } catch {
      console.warn('Could not initialize the nightly Vitest report.');
    }
  }

  onInit(vitest) {
    this.shard = vitest.config.shard;
    this.file = process.env[RESULTS_FILE];
    this.suite = process.env[RESULTS_SUITE] || undefined;
  }

  onTestRunEnd(modules, unhandledErrors, reason) {
    const { file, suite } = this;
    if (!file) return;
    const report = nightlyResults({ modules, unhandledErrors, reason, shard: this.shard, suite, warningsByTask: this.warningsByTask });
    if (this.missingServices.size) report.missingServices = Object.fromEntries(this.missingServices);
    saveProvisional(file, report);
    onVitestExit({ modules, discovered: this.discovered, vitestReason: reason, unhandled: unhandledErrors.length }, outcome => {
      if (report.status === 'passed' && outcome.reason !== 'passed') {
        report.status = 'failed';
        report.errors.push(`Vitest 进程退出码 ${outcome.exitCode}，已返回 ${report.files.length} 个测试模块，未记录用例失败。`);
      }
      writeSnapshot(file, report);
    });
  }
}
