#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { reportChanges, runCountCheck, trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/cache-check-optouts.mjs';
const BASELINE_FILE = 'scripts/checks/baselines/cache-check-optouts.json';
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /(?:^|\/)(?:test|tests|e2e|__tests__)\/|\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;
const EXCLUDED_PREFIXES = ['scripts/checks/', 'packages/agent-core-v2/test/harness/', 'packages/testkit/'];

export const OPTOUTS = [
  {
    call: 'skipResumeCheck',
    what: 'an engine test that turns off the check comparing its requests with those of an agent resumed from its wire records',
    instead: 'leave the agent able to send a request when the test ends: release what it holds, keep the model and provider it uses, and give stubs every method the request path calls',
  },
  {
    call: 'expectResumeBreak',
    what: 'an engine test that expects the resumed agent to break the prompt cache',
    instead: 'declare only a product bug you reproduced and recorded; the declaration fails as soon as the bug is fixed, so the fix removes it',
  },
  {
    call: 'skipRestartCheck',
    what: 'a KAP test that turns off the check restarting the server after the test and sending every session one more message',
    instead: 'leave every session able to take one more message when the test ends, for example by keeping the provider it uses in the configuration',
  },
  {
    call: 'expectRestartBreak',
    what: 'a KAP test that expects the request after the server restart to break the prompt cache',
    instead: 'declare only a rewrite the product makes on purpose when a session resumes, or a product bug you reproduced and recorded; the model check fails as soon as no request makes the break, so the fix removes it',
  },
  {
    call: 'excludeKnownBug',
    what: 'a known product bug the random operation sequences stop reporting',
    instead: 'exclude only a product bug you reproduced and recorded, and give it a sentinel sequence in knownBugs.test.ts; the sentinel fails as soon as the bug is fixed, so the fix removes the exclusion',
  },
];

export function isCheckedFile(file) {
  return SOURCE_FILE.test(file) && TEST_FILE.test(file) && !file.includes('node_modules/') && !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix));
}

export function countOptouts(files, optouts = OPTOUTS) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file)) continue;
    for (const { call } of optouts) {
      const found = [...text.matchAll(new RegExp(String.raw`(?<![\w$])${call}\(`, 'g'))].length;
      if (found === 0) continue;
      counts[call] ??= {};
      counts[call][file] = found;
    }
  }
  return counts;
}

export function formatReport(changes, optouts = OPTOUTS) {
  const optout = (call) => optouts.find((candidate) => candidate.call === call);
  return reportChanges(changes, {
    added: (added) => [
      '✗ cache-check-optouts: more tests opt out of a prompt cache check',
      ...added.flatMap((change) => [
        `  ${change.rule}() in ${change.file}: ${change.from} → ${change.to} (${optout(change.rule)?.what ?? 'an opt-out from a prompt cache check'})`,
        `    instead: ${optout(change.rule)?.instead ?? 'make the test pass the check'}`,
      ]),
      '  Why: each opt-out lets a prompt cache break go unnoticed, so the count per file only moves down.',
      `  What to do: make the test pass the check. If it truly cannot compare, or you declare a product bug you reproduced, run \`node ${CHECK_FILE} --update --allow-increase\` and say why in the PR.`,
    ],
    removed: (removed) => [
      `✗ cache-check-optouts: ${BASELINE_FILE} allows more opt-outs than the tests use`,
      ...removed.map((change) => `  ${change.rule}() in ${change.file}: ${change.from} → ${change.to}`),
      '  Why: the baseline only moves down, so a removed opt-out cannot come back unnoticed.',
      `  What to do: run \`node ${CHECK_FILE} --update\` and commit the baseline.`,
    ],
  });
}

export function main(args) {
  return runCountCheck({
    name: 'cache-check-optouts',
    root: ROOT,
    checkFile: CHECK_FILE,
    baselineFile: BASELINE_FILE,
    args,
    measure: () => countOptouts(trackedFiles(ROOT, isCheckedFile).map((file) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') }))),
    formatReport: (changes) => formatReport(changes),
    summary: (counts) => {
      const perCall = OPTOUTS.map(({ call }) => `${call}() ${String(Object.values(counts[call] ?? {}).reduce((sum, count) => sum + count, 0))}`);
      const files = new Set(Object.values(counts).flatMap((byFile) => Object.keys(byFile)));
      return `opt-outs from the prompt cache checks frozen in ${String(files.size)} test files (${perCall.join(', ')}); new tests run the checks`;
    },
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
