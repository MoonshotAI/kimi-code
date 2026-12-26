import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { createGitRepository, TIMEOUTS, until, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapClient } from '@moonshot-ai/testkit/kap';
import { bash, createFakeModel, fakeModelConfig, glob, grep, read, say, type FakeModel } from '@moonshot-ai/testkit/model';

import { launchDesktop, unindexedChanges, type Profile } from './desktop';

type Step = ReturnType<typeof say>;

interface SessionJob {
  readonly project: string;
  readonly title: string;
  readonly turns: number;
  readonly marker: string;
}

const PROJECTS: ReadonlyArray<readonly [name: string, weight: number]> = [
  ['web-dashboard', 70], ['payments-api', 50], ['mobile-app', 40], ['data-pipeline', 35],
  ['design-system', 30], ['infra-terraform', 25], ['docs-site', 20], ['cli-tools', 15],
  ['search-service', 12], ['auth-gateway', 10], ['ml-notebooks', 8], ['game-prototype', 5],
];
const TOTAL_WEIGHT = PROJECTS.reduce((sum, [, weight]) => sum + weight, 0);
const TITLES = ['修复登录页偶发白屏', 'Refactor pagination cursor', '排查 CI 上不稳定的重试测试', 'Add rate limiter to public API', '升级依赖并修复类型错误', 'Investigate memory growth in worker', '给导出功能加上进度条', 'Write migration for orders table', '优化首屏加载速度', 'Fix websocket reconnect loop', '整理 README 和贡献指南', 'Add dark mode tokens', '重构权限校验中间件', 'Speed up test suite', '接入新的支付渠道', 'Debug flaky e2e on Windows', '补充单元测试覆盖率', 'Review PR feedback and apply', '设计缓存失效策略', 'Clean up feature flags'];
const PROMPTS = ['先看一下项目结构，告诉我这块逻辑在哪里实现的', 'Why does this fail intermittently on CI?', '帮我定位一下这个 bug 的根因', 'Can you suggest where to add a regression test?', '按你的方案改吧', 'ok apply it and run the tests', '这里的重试为什么会重复计数？', 'Summarize what changed and what is left', '再检查一下边界情况，空输入会怎样', 'Add a table comparing before and after', '把这段代码改成支持分页的版本', 'What about the error path?', '给我一个更完整的实现，带上注释', 'Looks good. Update the docs too.', '性能上还有没有可以优化的地方', 'Show me the diff you would make', '顺便看下 package.json 里的脚本', 'Rename the helper and update call sites', '解释一下这个函数的作用', 'continue'];
const TOPICS = ['auth middleware', 'pagination cursor', 'retry backoff', 'cache invalidation', 'websocket reconnect', 'db migration', 'rate limiter', 'feature flag rollout', 'log redaction', 'build pipeline'];
const OPENING_SESSION = { project: 'web-dashboard', title: '优化首屏加载速度', turns: 28 };
const WORKERS = 6;
const SETTLE_MS = 3_000;
const INDEX_TIMEOUT_MS = 240_000;
const TURN_TIMEOUT_MS = 120_000;

