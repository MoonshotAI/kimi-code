import { appendFileSync, writeFileSync } from 'node:fs';

import type { FirstSend } from './first-send';
import { readRecordData, RECORD_DATA } from './record-data';
import { caseId, recordStem } from './run-record';
import { METRIC_PREFIX, parseMetric, type Metric } from './metrics';
import { REBUILD_COVERAGE, rebuildCoverageLines, type RebuildCoverage } from './rebuilds';
import { ALL_SURFACES, VARIANTS, type Surface, type Variant } from './verbs';

interface Annotation {
  readonly type: string;
  readonly description?: string;
}

interface ReportedTest {
  readonly title: string;
  readonly annotations: readonly Annotation[];
  readonly repeatEachIndex: number;
  titlePath(): string[];
}

type TestStatus = 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';

type RunStatus = 'passed' | 'failed' | 'timedout' | 'interrupted';

interface ReportedError {
  readonly message?: string;
}

interface ReportedAttachment {
  readonly name: string;
  readonly body?: Buffer;
}


interface ReportedResult {
  readonly retry: number;
  readonly status: TestStatus;
  readonly duration: number;
  readonly errors: readonly ReportedError[];
  readonly annotations?: readonly Annotation[];
  readonly attachments?: readonly ReportedAttachment[];
}

interface Shard {
  readonly current: number;
  readonly total: number;
}

interface ReportedProject {
  readonly name: string;
  readonly repeatEach: number;
  readonly use: { readonly surface?: unknown; readonly variant?: unknown };
}

interface ReportedSuite {
  allTests(): readonly ReportedTest[];
}

interface ReportedConfig {
  readonly shard: Shard | null;
  readonly projects: readonly ReportedProject[];
}

interface ProjectView {
  readonly surface: Surface | undefined;
  readonly title: string;
}

interface ReportedRun {
  readonly status: RunStatus;
  readonly duration: number;
}

interface Outcome {
  readonly firstSend?: (FirstSend & { readonly record: string }) | null;
  readonly surface: string;
  readonly file: string;
  readonly title: string;
  readonly repeat: number;
  readonly status: TestStatus;
  readonly duration: number;
  readonly note: string;
  readonly metrics: readonly Metric[];
}

interface Repeats {
  readonly failed: number;
  readonly passed: number;
  readonly total: number;
}

interface ScenarioCoverage {
  readonly surface: string;
  readonly coverage: RebuildCoverage;
}

interface FailedCase {
  readonly project: string;
  readonly projectName: string;
  readonly file: string;
  readonly title: string;
  readonly status: TestStatus;
  readonly note: string;
  readonly repeats?: Repeats;
}

interface CaseRecord {
  readonly firstSend?: (FirstSend & { readonly record: string }) | null;
  readonly projectName: string;
  readonly file: string;
  readonly title: string;
  readonly repeat: number;
  readonly status: TestStatus;
  readonly duration: number;
  readonly note?: string;
  readonly metrics?: readonly Metric[];
}

interface Environment {
  readonly node: string;
  readonly arch: string;
  readonly image: string | null;
}

interface ResultsFile {
  readonly schema: 2;
  readonly runId?: string;
  readonly attempt?: number;
  readonly shardSource?: string;
  readonly commit: string | null;
  readonly platform: NodeJS.Platform;
  readonly shard: Shard | null;
  readonly repeatEach: number;
  readonly status: RunStatus;
  readonly environment: Environment;
  readonly errors: readonly string[];
  readonly failures: readonly FailedCase[];
  readonly cases: readonly CaseRecord[];
}

