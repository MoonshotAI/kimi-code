#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const RATCHET_FILE = 'scripts/checks/ratchet.mjs';
const MAIN_CONFIG = '.oxlintrc.json';
const RATCHET_CONFIG = '.oxlintrc.ratchet.json';
const BASELINE_FILE = 'scripts/checks/baselines/oxlint-ratchet.json';
const UNUSED_DIRECTIVE = /^Unused (?:eslint|oxlint)-disable directive/;
const DIAGNOSTIC_SCOPES = new Map([['react-hooks', 'react']]);
const LEVELS = { 0: 'off', allow: 'off', off: 'off', 1: 'warn', warn: 'warn', 2: 'error', deny: 'error', error: 'error' };
const UNCOMPARED_KEYS = new Set(['$schema', 'rules', 'overrides', 'options']);
const OVERRIDE_KEYS = new Set(['files', 'excludeFiles', 'plugins', 'rules']);
const OXLINT_CONFIG = /(?:^|\/)(?:\.oxlintrc\.json|oxlint\.config\.[cm]?[jt]s)$/;
const OXLINT = join(ROOT, 'node_modules/oxlint/bin/oxlint');

export function levelOf(setting) {
  return LEVELS[Array.isArray(setting) ? setting[0] : setting] ?? 'off';
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function describeFiles(files) {
  return files.length <= 2 ? files.join(', ') : `${files[0]} (+${files.length - 1} more)`;
}

function scopeOf(override) {
  return JSON.stringify([override.files, override.excludeFiles ?? null]);
}

function offForThoseFiles(overrides, scope, rule) {
  const turnedOff = overrides.findLastIndex(
    (override) => scopeOf(override) === scope && rule in (override.rules ?? {}) && levelOf(override.rules[rule]) === 'off',
  );
  return turnedOff !== -1 && overrides.slice(turnedOff + 1).every((override) => levelOf(override.rules?.[rule]) === 'off');
}

export function ratchetConfigProblems(main, ratchet) {
  const problems = [];
  for (const key of new Set([...Object.keys(main), ...Object.keys(ratchet)])) {
    if (!UNCOMPARED_KEYS.has(key) && !sameJson(main[key], ratchet[key])) problems.push(`${key} differs from ${MAIN_CONFIG}`);
  }
  for (const [option, value] of Object.entries(main.options ?? {})) {
    if (!sameJson(value, ratchet.options?.[option])) problems.push(`options.${option} differs from ${MAIN_CONFIG}`);
  }
  const enforced = enabledRules(main);
  const mainRules = main.rules ?? {};
  const ratchetRootRules = ratchet.rules ?? {};
  for (const rule of new Set([...Object.keys(mainRules), ...Object.keys(ratchetRootRules)])) {
    if (enforced.has(rule)) {
      if (!sameJson(mainRules[rule], ratchetRootRules[rule])) problems.push(`${rule} is enforced by ${MAIN_CONFIG} and changed at the root`);
    } else if (levelOf(ratchetRootRules[rule]) === 'error') {
      problems.push(`${rule} is set to error at the root`);
    }
  }
  const mainOverrides = main.overrides ?? [];
  const ratchetOverrides = ratchet.overrides ?? [];
  if (!mainOverrides.every((override, index) => sameJson(override, ratchetOverrides[index]))) {
    return [...problems, `the overrides of ${MAIN_CONFIG} no longer come first and unchanged`];
  }
  for (const override of ratchetOverrides.slice(mainOverrides.length)) {
    const where = `override ${describeFiles(override.files)}`;
    for (const key of Object.keys(override)) {
      if (!OVERRIDE_KEYS.has(key) && override[key] !== null) problems.push(`${where}: sets ${key}`);
    }
    for (const [rule, setting] of Object.entries(override.rules ?? {})) {
      if (levelOf(setting) === 'error') problems.push(`${where}: ${rule} is set to error`);
      if (enforced.has(rule) && !offForThoseFiles(mainOverrides, scopeOf(override), rule)) {
        problems.push(`${where}: ${rule} is enforced by ${MAIN_CONFIG} for some of these files`);
      }
    }
  }
  return problems;
}

export function isUnreadConfig(file) {
  return OXLINT_CONFIG.test(file) && file !== MAIN_CONFIG;
}

export function ruleOf(code) {
  const match = /^([\w-]+)\((.+)\)$/.exec(code ?? '');
  return match === null ? undefined : `${DIAGNOSTIC_SCOPES.get(match[1]) ?? match[1]}/${match[2]}`;
}

export function enabledRules(config) {
  const rules = new Set();
  for (const entries of [config.rules, ...(config.overrides ?? []).map((override) => override.rules)]) {
    for (const [rule, setting] of Object.entries(entries ?? {})) {
      if (levelOf(setting) !== 'off') rules.add(rule);
    }
  }
  return rules;
}

export function countFindings(diagnostics, rules) {
  const counts = {};
  const unused = [];
  const enforced = [];
  const unmatched = [];
  for (const diagnostic of diagnostics) {
    if (UNUSED_DIRECTIVE.test(diagnostic.message)) {
      unused.push(diagnostic);
      continue;
    }
    if (diagnostic.severity !== 'warning') {
      enforced.push(diagnostic);
      continue;
    }
    const rule = ruleOf(diagnostic.code);
    if (rule === undefined || !rules.has(rule)) {
      unmatched.push(diagnostic);
      continue;
    }
    counts[rule] ??= {};
    counts[rule][diagnostic.filename] = (counts[rule][diagnostic.filename] ?? 0) + 1;
  }
  return { counts, unused, enforced, unmatched };
}

export function compareCounts(baseline, current) {
  const changes = [];
  for (const rule of new Set([...Object.keys(baseline), ...Object.keys(current)])) {
    const before = baseline[rule] ?? {};
    const after = current[rule] ?? {};
    for (const file of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const from = before[file] ?? 0;
      const to = after[file] ?? 0;
      if (to > from) changes.push({ kind: 'added', rule, file, from, to });
      if (to < from) changes.push({ kind: 'removed', rule, file, from, to });
    }
  }
  return changes.toSorted((a, b) => {
    for (const key of ['kind', 'rule', 'file']) {
      const order = a[key].localeCompare(b[key]);
      if (order !== 0) return order;
    }
    return 0;
  });
}

export function ratchetBaseline(path, counts, args) {
  const changes = compareCounts(existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}, counts);
  if (!args.includes('--update')) return { status: 'compared', changes };
  const added = changes.filter((change) => change.kind === 'added');
  if (added.length > 0 && !args.includes('--allow-increase')) return { status: 'refused', changes: added };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(sortCounts(counts), null, 2)}\n`);
  return { status: 'written', changes };
}

export function reportChanges(changes, describe) {
  const added = changes.filter((change) => change.kind === 'added');
  const removed = changes.filter((change) => change.kind === 'removed');
  return [...(added.length > 0 ? describe.added(added) : []), ...(removed.length > 0 ? describe.removed(removed) : [])];
}

export function trackedFiles(root, keep, pathspecs = []) {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...pathspecs], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return output.split('\0').filter((file) => file !== '' && keep(file) && existsSync(join(root, file)));
}

export function runCountCheck({ name, root, checkFile, baselineFile, args, measure, formatReport, summary }) {
  const known = new Set(['--update', '--allow-increase']);
  if (args.some((arg) => !known.has(arg)) || (args.includes('--allow-increase') && !args.includes('--update'))) {
    process.stderr.write(`✗ ${name}: unsupported arguments ${args.join(' ')}. Run \`pnpm lint\`; \`node ${checkFile} --update\` lowers ${baselineFile}.\n`);
    return 2;
  }
  const counts = measure();
  const outcome = ratchetBaseline(join(root, baselineFile), counts, args);
  if (outcome.status === 'written') {
    process.stdout.write(`✓ ${name}: wrote ${baselineFile}\n`);
    return 0;
  }
  const report = formatReport(outcome.changes);
  if (report.length > 0) {
    process.stderr.write(`${report.join('\n')}\n`);
    return 1;
  }
  process.stdout.write(`✓ ${name}: ${summary(counts)}\n`);
  return 0;
}

