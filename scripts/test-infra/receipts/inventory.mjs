import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';

import { expectedCases, reportPlan } from '../plan.mjs';

export const hash = value => createHash('sha256').update(value).digest('hex');
export const digest = value => hash(JSON.stringify(value));
export const titleId = title => hash(title).slice(0, 20);
export const slash = file => file.split(sep).join('/');
export const read = file => JSON.parse(readFileSync(file, 'utf8'));
export const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
export const sha = ref => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();

export function inventory(base, vitest, catalog, paths) {
  if (catalog.commit !== base || catalog.schema !== 1 || !catalog.reports?.length) throw new Error('Unbound catalog');
  const { expected, problems } = expectedCases(catalog);
  const e2e = [...expected].map(([key, kind]) => {
    const [os, project, file, title] = JSON.parse(key);
    return { os, project, file, id: titleId(title), kind };
  });
  const units = vitest.map(({ projectName: project, file }) => ({ runner: 'vitest', project, file: slash(relative('.', file)) }));
  for (const file of paths) {
    if (file.startsWith('scripts/') && file.endsWith('.test.mjs')) units.push({ runner: 'node', project: 'scripts', file });
    if (/^packages\/pi-tui\/test\/[^/]+\.test\.ts$/.test(file)) units.push({ runner: 'node', project: 'pi-tui', file });
  }
  if (!units.length || !e2e.length || units.some(u => !u.project || !paths.has(u.file))) throw new Error('Invalid inventory');
  const listed = new Set(units.map(u => JSON.stringify([u.project, u.file])));
  if (listed.size !== units.length) throw new Error('Repeated unit module');
  const compare = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en');
  const records = { base, reports: catalog.reports, problems, units: units.toSorted(compare), e2e: e2e.toSorted(compare) };
  return { ...records, digest: digest(records) };
}

export function verify(index, base) {
  const { digest: claim, ...body } = index;
  if (base !== index.base || digest(body) !== claim) throw new Error('Stale or corrupted parent inventory');
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const temp = mkdtempSync(join(tmpdir(), 'test-index-'));
  try {
    const base = sha('HEAD');
    const files = join(temp, 'units.json');
    const cases = join(temp, 'catalog.json');
    const options = { stdio: 'inherit', env: { ...process.env, E2E_COMMIT: base, E2E_RUN_MACOS: 'true' } };
    execFileSync('pnpm', ['exec', 'vitest', 'list', '--filesOnly', '--json=' + files], options);
    if (!process.argv[3]) execFileSync(process.execPath, ['scripts/e2e-catalog.mjs', '--out', cases], options);
    const catalog = read(process.argv[3] ?? cases);
    if (process.argv[3]) catalog.reports = reportPlan();
    const index = inventory(base, read(files), catalog, new Set(git('ls-files', '-z').split('\0')));
    writeFileSync(process.argv[2], JSON.stringify(index) + '\n');
    console.log('Parent inventory', base, index.digest, index.units.length, index.e2e.length, index.problems.length);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