const MOST_RUNNING = 4;
const SUITE_TIMEOUT = /^Timed out waiting \S+ for the (?:teardown for )?test suite to run$/;
const ANSI = /\u001b\[[0-9;]*m/g;
const LONGEST_NOTE = 200;
const LONGEST_DETAIL = 120;
const SESSION_ID = /(session_[\da-f]{8})-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/g;
const CLOSING_HEADING = new RegExp(`^(?:Error: )?(?:${[
  'The scenario body passed, but the closing checks failed',
  String.raw`Checks failed before \w+\(\)`,
  String.raw`The product did not shut down cleanly(?: before \w+\(\))?`,
  String.raw`Web page checks failed after kimi web exited with code \d+`,
  'The second tab did not close cleanly',
  'The fake (?:model|Kimi services) reported problems',
].join('|')}):$`);
const DIFF_START = /^- Expected\s+-\s/;
const DIFF_LINES = [/^- .*[^[{]$/, /^\+ (?!Received\s+\+\s).*[^[{]$/];
const VALUE_LINES = [/^Expected\b[^:]*: /, /^Received\b[^:]*: /, /^- waiting for /];
const NOT_APPLICABLE = /^not applicable on [^:]*: /;

const STATUS_WORDS: Readonly<Record<TestStatus, string>> = {
  passed: '✅ 通过',
  failed: '❌ 失败',
  timedOut: '❌ 超时',
  skipped: '⏭️ 不适用',
  interrupted: '⚠️ 中断',
};

const RUN_WORDS: Readonly<Record<RunStatus, string>> = {
  passed: '通过',
  failed: '没通过',
  timedout: '整体超时',
  interrupted: '被中断',
};

const SURFACE_NAMES: Readonly<Record<Surface, string>> = { tui: 'TUI', acp: 'ACP', desktop: 'Desktop', web: 'Web', print: 'kimi -p' };

const VARIANT_TITLES: Readonly<Record<Variant, string>> = {
  'kitty-keyboard': '终端支持 Kitty 键盘协议',
  regular: 'TUI 按普通模式运行',
  dom: 'TUI 全屏模式用新渲染引擎',
  'bare-editor': '编辑器不声明 fs 和终端',
  'insecure-origin': '经局域网主机名的 HTTP 打开，页面不是安全上下文',
  webkit: '浏览器换成 WebKit，和 Safari 同一个内核',
};

const FRAME_PLACES: Readonly<Record<Surface, string>> = {
  tui: '每一步之后的终端屏幕在「Attachments」里',
  acp: 'ACP 没有界面，每一步之后编辑器收到的内容在「Attachments」里',
  desktop: '每一步之后的截图在「Screenshots」里',
  web: '每一步之后的截图在「Screenshots」里',
  print: '每一步之后的终端内容在「Attachments」里',
};

const ARTIFACT_PLATFORMS: Readonly<Partial<Record<NodeJS.Platform, string>>> = { win32: 'windows-', darwin: 'macos-' };

const HAS_TRACE: Readonly<Record<Surface, boolean>> = { tui: false, acp: false, desktop: true, web: true, print: false };

function isSurface(name: unknown): name is Surface {
  return (ALL_SURFACES as readonly unknown[]).includes(name);
}

function isVariant(name: unknown): name is Variant {
  return typeof name === 'string' && name in VARIANTS;
}

function projectView(name: string, project: ReportedProject | undefined): ProjectView {
  const surface = isSurface(project?.use.surface) ? project.use.surface : isSurface(name) ? name : undefined;
  const variant = project?.use.variant;
  const base = surface === undefined ? name : SURFACE_NAMES[surface];
  return { surface, title: isVariant(variant) ? `${base}（${VARIANT_TITLES[variant]}）` : base };
}

function seconds(milliseconds: number): string {
  return `${(milliseconds / 1000).toFixed(1)} 秒`;
}

function cell(text: string): string {
  return text.replaceAll('|', String.raw`\|`).replaceAll(/\s+/g, ' ').trim();
}

function clipped(text: string, longest: number): string {
  return text.length > longest ? `${text.slice(0, longest)}…` : text;
}

function firstOfEach(lines: readonly string[], wanted: readonly RegExp[]): readonly string[] {
  return wanted.flatMap((pattern) => lines.find((line) => pattern.test(line)) ?? []);
}

function headline(error: ReportedError | undefined): string {
  const lines = (error?.message ?? '')
    .replaceAll(ANSI, '')
    .replaceAll(SESSION_ID, '$1…')
    .split('\n')
    .map((line) => line.replaceAll(/\s+/g, ' ').trim())
    .filter((line) => line !== '');
  const [first = '', ...below] = lines.slice(Math.max(0, lines.findIndex((line) => !CLOSING_HEADING.test(line))));
  const second = below[0] ?? '';
  const diff = below.findIndex((line) => DIFF_START.test(line));
  const details = [...firstOfEach(below, VALUE_LINES), ...(diff === -1 ? [] : firstOfEach(below.slice(diff + 1), DIFF_LINES))];
  const cause = first.endsWith(':') && second !== '' && !second.endsWith(':') ? `${first} ${second}` : first;
  return [clipped(cause, LONGEST_NOTE), ...details.map((line) => clipped(line, LONGEST_DETAIL))].join(' · ');
}

function noteOf(test: ReportedTest, result: ReportedResult): string {
  if (result.status !== 'skipped') return headline(result.errors[0]);
  const skip = [...(result.annotations ?? []), ...test.annotations].find((annotation) => annotation.type === 'skip');
  return (skip?.description ?? '').replace(NOT_APPLICABLE, '');
}

function testKey(test: ReportedTest): string {
  return [...test.titlePath(), String(test.repeatEachIndex)].join('\u0000');
}

function failed(outcome: Pick<Outcome, 'status'>): boolean {
  return outcome.status === 'failed' || outcome.status === 'timedOut' || outcome.status === 'interrupted';
}

function caseKey(outcome: Pick<Outcome, 'surface' | 'file' | 'title'>): string {
  return [outcome.surface, outcome.file, outcome.title].join('\u0000');
}

function environment(): Environment {
  const image = [process.env['ImageOS'], process.env['ImageVersion']].filter((part) => part !== undefined && part !== '').join(' ');
  return { node: process.version, arch: process.arch, image: image === '' ? null : image };
}

function firstSendOf(result: ReportedResult, project: string, file: string, title: string): Outcome['firstSend'] {
  const body = result.attachments?.find(attachment => attachment.name === RECORD_DATA)?.body;
  if (!body) return undefined;
  try {
    if (result.retry !== 0 || process.env['E2E_RERUN'] === '1') return undefined;
    const value = readRecordData(body).firstSend;
    if (!value) return value;
    return { ...value, record: recordStem(project, caseId(file, title), 0, 0, false) };
  } catch {
    return undefined;
  }
}

function caseRecord(outcome: Outcome): CaseRecord {
  return {
    projectName: outcome.surface,
    file: outcome.file,
    title: outcome.title,
    repeat: outcome.repeat,
    status: outcome.status,
    duration: Math.round(outcome.duration),
    firstSend: outcome.firstSend,
    ...(outcome.status === 'passed' || outcome.note === '' ? {} : { note: outcome.note }),
    ...(outcome.metrics.length === 0 ? {} : { metrics: outcome.metrics }),
  };
}

function repeatsOf(outcomes: readonly Outcome[]): Repeats {
  return { failed: outcomes.filter(failed).length, passed: outcomes.filter((outcome) => outcome.status === 'passed').length, total: outcomes.length };
}

function byCase(outcomes: readonly Outcome[]): Outcome[][] {
  const groups = new Map<string, Outcome[]>();
  for (const outcome of outcomes) groups.set(caseKey(outcome), [...(groups.get(caseKey(outcome)) ?? []), outcome]);
  return [...groups.values()].map((group) => group.toSorted((left, right) => left.repeat - right.repeat));
}

function representative(group: readonly Outcome[]): Outcome {
  const first = group.find(failed) ?? group[0];
  if (first === undefined) throw new Error('a case group is never empty');
  if (group.length === 1) return first;
  const { failed: failures, total } = repeatsOf(group);
  const counted = `重复 ${total} 遍，${failures === 0 ? '都通过' : `红 ${failures} 遍`}`;
  return { ...first, duration: group.reduce((sum, outcome) => sum + outcome.duration, 0), note: first.note === '' ? counted : `${counted}：${first.note}` };
}

function viewingHints(name: string, surface: Surface | undefined, shard: Shard | null): string[] {
  const platform = ARTIFACT_PLATFORMS[process.platform] ?? '';
  const report = `e2e-${platform}${process.env['E2E_ARTIFACT'] ?? surface ?? name}-report${shard === null ? '' : `-${shard.current}`}`;
  const hints = [
    `看画面：下载本次运行的 artifact \`${report}\`，解压后双击 \`index.html\`，点进场景。${surface === undefined ? '每一步之后的画面在用例的附件里' : FRAME_PLACES[surface]}，按步骤编号排列。`,
  ];
  if (surface !== undefined && HAS_TRACE[surface]) {
    hints.push(`失败的用例另有 Playwright trace：在仓库里运行 \`pnpm --filter @moonshot-ai/e2e exec playwright show-report <解压的目录>\` 打开报告，点用例里的「View Trace」；双击打开的 \`index.html\` 看不了 trace。`);
  }
  return hints;
}

function coverageOf(result: ReportedResult): RebuildCoverage | undefined {
  const body = result.attachments?.find((attachment) => attachment.name === REBUILD_COVERAGE)?.body;
  return body === undefined ? undefined : (JSON.parse(body.toString('utf8')) as RebuildCoverage);
}

function section(name: string, view: ProjectView, repeated: readonly Outcome[], coverages: readonly RebuildCoverage[], shard: Shard | null): string[] {
  const outcomes = byCase(repeated).map(representative);
  const scenarios = outcomes.filter((outcome) => outcome.file.startsWith('scenarios/')).toSorted((left, right) => left.file.localeCompare(right.file));
  const selfTests = outcomes.filter((outcome) => outcome.file.startsWith('self-test/'));
  const failures = outcomes.filter(failed);
  const verdict = failures.length === 0 ? '用例全部通过' : `${failures.length} 条用例没通过`;
  const lines = [
    `### ${view.title}：${verdict}`,
    '',
    '| 场景 | 结果 | 耗时 | 说明 |',
    '|---|---|---|---|',
    ...scenarios.map((outcome) => `| ${cell(outcome.title)} | ${STATUS_WORDS[outcome.status]} | ${seconds(outcome.duration)} | ${cell(outcome.note)} |`),
    '',
    process.env['E2E_SCENARIOS_ONLY'] === '1' ? '驱动自测：这次没有跑，留给夜跑。' : `驱动自测：共 ${selfTests.length} 条，通过 ${selfTests.filter((outcome) => outcome.status === 'passed').length} 条，没通过 ${selfTests.filter(failed).length} 条，不适用 ${selfTests.filter((outcome) => outcome.status === 'skipped').length} 条。`,
  ];
  const brokenSelfTests = selfTests.filter(failed);
  if (brokenSelfTests.length > 0) {
    lines.push('', '没通过的自测：', ...brokenSelfTests.map((outcome) => `- \`${outcome.title}\`：${cell(outcome.note)}`));
  }
  const unitTests = outcomes.filter((outcome) => !scenarios.includes(outcome) && !selfTests.includes(outcome));
  if (unitTests.length > 0) {
    lines.push('', `驱动单测：共 ${unitTests.length} 条，通过 ${unitTests.filter((outcome) => outcome.status === 'passed').length} 条，没通过 ${unitTests.filter(failed).length} 条。`);
  }
  const brokenUnitTests = unitTests.filter(failed);
  if (brokenUnitTests.length > 0) {
    lines.push('', '没通过的驱动单测：', ...brokenUnitTests.map((outcome) => `- \`${outcome.file}\` \`${outcome.title}\`：${cell(outcome.note)}`));
  }
  if (shard === null && coverages.length > 0) lines.push('', ...rebuildCoverageLines(coverages));
  lines.push('', ...viewingHints(name, view.surface, shard), '');
  return lines;
}

export default class RunSummary {
  private readonly outcomes = new Map<string, Outcome>();
  private readonly coverages = new Map<string, ScenarioCoverage>();
  private readonly errors: string[] = [];
  private shard: Shard | null = null;
  private projects: readonly ReportedProject[] = [];
  private planned = 0;
  private readonly running = new Map<string, string>();

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: ReportedConfig, suite: ReportedSuite): void {
    this.planned = suite.allTests().length;
    this.shard = config.shard === null || config.shard.total === 1 ? null : config.shard;
    this.projects = config.projects;
  }

  onError(error: ReportedError): void {
    this.errors.push(headline(error));
  }

  onTestBegin(test: ReportedTest): void {
    this.running.set(testKey(test), test.title);
  }

  onTestEnd(test: ReportedTest, result: ReportedResult): void {
    const [, surface = '', path = ''] = test.titlePath();
    const file = path.replaceAll('\\', '/');
    const key = testKey(test);
    this.running.delete(key);
    const outcome = {
      surface, file, title: test.title, repeat: test.repeatEachIndex, status: result.status,
      duration: result.duration, note: noteOf(test, result),
      metrics: this.metricsOf(result, `${surface} ${file} › ${test.title}`),
      firstSend: file.startsWith('scenarios/') && result.status !== 'skipped' && test.repeatEachIndex === 0
        ? firstSendOf(result, surface, file, test.title) : undefined,
    };
    this.outcomes.set(key, outcome);
    const coverage = result.status === 'passed' && file.startsWith('scenarios/') ? coverageOf(result) : undefined;
    if (coverage !== undefined) this.coverages.set(test.titlePath().join('\u0000'), { surface, coverage });
  }

  private metricsOf(result: ReportedResult, place: string): Metric[] {
    const metrics: Metric[] = [];
    for (const attachment of result.attachments ?? []) {
      if (!attachment.name.startsWith(METRIC_PREFIX)) continue;
      try {
        if (attachment.body === undefined) throw new Error('it has no body; attach the JSON with `body`, not `path`');
        metrics.push(parseMetric(attachment.name, attachment.body.toString('utf8')));
      } catch (error) {
        this.errors.push(`指标附件 ${attachment.name}（${place}）读不了：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return metrics;
  }

  onEnd(run: ReportedRun): void {
    const outcomes = [...this.outcomes.values()];
    if (run.status === 'timedout') this.explainTimeout(run, outcomes);
    const views = new Map(this.projects.map((project) => [project.name, projectView(project.name, project)]));
    const view = (name: string): ProjectView => views.get(name) ?? projectView(name, undefined);
    const summary = process.env['GITHUB_STEP_SUMMARY'];
    if (summary !== undefined && summary !== '') appendFileSync(summary, this.summary(run, outcomes, view));
    const results = process.env['E2E_RESULTS_FILE'];
    if (results !== undefined && results !== '') writeFileSync(results, this.results(run, outcomes, view));
  }

  private explainTimeout(run: ReportedRun, outcomes: readonly Outcome[]): void {
    const others = this.errors.filter((error) => !SUITE_TIMEOUT.test(error));
    const cutShort = outcomes.filter((outcome) => outcome.status === 'interrupted');
    const running = [...cutShort.map((outcome) => outcome.title), ...this.running.values()];
    const finished = outcomes.length - cutShort.length;
    const listed = running.slice(0, MOST_RUNNING).join('、');
    const stuck = running.length === 0 ? '' : `，停下时正在跑：${listed}${running.length > MOST_RUNNING ? ` 等 ${running.length} 条` : ''}`;
    const unstarted = this.planned - finished - running.length;
    this.errors.splice(0, this.errors.length, `跑了 ${(run.duration / 60_000).toFixed(1)} 分钟还没跑完，被整体时限停下：共 ${this.planned} 条，跑完 ${finished} 条，${unstarted} 条没开始${stuck}`, ...others);
  }

  private results(run: ReportedRun, outcomes: readonly Outcome[], view: (name: string) => ProjectView): string {
    const repeatEach = Math.max(1, ...this.projects.map((project) => project.repeatEach));
    const failures = byCase(outcomes).flatMap((group): FailedCase[] => {
      const first = group.find(failed);
      if (first === undefined) return [];
      const failure = { project: view(first.surface).title, projectName: first.surface, file: first.file, title: first.title, status: first.status, note: first.note };
      return [group.length > 1 ? { ...failure, repeats: repeatsOf(group) } : failure];
    });
    const file: ResultsFile = {
      schema: 2,
      ...(process.env['E2E_PROGRESS_SOURCE'] && {
        runId: process.env['GITHUB_RUN_ID'],
        attempt: Number(process.env['GITHUB_RUN_ATTEMPT']),
        shardSource: process.env['E2E_PROGRESS_SOURCE'],
      }),
      commit: process.env['E2E_COMMIT'] ?? process.env['GITHUB_SHA'] ?? null,
      platform: process.platform,
      shard: this.shard,
      repeatEach,
      status: run.status,
      environment: environment(),
      errors: [...new Set(this.errors)],
      failures,
      cases: outcomes.map(caseRecord),
    };
    return `${JSON.stringify(file)}\n`;
  }

  private summary(run: ReportedRun, outcomes: readonly Outcome[], view: (name: string) => ProjectView): string {
    const order = this.projects.map((project) => project.name);
    const rank = (name: string): number => (order.includes(name) ? order.indexOf(name) : order.length);
    const surfaces = [...new Set(outcomes.map((outcome) => outcome.surface))].toSorted((left, right) => rank(left) - rank(right));
    const part = this.shard === null ? '' : `第 ${this.shard.current}/${this.shard.total} 片，`;
    const lines = [`## 新 E2E：${RUN_WORDS[run.status]}（${part}用时 ${seconds(run.duration)}）`, ''];
    if (this.errors.length > 0) {
      lines.push('不属于任何用例的错误（例如加载场景文件时出错），这时下面的表可能不全：', '', ...[...new Set(this.errors)].map((error) => `- ${cell(error)}`), '');
    }
    const coverages = [...this.coverages.values()];
    lines.push(
      ...surfaces.flatMap((name) =>
        section(
          name,
          view(name),
          outcomes.filter((outcome) => outcome.surface === name),
          coverages.filter((coverage) => coverage.surface === name).map(({ coverage }) => coverage),
          this.shard,
        ),
      ),
    );
    return `${lines.join('\n')}\n`;
  }
}
