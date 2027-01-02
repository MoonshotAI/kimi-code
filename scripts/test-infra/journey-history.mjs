import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { readCaseCatalog } from '../e2e-catalog.mjs';

export function journeyCatalog(catalog) {
  if (!catalog?.commit || catalog.problems?.length || !Array.isArray(catalog.cases)) return undefined;
  const cases = catalog.cases.filter(entry => entry.kind === 'scenario').map(({ file, title, platforms, projects }) => ({
    file, title, platforms: Object.fromEntries(Object.keys(platforms).map(platform => [platform, true])),
    projects: projects.map(({ project, runs }) => ({ project, runs })),
  }));
  if (!cases.length) return undefined;
  const journeys = catalog.journeys;
  return { commit: catalog.commit, count: cases.length, cases, ...(journeys && { journeys, journeyCount: journeys.length }) };
}

export function recordedCases(night) {
  const saved = night.journeyCatalog;
  if (!saved || saved.commit !== night.run?.sha || !Array.isArray(saved.cases)
      || !saved.count || saved.cases.length !== saved.count) return undefined;
  if (!saved.cases.every(entry => typeof entry?.file === 'string' && entry.file.startsWith('scenarios/')
    && typeof entry.title === 'string' && entry.platforms && typeof entry.platforms === 'object'
    && !Array.isArray(entry.platforms) && Array.isArray(entry.projects)
    && entry.projects.every(p => typeof p?.project === 'string' && typeof p.runs === 'boolean'))) return undefined;
  if (saved.journeys !== undefined || saved.journeyCount !== undefined) {
    const lists = a => Array.isArray(a) && a.every(s => typeof s === 'string');
    if (!Array.isArray(saved.journeys) || saved.journeyCount !== saved.journeys.length
        || !saved.journeys.every(j => typeof j?.id === 'string' && lists(j.surfaces) && lists(j.golden)
          && (!j.projects || Object.values(j.projects).every(project => typeof project === 'string')))
        || new Set(saved.journeys.map(j => j.id)).size !== saved.journeys.length) return undefined;
  }
  return Object.groupBy(saved.cases, entry => entry.file);
}

function filesAtCommit(sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) return undefined;
  try {
    const files = execFileSync('git', ['ls-tree', '-r', '--name-only', `${sha}:tests/e2e/scenarios`], {
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\n').filter(file => file.endsWith('.spec.ts'));
    if (files.length) return files.map(file => `scenarios/${file}`);
  } catch {
    return undefined;
  }
}

export function withHistoricalCatalog(night, load) {
  if (night.missing || night.journeyCatalog !== undefined) return night;
  let catalog;
  try {
    catalog = load(night.run.id);
  } catch {
    catalog = undefined;
  }
  if (!catalog) return { ...night, historicalFiles: filesAtCommit(night.run.sha) };
  if (catalog.commit !== night.run.sha || (catalog.runId && catalog.runId !== String(night.run.id))) return night;
  return { ...night, journeyCatalog: journeyCatalog(catalog) };
}

export function previousCatalog(repo, dir, runId) {
  if (!/^\d+$/.test(runId)) return undefined;
  const target = join(dir, String(runId), 'scope');
  execFileSync('gh', ['run', 'download', String(runId), '--repo', repo, '--name', 'e2e-catalog', '--dir', target], {
    stdio: 'ignore', timeout: 15000,
  });
  return readCaseCatalog(join(target, 'catalog.json'));
}
