import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const workflow = new URL('../../.github/workflows/e2e.yml', import.meta.url);

export function reportPlan({ macos = true, yaml = readFileSync(workflow, 'utf8') } = {}) {
  const { parse } = createRequire(import.meta.url)('yaml');
  const { jobs } = parse(yaml);
  const plan = [];
  function add(platform, name, projects, current = 1, total = 1) {
    const source = `e2e-results-${name}${total > 1 ? `-${current}` : ''}`;
    if (!projects.length || plan.some(report => report.source === source)) throw new Error(`Invalid E2E plan for ${source}`);
    plan.push({ source, platform, projects, shard: total > 1 ? { current, total } : null });
  }
  const projectsOf = args => [...args.matchAll(/--project=([\w-]+)/g)].map(match => match[1]);
  for (const { artifact, projects } of jobs.tui.strategy.matrix.include) add('linux', artifact, projectsOf(projects));
  for (const job of ['acp', 'desktop', 'web']) {
    const suite = jobs[job].steps.find(step => step.id === 'suite');
    const shards = jobs[job].strategy?.matrix.shard ?? [1];
    for (const shard of shards) add('linux', job, projectsOf(suite.run), shard, shards.length);
  }
  for (const os of macos ? ['windows', 'macos'] : ['windows']) {
    const suite = jobs[os].steps.find(step => step.id === 'suite');
    for (const row of jobs[os].strategy.matrix.include) {
      const command = suite.run.replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g, (_, key) => row[key] ?? '');
      add(os === 'windows' ? 'win32' : 'darwin', `${os}-${row.surface}`, projectsOf(command), row.shard, row.shards);
    }
  }
  return plan;
}

export function expectedCases(catalog) {
  const expected = new Map();
  const pairs = new Map();
  const projects = new Set();
  for (const { platform, projects: names } of catalog.reports) {
    for (const project of names) projects.add(`${platform}/${project}`);
  }
  const problems = [...(catalog.problems ?? [])];
  for (const project of projects) {
    const [platform, name] = project.split('/');
    const before = expected.size;
    for (const entry of catalog.cases) {
      if (Object.hasOwn(entry.platforms, platform)) continue;
      if (platform === 'win32' && entry.file === 'surfaces/tui-pty.spec.ts') continue;
      if (!entry.projects.some(option => option.project === name && option.runs)) continue;
      const key = caseKey(platform, name, entry.file, entry.title);
      if (expected.has(key)) problems.push(`目录重复 ${key}`);
      expected.set(key, entry.kind);
      const action = /^(\w+) (positive|negative): /.exec(entry.title);
      if (entry.kind !== 'self-test' || !action) continue;
      const id = `${project}/${action[1]}`;
      if (!pairs.has(id)) pairs.set(id, new Set());
      pairs.get(id).add(action[2]);
    }
    if (before === expected.size) problems.push(`${project} 没有适用用例`);
  }
  for (const [id, kinds] of pairs) {
    if (kinds.size !== 2) problems.push(`${id} 缺少正例或反例`);
  }
  return { expected, combinations: pairs.size, problems };
}

export function caseKey(platform, project, file, title) {
  return JSON.stringify([platform, project, file, title]);
}

export function planShards(catalog, mode) {
  const { shardFiles } = createRequire(import.meta.url)('../../tests/e2e/support/shards.ts');
  const groups = Map.groupBy(catalog.reports.filter(report => report.shard),
    ({ platform, projects }) => JSON.stringify([platform, projects]));
  for (const reports of groups.values()) {
    const { platform, projects, shard } = reports[0];
    const all = new Set(catalog.cases.filter(entry => entry.projects.some(option => projects.includes(option.project))).map(entry => entry.file));
    const planned = shardFiles(platform, projects[0], [...all], shard.total, mode);
    const unassigned = new Set(all);
    for (const report of reports) {
      const files = planned[report.shard.current - 1];
      if (!files?.length || report.shard.total !== planned.length) throw new Error(`Invalid shard ${report.source}`);
      for (const file of files) if (!unassigned.delete(file)) throw new Error(`Unexpected or duplicate shard file ${file}`);
      report.files = files;
    }
    if (unassigned.size) throw new Error(`Missing shard file ${unassigned.values().next().value}`);
  }
}
