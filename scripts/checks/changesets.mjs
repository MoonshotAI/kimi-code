#!/usr/bin/env node

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parse } from 'yaml';

const ROOT = resolve(import.meta.dirname, '../..');
const CHANGESET_DIR = '.changeset';
const CONFIG_FILE = '.changeset/config.json';
const FRONTMATTER = /^\s*---([\s\S]*?)\r?\n\s*---(?:\r?\n|$)/;
const BUMP_LEVELS = new Set(['patch', 'minor', 'major', 'none']);

export function changesetProblems(config, files) {
  const ignored = new Set(config.ignore ?? []);
  const problems = [];
  for (const { file, text } of files) {
    const match = FRONTMATTER.exec(text);
    if (!match) {
      problems.push(`${file}: missing or invalid "---" frontmatter`);
      continue;
    }
    let frontmatter;
    try {
      frontmatter = parse(match[1]);
    } catch (error) {
      problems.push(`${file}: invalid YAML frontmatter (${error.message})`);
      continue;
    }
    if (frontmatter === null || frontmatter === undefined) continue;
    if (typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
      problems.push(`${file}: frontmatter must map package names to bump levels`);
      continue;
    }
    for (const [name, level] of Object.entries(frontmatter)) {
      if (typeof level !== 'string' || !BUMP_LEVELS.has(level)) {
        problems.push(`${file}: ${name} has invalid bump level ${JSON.stringify(level)} (expected patch, minor, major or none)`);
      }
      if (ignored.has(name)) {
        problems.push(
          `${file}: ${name} is in ${CONFIG_FILE} "ignore", so changeset version never consumes this file; write the entry for the affected product (@moonshot-ai/kimi-code, kimi-code-app or kimi-code) instead`,
        );
      }
    }
  }
  return problems;
}

export function main(args) {
  if (args.length > 0) {
    process.stderr.write(`✗ changesets: unsupported arguments ${args.join(' ')}\n`);
    return 2;
  }
  const config = JSON.parse(readFileSync(join(ROOT, CONFIG_FILE), 'utf8'));
  const files = readdirSync(join(ROOT, CHANGESET_DIR))
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .toSorted()
    .map((name) => ({ file: `${CHANGESET_DIR}/${name}`, text: readFileSync(join(ROOT, CHANGESET_DIR, name), 'utf8') }));
  const problems = changesetProblems(config, files);
  if (problems.length > 0) {
    process.stderr.write(
      [
        `✗ changesets: ${problems.length} problem(s) in ${CHANGESET_DIR}`,
        '  Why: changesets that only target ignored packages survive `changeset version`, which blocks `release.mjs check` and `canary-version.mjs` on release branches; mixed ignored and non-ignored changesets are rejected by changesets itself.',
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n') + '\n',
    );
    return 1;
  }
  process.stdout.write(`✓ changesets: ${files.length} changeset(s) target only non-ignored packages\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