function createRandom(): () => number {
  let state = 12345;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

function codeBlock(seed: number, lines: number): string {
  const body = Array.from({ length: lines }, (_, line) =>
    `${'  '.repeat(line % 3)}export async function handle${line}(req: Request, retries = ${(seed + line) % 4}): Promise<Result> { return run(req, { retries }); }`);
  return `\`\`\`ts\n${body.join('\n')}\n\`\`\``;
}

function replyText(seed: number): string {
  const topic = TOPICS[seed % TOPICS.length]!;
  const size = seed % 10;
  const parts = [`I looked into the **${topic}** change you asked about.`];
  if (size >= 2) parts.push(`## What I found\n\n- The current implementation handles the happy path.\n- Edge case ${seed % 7}: empty input is not validated before the call.\n- The retry path double-counts attempts when the first one times out.`);
  if (size >= 4) parts.push(`## Proposed change\n\n${codeBlock(seed, 8 + (seed % 14))}`);
  if (size >= 6) parts.push(`| Case | Before | After |\n|---|---|---|\n| cold start | ${100 + (seed % 900)} ms | ${50 + (seed % 300)} ms |\n| warm | ${20 + (seed % 80)} ms | ${10 + (seed % 30)} ms |`);
  if (size >= 8) parts.push(`## Follow-up\n\n1. Add a regression test for the timeout path.\n2. Update the docs.\n3. Roll out behind a flag.\n\n${codeBlock(seed + 11, 20 + (seed % 25))}`);
  parts.push(size >= 4 ? 'Let me know if you want me to apply this and run the test suite.' : 'Done. Anything else?');
  return parts.join('\n\n');
}

function turnSteps(seed: number): Step[] {
  const kind = seed % 10;
  const steps: Step[] = [];
  if (kind === 5) steps.push(bash('ls -la'));
  if (kind === 6) steps.push(read('README.md'));
  if (kind === 7) steps.push(grep('export'));
  if (kind === 8) steps.push(glob('**/*.ts'));
  if (kind === 9) steps.push(read('package.json'), bash('git status --short'));
  steps.push(say(replyText(seed)));
  return steps;
}

function planJobs(total: number): SessionJob[] {
  const random = createRandom();
  const turnCount = (): number => {
    const bucket = random();
    if (bucket < 0.5) return 1 + Math.floor(random() * 4);
    if (bucket < 0.8) return 5 + Math.floor(random() * 8);
    if (bucket < 0.95) return 13 + Math.floor(random() * 18);
    return 40 + Math.floor(random() * 41);
  };
  const jobs: Array<Omit<SessionJob, 'marker'>> = [];
  for (const [project, weight] of PROJECTS) {
    const count = Math.max(1, Math.round((weight / TOTAL_WEIGHT) * total));
    for (let index = 0; index < count; index += 1) {
      const suffix = random() < 0.3 ? ` #${Math.floor(random() * 900 + 100)}` : '';
      jobs.push({ project, title: `${TITLES[Math.floor(random() * TITLES.length)]}${suffix}`, turns: turnCount() });
    }
  }
  for (let index = jobs.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [jobs[index], jobs[other]] = [jobs[other]!, jobs[index]!];
  }
  return [...jobs, OPENING_SESSION].map((job, index) => ({ ...job, marker: `[seed ${index}]` }));
}

async function createProjects(root: string): Promise<void> {
  for (const [project] of PROJECTS) {
    await createGitRepository(join(root, project), {
      files: {
        'README.md': `# ${project}\n\nFixture project for startup timing.\n`,
        'package.json': `${JSON.stringify({ name: project, version: '0.0.0', scripts: { build: 'tsc', test: 'vitest run' } }, null, 2)}\n`,
        'src/index.ts': "export { clamp } from './util';\n",
        'src/util.ts': 'export function clamp(value: number, min: number, max: number): number {\n  return Math.min(max, Math.max(min, value));\n}\n',
      },
    });
  }
}

async function runSession(client: KapClient, model: FakeModel, projects: string, job: SessionJob, index: number): Promise<void> {
  const steps = Array.from({ length: job.turns }, (_, turn) => turnSteps(index * 7 + turn * 3)).flat();
  model
    .route(job.marker, (request) => request.tools.length > 0 && request.firstUserText.includes(job.marker))
    .script(...steps);
  const session = await client.createSession({ cwd: join(projects, job.project), title: job.title });
  for (let turn = 0; turn < job.turns; turn += 1) {
    const prompt = PROMPTS[(index * 7 + turn * 3) % PROMPTS.length]!;
    await client.prompt(session.id, turn === 0 ? `${prompt} ${job.marker}` : prompt);
    await client.waitIdle(session.id, { timeoutMs: TURN_TIMEOUT_MS });
  }
}

export async function seedProfile(app: string, profile: Profile, sessions: number): Promise<number> {
  await Promise.all([mkdir(profile.home, { recursive: true }), mkdir(profile.userData, { recursive: true })]);
  await createProjects(profile.projects);
  const model = createFakeModel({ checkPromptCache: false });
  await model.listen();
  let desktop: ReturnType<typeof launchDesktop> | undefined;
  try {
    await writeKimiConfig(profile.home, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo' });
    await writeFile(join(profile.home, 'ui-preferences.json'), JSON.stringify({ version: 1, revision: 1, values: { 'onboarding.completed': true } }));
    await writeFile(join(profile.userData, 'ui-state.json'), JSON.stringify({ firstLaunchReported: true, onboarded: true }));
    const run = launchDesktop(app, profile);
    desktop = run;
    const origin = await until(
      'the embedded server to listen',
      () => /embedded server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(run.log())?.[1],
      { timeoutMs: TIMEOUTS.server * 2, intervalMs: 50 },
    );
    const token = (await readFile(join(profile.home, 'server.token'), 'utf8')).trim();
    const client = new KapClient({ origin: () => origin, token: () => token });
    const jobs = planJobs(sessions);
    const opening = jobs.length - 1;
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let index = next; index < opening; index = next) {
        next += 1;
        await runSession(client, model, profile.projects, jobs[index]!, index);
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, worker));
    await runSession(client, model, profile.projects, jobs[opening]!, opening);
    await client.closeSockets();
    await sleep(SETTLE_MS);
    await until('the session index to take in every seeded session', () => unindexedChanges(profile) === 0, { timeoutMs: INDEX_TIMEOUT_MS, intervalMs: 1_000 });
    model.verify();
    return jobs.length;
  } finally {
    await desktop?.stop();
    await model.close();
  }
}
