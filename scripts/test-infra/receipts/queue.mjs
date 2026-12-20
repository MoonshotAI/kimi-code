import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { targetCases } from '../../e2e-targets.mjs';
import { UNDECLARED_READS } from '../../select-vitest-targets.mjs';
import { changes, configPath, dependencies, documentPath, owner, productPath, protectedPath, revisions } from './changes.mjs';
import { digest, read, verify } from './inventory.mjs';

const E2E = 'tests/e2e/';
const SCENARIOS = E2E + 'scenarios/';
const stop = new Set('apps packages src ts tsx vue core agent kimi code test tests spec scenarios app web tui desktop acp client component components index server main'.split(' '));
const words = file => (file.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]{3,}/g) ?? [])
  .filter(w => !stop.has(w)).map(w => w.replace(/s$/, ''));
const key = (...parts) => JSON.stringify(parts);
const byTier = (a, b) => a.tier - b.tier;
const scopes = [
  [/^apps\/desktop\/src\/(?:main|preload)\//, ['desktop']],
  [/^(?:apps\/desktop\/|packages\/app-)/, ['web', 'desktop']],
  [/^(?:apps\/kimi-code\/src\/tui\/|packages\/pi-tui\/)/, ['tui']],
  [/^packages\/acp-server\//, ['acp']],
];

function unitQueue(units, diff, graph, history, unknown) {
  const changed = new Set(diff.touched);
  const roots = new Set(diff.paths.filter(file => !documentPath(file)).map(owner));
  const reads = UNDECLARED_READS.filter(rule => diff.paths.some(file => rule.from.test(file)));
  const recent = new Set(history.units.map(x => key(x.project, x.file)));
  const direct = new Set([...graph.links].filter(([, row]) => row.links.length).map(([file]) => file));
  const features = graph.rules.filter(row => row.tests?.some(path => changed.has(path) || direct.has(path)));
  const mapped = new Set(features.flatMap(row => row.tests));
  const wide = new Set();
  const unitsByFile = new Set(units.map(u => u.file));
  for (const path of diff.paths) {
    const root = owner(path);
    if (configPath(path) || (protectedPath(path) && !unitsByFile.has(path)) || /\/(?:index|setup)\.[^.]+$/.test(path)) wide.add(root);
  }
  for (const [file, { uncertain }] of graph.links) if (uncertain) wide.add(owner(file));
  const queue = units.map(({ runner, project, file }) => {
    const row = (tier, reason) => ({ runner, project, file, tier, reason });
    const links = graph.links.get(file)?.links ?? [];
    const fixture = links.find(protectedPath) ?? diff.paths.find(p => p.endsWith('.snap') && p.replace('/__snapshots__/', '/').slice(0, -5) === file);
    if (changed.has(file)) return row(0, 'changed-test');
    if (fixture) return row(0, 'fixture:' + fixture);
    if (mapped.has(file) || reads.some(rule => file.startsWith(rule.tests))) return row(0, 'contract');
    if (links.length) return row(1, 'import:' + links[0]);
    if (recent.has(key(project, file))) return row(1, 'history');
    const via = graph.fixtures?.get(file);
    if (via?.length > 2) return { ...row(1, 'shared-fixture:' + via.at(-1)), via };
    const root = owner(file);
    if (unknown || wide.has(undefined) || wide.has(root)) return row(2, 'full-project');
    if (roots.has(root)) return row(2, 'same-package');
    return row(3, 'remainder');
  });
  const ids = new Set(features.map(row => row.id));
  for (const row of graph.scenarios) {
    if (!changed.has(SCENARIOS + row.file)) continue;
    for (const id of row.features) ids.add(id);
  }
  const tests = new Set(graph.rules.filter(row => ids.has(row.id)).flatMap(row => row.tests ?? []));
  for (const row of queue) {
    if (row.tier > 0 && tests.has(row.file)) Object.assign(row, { tier: 0, reason: 'contract' });
  }
  return { queue: queue.toSorted(byTier), ids };
}

function e2eQueue(cases, diff, graph, history, unknown, ids) {
  const changed = new Set(diff.touched);
  const targets = new Set(targetCases(diff.paths).map(t => key(t.project, t.file)));
  const bridge = new Set(graph.scenarios.filter(s => s.features.some(id => ids.has(id))).map(s => 'scenarios/' + s.file));
  const recent = new Set(history.e2e.map(x => key(x.project, x.file, x.id)));
  const clients = new Set();
  const sources = diff.paths.filter(productPath);
  const vocabulary = new Set(sources.flatMap(words));
  let full = unknown ? 'unknown' : null;
  for (const file of diff.paths) {
    if (configPath(file) || (file.startsWith(E2E) && !file.startsWith(SCENARIOS))) full = 'infrastructure';
  }
  for (const file of sources) {
    const scope = scopes.find(([pattern]) => pattern.test(file));
    if (scope) for (const client of scope[1]) clients.add(client);
    else full ??= 'shared';
  }
  const files = new Map();
  const groups = new Map();
  for (const item of cases) {
    const { os, project, file, kind, id } = item;
    const label = key(os, project, file);
    if (!files.has(label)) {
      const row = { os, project, file, kind, expected: 0, tier: 3, reason: 'remainder' };
      files.set(label, row);
      const slot = key(os, project);
      if (!groups.has(slot)) groups.set(slot, []);
      groups.get(slot).push(row);
    }
    const row = files.get(label);
    row.expected++;
    const path = E2E + file;
    if (changed.has(path)) Object.assign(row, { tier: 0, reason: 'changed-test' });
    else if (targets.has(key(project, file))) Object.assign(row, { tier: 0, reason: 'target' });
    else if (recent.has(key(project, file, id))) Object.assign(row, { tier: 0, reason: 'history' });
    else if (row.tier > 0 && bridge.has(file)) Object.assign(row, { tier: 0, reason: 'contract' });
  }
  for (const group of groups.values()) {
    const { os, project } = group[0];
    const scoped = full || clients.has(project.split('-')[0]);
    const platform = { win32: /(?:^|[-/])(?:win32|windows)(?:[-./]|$)/, darwin: /(?:^|[-/])(?:macos|darwin)(?:[-./]|$)/, linux: /(?:^|[-/])linux(?:[-./]|$)/ }[os];
    const options = group.filter(row => row.kind === 'scenario' && row.tier > 0);
    if (scoped) {
      for (const row of options) if (platform?.test(row.file)) Object.assign(row, { tier: 0, reason: 'platform' });
      const ranked = options.filter(row => row.tier > 0).map(row => ({ row, score: words(row.file).filter(w => vocabulary.has(w)).length }))
        .filter(r => r.score > 0).toSorted((a, b) => b.score - a.score || a.row.file.localeCompare(b.row.file, 'en'));
      for (const { row } of ranked.slice(0, project.includes('-') ? 1 : 3)) Object.assign(row, { tier: 1, reason: 'path' });
    }
    const signal = group.some(row => row.tier < 2 && row.kind === 'scenario');
    const reason = full ?? (scoped && !signal ? 'no-signal' : scoped || signal ? 'full-client' : 'remainder');
    for (const row of group) {
      if (row.tier < 2) continue;
      row.reason = reason;
      if (reason !== 'remainder') row.tier = 2;
    }
  }
  return [...files.values()].toSorted(byTier);
}

export function plan(event, index, diff, graph, history = { units: [], e2e: [] }) {
  verify(index, event.base);
  const { paths, deleted, added, freeze, fingerprint } = diff;
  const active = paths.filter(file => !documentPath(file));
  const unknown = active.some(file => !productPath(file) && !protectedPath(file) && !configPath(file));
  const applicable = active.length > 0;
  const { queue: units, ids } = applicable ? unitQueue(index.units, diff, graph, history, unknown) : { queue: [], ids: new Set() };
  const e2e = applicable ? e2eQueue(index.e2e, diff, graph, history, unknown || index.problems.length > 0, ids) : [];
  const status = !applicable ? paths.length ? 'documentation' : 'empty' : unknown || index.problems.length ? 'full' : 'observe';
  const expected = { unitModules: units.length, e2e: e2e.reduce((sum, r) => sum + r.expected, 0) };
  const result = {
    ...event, status, fingerprint, inventory: index.digest, expected, problems: index.problems,
    paths, deleted, added, freeze, environment: paths.filter(configPath), history: history.source ?? null, units, e2e,
  };
  return { ...result, digest: digest(result) };
}

export function prepare(event, index, history) {
  const diff = changes(event);
  return plan(event, index, diff, dependencies(diff, index.units), history);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [base, head, checkout, input, out, previous, mode] = process.argv.slice(2);
  const result = prepare(revisions({ base, head, checkout }, mode), read(input), previous && previous !== '-' ? read(previous) : undefined);
  writeFileSync(out, JSON.stringify(result) + '\n');
  console.log(result.status, result.expected, result.digest);
}