function sortCounts(counts) {
  return Object.fromEntries(
    Object.keys(counts)
      .toSorted()
      .map((rule) => [
        rule,
        Object.fromEntries(
          Object.keys(counts[rule])
            .toSorted()
            .map((file) => [file, counts[rule][file]]),
        ),
      ]),
  );
}

function totals(counts) {
  const files = new Set();
  let findings = 0;
  for (const perFile of Object.values(counts)) {
    for (const [file, count] of Object.entries(perFile)) {
      files.add(file);
      findings += count;
    }
  }
  return { findings, files: files.size };
}

function runOxlint(root, args) {
  const result = spawnSync(process.execPath, [OXLINT, ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  try {
    return { status: result.status, output: JSON.parse(result.stdout) };
  } catch {
    const output = result.stderr === '' ? result.stdout : result.stderr;
    throw new Error(`oxlint ${args.join(' ')} exited with ${result.status}: ${output.slice(0, 2000)}`);
  }
}

export function exitMatchesFindings(status, diagnostics) {
  return (status !== 0) === diagnostics.some((diagnostic) => diagnostic.severity !== 'warning');
}

function describeLocation(diagnostic) {
  const span = diagnostic.labels?.[0]?.span;
  const help = diagnostic.help === undefined ? '' : ` ${diagnostic.help}`;
  return `    ${diagnostic.filename}:${span?.line}:${span?.column}  ${diagnostic.message}${help}`;
}

function byLocation(a, b) {
  return a.filename.localeCompare(b.filename) || (a.labels?.[0]?.span?.offset ?? 0) - (b.labels?.[0]?.span?.offset ?? 0);
}

function formatConfigProblems(problems) {
  return [
    `✗ ratchet: linting with ${RATCHET_CONFIG} would not enforce what ${MAIN_CONFIG} does`,
    ...problems.map((problem) => `  - ${problem}`),
    `  Why: \`pnpm lint\` runs oxlint once, with ${RATCHET_CONFIG}. That run stands in for ${MAIN_CONFIG} only while the ratchet config adds frozen rules on top of it and changes nothing else; a rule it turned off or a path it ignored would stop being checked without a word.`,
    `  What to do: keep every root setting except rules, overrides and options identical to ${MAIN_CONFIG} (extends does not carry ignorePatterns over, so copy that list). Give a frozen rule the level warn; a rule that must have no findings belongs in ${MAIN_CONFIG}. Re-enable a rule that ${MAIN_CONFIG} enforces only in an override with the same files and excludeFiles as the ${MAIN_CONFIG} override that turns it off. An override here may set only files, excludeFiles, plugins and rules. Move the rules of any other oxlint config file into an override in ${MAIN_CONFIG}: this run reads no nested config.`,
  ];
}

function formatEnforced(enforced) {
  if (enforced.length === 0) return [];
  return [
    `✗ oxlint: ${enforced.length} finding(s) that must be fixed`,
    ...enforced.toSorted(byLocation).map((diagnostic) => `${describeLocation(diagnostic)}  [${diagnostic.code ?? 'no rule code'}]`),
    `  Why: these come from rules that ${MAIN_CONFIG} enforces with no findings allowed, or from code oxlint could not parse.`,
    '  What to do: fix them in the code. `pnpm exec oxlint --type-aware <file>` prints the same findings with their source lines.',
  ];
}

function formatUnmatched(unmatched) {
  if (unmatched.length === 0) return [];
  const shown = unmatched.slice(0, 20);
  return [
    `✗ ratchet: ${unmatched.length} warning(s) match no rule in ${RATCHET_CONFIG}`,
    ...shown.flatMap((diagnostic) => [`  ${diagnostic.code ?? 'no rule code'}`, describeLocation(diagnostic)]),
    ...(unmatched.length > shown.length ? [`  … and ${unmatched.length - shown.length} more`] : []),
    '  Why: the ratchet counts a warning only under a rule it can find in its config, so it would drop these without a word.',
    `  What to do: if oxlint reports a frozen rule under another plugin name (it reports the react hooks rules as react-hooks), map that name in DIAGNOSTIC_SCOPES in ${RATCHET_FILE}. Otherwise fix the warnings: nothing freezes them.`,
  ];
}

function formatReport(changes, unused, diagnostics) {
  const lines = [];
  const added = changes.filter((change) => change.kind === 'added');
  const removed = changes.filter((change) => change.kind === 'removed');
  if (unused.length > 0) {
    lines.push(
      `✗ ratchet: ${unused.length} disable directive(s) suppress nothing`,
      ...unused.map(describeLocation),
      '  Why: a suppression that matches no finding hides nothing today and silently hides the next real finding on that line.',
      '  What to do: delete the directive, or the rule names in it that report nothing.',
    );
  }
  if (added.length > 0) {
    lines.push(`✗ ratchet: new findings for rules frozen in ${BASELINE_FILE}`);
    for (const change of added) {
      lines.push(`  ${change.rule} in ${change.file}: ${change.from} → ${change.to}`);
      lines.push(
        ...diagnostics
          .filter((diagnostic) => diagnostic.filename === change.file && ruleOf(diagnostic.code) === change.rule)
          .map(describeLocation),
      );
    }
    lines.push(
      '  Why: these rules already have findings in existing code, so they are frozen at today\'s count per file. New code must not add to them.',
      `  What to do: fix the new occurrence. Do not raise the baseline to pass. If you moved existing code from another file, run \`node ${RATCHET_FILE} --update --allow-increase\` and say so in the PR.`,
    );
  }
  if (removed.length > 0) {
    lines.push(
      `✗ ratchet: ${BASELINE_FILE} allows more findings than the code has`,
      ...removed.map((change) => `  ${change.rule} in ${change.file}: ${change.from} → ${change.to}`),
      '  Why: the baseline only moves down. Lowering it now keeps fixed findings from coming back unnoticed.',
      `  What to do: run \`node ${RATCHET_FILE} --update\` and commit the baseline.`,
    );
  }
  return lines;
}

export function main(args, root = ROOT) {
  const known = new Set(['--update', '--allow-increase']);
  const unknown = args.filter((arg) => !known.has(arg));
  if (unknown.length > 0 || (args.includes('--allow-increase') && !args.includes('--update'))) {
    process.stderr.write(
      `✗ ratchet: unsupported arguments ${args.join(' ')}. Run \`pnpm lint\`; \`node ${RATCHET_FILE} --update\` lowers ${BASELINE_FILE}.\n`,
    );
    return 2;
  }
  let mainConfig;
  let ratchetConfig;
  try {
    mainConfig = runOxlint(root, ['-c', MAIN_CONFIG, '--type-aware', '--print-config']).output;
    ratchetConfig = runOxlint(root, ['-c', RATCHET_CONFIG, '--type-aware', '--print-config']).output;
  } catch (error) {
    process.stderr.write(`✗ ratchet: could not read the oxlint configs. ${error.message}\n`);
    return 1;
  }
  const problems = [
    ...ratchetConfigProblems(mainConfig, ratchetConfig),
    ...trackedFiles(root, isUnreadConfig).map((file) => `${file} is an oxlint config that this run does not read`),
  ];
  if (problems.length > 0) {
    process.stderr.write(`${formatConfigProblems(problems).join('\n')}\n`);
    return 1;
  }
  let run;
  try {
    run = runOxlint(root, ['-c', RATCHET_CONFIG, '--type-aware', '--format', 'json']);
  } catch (error) {
    process.stderr.write(`✗ ratchet: could not run oxlint. ${error.message}\n`);
    return 1;
  }
  const { diagnostics } = run.output;
  if (!exitMatchesFindings(run.status, diagnostics)) {
    process.stderr.write(
      [
        `✗ oxlint: exited with status ${run.status}, which does not match the findings it reported`,
        '  Why: oxlint exits with 0 exactly when it reports no error. A different status means the run broke off or left findings out, so its result cannot be trusted.',
        `  What to do: run \`pnpm exec oxlint -c ${RATCHET_CONFIG} --type-aware\` and fix what it prints. If the installed dependencies are older than the lockfile, run \`pnpm install\` first.`,
      ].join('\n') + '\n',
    );
    return 1;
  }
  const rules = enabledRules(JSON.parse(readFileSync(join(root, RATCHET_CONFIG), 'utf8')));
  const { counts, unused, enforced, unmatched } = countFindings(diagnostics, rules);
  if (enforced.length > 0 || unmatched.length > 0) {
    process.stderr.write(`${[...formatEnforced(enforced), ...formatUnmatched(unmatched)].join('\n')}\n`);
    return 1;
  }
  const outcome = ratchetBaseline(join(root, BASELINE_FILE), counts, args);
  if (outcome.status === 'written') {
    const { findings, files } = totals(counts);
    process.stdout.write(`✓ ratchet: wrote ${BASELINE_FILE} (${findings} findings in ${files} files)\n`);
    return 0;
  }
  const report = formatReport(outcome.changes, outcome.status === 'refused' ? [] : unused, diagnostics);
  if (report.length > 0) {
    process.stderr.write(`${report.join('\n')}\n`);
    return 1;
  }
  const { findings, files } = totals(counts);
  process.stdout.write(
    `✓ oxlint: ${run.output.number_of_files} files have no findings from the rules ${MAIN_CONFIG} enforces\n✓ ratchet: ${rules.size} rules frozen at ${findings} findings in ${files} files; nothing new, no unused suppressions\n`,
  );
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
