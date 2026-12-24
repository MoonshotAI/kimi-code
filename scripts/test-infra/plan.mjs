import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const workflow = new URL('../../.github/workflows/e2e.yml', import.meta.url);

function projectsOf(args) {
  return [...args.matchAll(/--project=([\w-]+)/g)].map(match => match[1]);
}

export function repeatPlan(day) {
  const { parse } = createRequire(import.meta.url)('yaml');
  const { repeat } = parse(readFileSync(workflow, 'utf8')).jobs;
  return {
    day,
    reports: repeat.strategy.matrix.include.map(row => ({ source: `e2e-results-${row.artifact}`, projects: projectsOf(row.projects) })),
  };
}

const extendedRun = "(github.event_name == 'schedule' || inputs.notify || inputs.recordings || contains(github.event.pull_request.labels.*.name, 'e2e-recordings'))";
const tuiVariant = "${{ matrix.variant && format(' {0}', matrix.variant) || '' }}";

function jobLimit(job) {
  const limit = job['timeout-minutes'];
  if (Number.isInteger(limit)) return limit;
  const expression = /^\$\{\{\s*(.+?)\s+&&\s+\d+\s+\|\|\s+(\d+)\s*\}\}$/.exec(limit);
  return expression?.[1] === extendedRun ? Number(expression[2]) : null;
}

function pushJob(job, name) {
  const limit = jobLimit(job);
  const suite = Number(job.steps.find(step => step.id === 'suite').env?.E2E_SUITE_MINUTES ?? Infinity);
  return { name, minutes: limit === null ? null : Math.min(limit, suite) };
}

const shardLists = /^\$\{\{ fromJSON\(needs\.gate\.outputs\.cases != '' && '\[1\]' \|\| needs\.gate\.outputs\.self_tests == 'false' && '(\[[\d, ]+\])' \|\| '(\[[\d, ]+\])'\) \}\}$/;

function shardsOf(job, selfTests) {
  const shard = job.strategy?.matrix.shard ?? [1];
  if (Array.isArray(shard)) return shard;
  const lists = shardLists.exec(shard);
  if (lists === null) throw new Error(`Cannot read the shards from ${shard}`);
  return JSON.parse(lists[selfTests ? 2 : 1]);
}

export function reportPlan({ macos = true, selfTests = true, chosen = false, yaml = readFileSync(workflow, 'utf8') } = {}) {
  const { parse } = createRequire(import.meta.url)('yaml');
  const { jobs } = parse(yaml);
  const plan = [];
  function add(platform, name, projects, current = 1, total = 1, push, numbered = total > 1) {
    const source = `e2e-results-${name}${numbered ? `-${current}` : ''}`;
    if (!projects.length || plan.some(report => report.source === source)) throw new Error(`Invalid E2E plan for ${source}`);
    plan.push({ source, platform, projects, shard: total > 1 ? { current, total } : null, ...(push && { push }) });
  }
  for (const { artifact, projects, variant } of jobs.tui.strategy.matrix.include) {
    const name = jobs.tui.name?.replace(tuiVariant, variant ? ` ${variant}` : '');
    add('linux', artifact, projectsOf(projects), 1, 1, pushJob(jobs.tui, name));
  }
  for (const job of ['acp', 'desktop', 'web']) {
    const suite = jobs[job].steps.find(step => step.id === 'suite');
    const shards = chosen ? [1] : shardsOf(jobs[job], selfTests);
    for (const shard of shards) {
      const name = jobs[job].name?.replace('${{ matrix.shard }}', String(shard)).replace('${{ strategy.job-total }}', String(shards.length));
      add('linux', job, projectsOf(suite.run), shard, shards.length, pushJob(jobs[job], name), jobs[job].strategy !== undefined);
    }
  }
  const lists = jobs.gate.steps.find(step => step.id === 'scope').env;
  for (const os of macos ? ['windows', 'macos'] : ['windows']) {
    const suite = jobs[os].steps.find(step => step.id === 'suite');
    const rows = JSON.parse(lists[`${os.toUpperCase()}_JOBS`]);
    for (const row of chosen ? rows.filter(({ shard }) => shard === 1).map(item => ({ ...item, shards: 1 })) : rows) {
      const command = suite.run.replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g, (_, key) => row[key] ?? '');
      add(os === 'windows' ? 'win32' : 'darwin', `${os}-${row.surface}`, projectsOf(command), row.shard, row.shards);
    }
  }
  return plan;
}

export function scenarioInventoryProblems(cases, scenarios) {
  const listed = new Set(scenarios.map(item => `scenarios/${item.file}`));
  const discovered = new Set(cases.filter(item => item.kind === 'scenario').map(item => item.file));
  return [
    ...[...listed].filter(file => !discovered.has(file)).map(file => `功能地图已登记但目录未发现 ${file}`),
    ...[...discovered].filter(file => !listed.has(file)).map(file => `目录已发现但功能地图未登记 ${file}`),
  ];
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
      if (catalog.chosen && !catalog.chosen.includes(entry.file)) continue;
      if (Object.hasOwn(entry.platforms, platform)) continue;
      if (platform === 'win32' && entry.file === 'surfaces/tui-pty.spec.ts') continue;
      if (platform === 'win32' && name === 'acp-bare' && entry.kind === 'self-test') continue;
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
    if (before === expected.size && !catalog.chosen) problems.push(`${project} 没有适用用例`);
  }
  if (expected.size === 0 && catalog.chosen) problems.push('选中的用例在各端都不适用');
  for (const [id, kinds] of pairs) {
    if (kinds.size !== 2) problems.push(`${id} 缺少正例或反例`);
  }
  return { expected, combinations: pairs.size, problems };
}

export function smokeProblems(catalog, yaml = readFileSync(workflow, 'utf8')) {
  const { parse } = createRequire(import.meta.url)('yaml');
  const files = parse(yaml).jobs.gate.steps.find(step => step.id === 'decide').env.SMOKE_CASES.split(' ');
  const projects = catalog.projects.filter(({ variant }) => variant !== 'insecure-origin').map(({ name }) => name);
  return files.flatMap(file => {
    const cases = catalog.cases.filter(entry => entry.file === file && Object.keys(entry.platforms).length === 0);
    return projects.filter(name => !cases.some(entry => entry.projects.some(({ project, runs }) => project === name && runs)))
      .map(name => `Smoke case ${file} does not run on ${name}`);
  });
}

export function caseKey(platform, project, file, title) {
  return JSON.stringify([platform, project, file, title]);
}
