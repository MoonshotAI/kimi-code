#!/usr/bin/env node

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parse } from 'yaml';

const ROOT = resolve(import.meta.dirname, '../..');
const CHANGESET_DIR = '.changeset';
const CONFIG_FILE = '.changeset/config.json';
const LONG_ENTRIES_FILE = 'scripts/checks/baselines/changeset-length.json';
const PRODUCTS = ['@moonshot-ai/kimi-code', 'kimi-code-app', 'kimi-code'];
export const MAX_PRODUCT_WORDS = 40;
const FRONTMATTER = /^\s*---([\s\S]*?)\r?\n\s*---(?:\r?\n|$)/;
const QUOTED = /`[^`]*`|"[^"]*"|「[^」]*」/g;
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
    const body = text.slice(match[0].length);
    const prose = body.replaceAll(QUOTED, ' ');
    if ((prose.match(/\p{Script=Han}/gu)?.length ?? 0) > (prose.match(/\p{Script=Latin}+/gu)?.length ?? 0)) {
      problems.push(
        `${file}: the entry is in Chinese. It is copied into the English changelog as it is, so write it in English; put Chinese names of the interface in quotes or backticks`,
      );
    }
  }
  return problems;
}

export function longProductEntries(files, known = []) {
  return files.flatMap(({ file, text }) => {
    const match = FRONTMATTER.exec(text);
    if (!match || known.includes(file)) return [];
    const words = text.slice(match[0].length).split(/\s+/).filter(Boolean).length;
    const product = PRODUCTS.some((name) => new RegExp(`^\\s*["']?${name}["']?\\s*:`, 'm').test(match[1]));
    return product && words > MAX_PRODUCT_WORDS ? [`${file}: ${words} words`] : [];
  });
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
  const { longEntries } = JSON.parse(readFileSync(join(ROOT, LONG_ENTRIES_FILE), 'utf8'));
  const long = longProductEntries(files, longEntries);
  if (long.length > 0) {
    process.stderr.write(
      [
        `⚠ changesets: ${long.length} product ${long.length === 1 ? 'entry is' : 'entries are'} longer than ${MAX_PRODUCT_WORDS} words; reported but not enforced`,
        '  Why: users read these entries in release notes. A pull request opened before this check existed can merge without having run it, so a failure here would fail lint on main for everyone.',
        '  What to do: if the entry is yours, say only what users will notice: drop the cause, the mechanism and the list of affected places, or split separate changes into their own files. Otherwise leave it.',
        ...long.map((entry) => `  - ${entry}`),
      ].join('\n') + '\n',
    );
  }
  if (problems.length > 0) {
    process.stderr.write(
      [
        `✗ changesets: ${problems.length} problem(s) in ${CHANGESET_DIR}`,
        ...(problems.some((problem) => problem.includes('"ignore"')) ? ['  Why ignored packages fail: changesets that only target them survive `changeset version`, which blocks `release.mjs check` and `canary-version.mjs` on release branches; mixed ignored and non-ignored changesets are rejected by changesets itself.'] : []),
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n') + '\n',
    );
    return 1;
  }
  process.stdout.write(`✓ changesets: ${files.length} changeset(s) target only non-ignored packages and are in English\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
