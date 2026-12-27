import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { pullRequestFiles } from './test-infra/select.mjs';

const OS_PROCESS_TESTS = [
  'packages/agent-core-v2/test/os/backends/node-local/hostProcessService.test.ts',
  'packages/agent-core-v2/test/os/backends/node-local/processTree.test.ts',
  'packages/agent-core-v2/test/os/backends/node-local/windowsShellOutput.test.ts',
  'packages/agent-core-v2/test/integration/conversation/bash-direct-output.test.ts',
];

const SESSION_LOCK_TESTS = [
  'packages/agent-core-v2/test/_base/utils/processLiveness.test.ts',
  'packages/agent-core-v2/test/persistence/backends/node-fs/sessionLockService.test.ts',
];

const PROCESS_CLEANUP_TEST = 'tests/scenarios/process-cleanup.test.ts';
const KAP_TEST = 'packages/testkit/test/kap.test.ts';

export const WINDOWS_SMOKE_RULES = [
  {
    name: 'os-process',
    matches: [
      /^packages\/agent-core-v2\/src\/os\/backends\/node-local\/(?:hostProcessService|processTree)\.ts$/,
      /^packages\/agent-core-v2\/src\/environment\/programPath\.ts$/,
      /^packages\/agent-core-v2\/src\/_base\/execEnv\/(?:bufferedReadable|environmentProbe|shellPathBridge)\.ts$/,
      /^packages\/agent-core-v2\/test\/os\/backends\/node-local\/(?:hostProcessService|processTree|windowsShellOutput)\.test\.ts$/,
      /^packages\/agent-core-v2\/test\/integration\/conversation\/bash-direct-output\.test\.ts$/,
    ],
    tests: [...OS_PROCESS_TESTS, PROCESS_CLEANUP_TEST],
  },
  {
    name: 'testkit-process',
    matches: [
      /^packages\/testkit\/src\/kap\/process\.ts$/,
      /^packages\/testkit\/src\/fixtures\/process(?:-tree)?\.ts$/,
      /^tests\/scenarios\/process-cleanup\.test\.ts$/,
    ],
    tests: [KAP_TEST, PROCESS_CLEANUP_TEST],
  },
  {
    name: 'session-lock',
    matches: [
      /^packages\/agent-core-v2\/src\/_base\/utils\/processLiveness\.ts$/,
      /^packages\/agent-core-v2\/src\/persistence\/backends\/node-fs\/sessionLockService\.ts$/,
      /^packages\/agent-core-v2\/test\/_base\/utils\/processLiveness\.test\.ts$/,
      /^packages\/agent-core-v2\/test\/persistence\/backends\/node-fs\/sessionLockService\.test\.ts$/,
    ],
    tests: SESSION_LOCK_TESTS,
  },
  {
    name: 'selector',
    matches: [/^scripts\/select-windows-smoke\.mjs$/],
    tests: [...OS_PROCESS_TESTS, ...SESSION_LOCK_TESTS, KAP_TEST],
  },
];

export function selectWindowsSmoke(changed) {
  const unique = [...new Set(changed)];
  const rules = [];
  const tests = new Set();
  for (const rule of WINDOWS_SMOKE_RULES) {
    if (!unique.some(path => rule.matches.some(pattern => pattern.test(path)))) continue;
    rules.push(rule.name);
    for (const testPath of rule.tests) tests.add(testPath);
  }
  return {
    rules,
    tests: [...tests].toSorted((a, b) => a.localeCompare(b)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { rules, tests } = selectWindowsSmoke(pullRequestFiles(process.env.PR_HEAD_SHA));
  const summary = tests.length > 0
    ? `Matched ${rules.join(', ')}. Running ${tests.length} targeted Windows test file(s): ${tests.join(', ')}.`
    : 'No Windows process, shell, or lock files changed. No Windows runner requested.';
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Windows smoke tests\n\n${summary}\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, `tests=${tests.join(' ')}\n`);
}
