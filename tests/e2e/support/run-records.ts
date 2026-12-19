import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { METRIC_PREFIX, parseMetric, type Metric } from './metrics';
import { DEFINED_AT, RECORD_DATA, type RecordData } from './record-data';
import { WINDOWS_CLEANUP, type DesktopCleanup } from './windows-desktop';
import { PRODUCT_LOG, REPLAY_TYPES } from './replay';
import {
  buildRecord,
  caseId,
  caseRows,
  recordProblems,
  renderMarkdown,
  type AttemptStatus,
  type CaseRow,
  type LogText,
  type MediaFile,
  type RecordCase,
  type RecordRun,
  type ReportedAttachment,
  type ReportedError,
  type ReportedLocation,
  type ReportedStep,
  type ReplayText,
} from './run-record';
import { SURFACES, type Surface } from './verbs';

interface ReportedTest {
  readonly title: string;
  readonly location: ReportedLocation;
  readonly annotations: readonly { readonly type: string; readonly description?: string }[];
  readonly repeatEachIndex: number;
  titlePath(): string[];
}

interface ReportedResult {
  readonly status: AttemptStatus;
  readonly duration: number;
  readonly retry: number;
  readonly workerIndex: number;
  readonly startTime: Date;
  readonly errors: readonly ReportedError[];
  readonly attachments: readonly ReportedAttachment[];
  readonly steps: readonly ReportedStep[];
}

interface ReportedProject {
  readonly name: string;
  readonly use: { readonly surface?: unknown; readonly variant?: unknown };
}

interface ReportedConfig {
  readonly configFile?: string;
  readonly rootDir: string;
  readonly shard: { readonly current: number; readonly total: number } | null;
  readonly projects: readonly ReportedProject[];
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'text/plain': 'txt',
  'application/json': 'json',
  [REPLAY_TYPES.trace]: 'zip',
  [REPLAY_TYPES.cast]: 'cast',
  [REPLAY_TYPES.wire]: 'jsonl',
  [REPLAY_TYPES.video]: 'webm',
};
const RECORDING_TYPES: ReadonlySet<string> = new Set(Object.values(REPLAY_TYPES));
const MARKED_TYPES: ReadonlySet<string> = new Set([REPLAY_TYPES.cast, REPLAY_TYPES.wire]);
const PULL_REF = /^refs\/pull\/(\d+)\//;
const FRAME = /\.(?:png|txt)$/;

function bytesOf(attachment: ReportedAttachment): Buffer | undefined {
  return attachment.body ?? (attachment.path !== undefined && existsSync(attachment.path) && statSync(attachment.path).isFile() ? readFileSync(attachment.path) : undefined);
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function lineOf(test: ReportedTest): number {
  const defined = test.annotations.find((annotation) => annotation.type === DEFINED_AT)?.description;
  const line = defined === undefined ? undefined : Number(defined.slice(defined.lastIndexOf(':') + 1));
  return line !== undefined && Number.isInteger(line) ? line : test.location.line;
}

function isRecording(attachment: ReportedAttachment): boolean {
  return RECORDING_TYPES.has(attachment.contentType) || attachment.name.startsWith(PRODUCT_LOG);
}

function recordingStarts(data: RecordData | undefined, startTime: Date): Map<string, number[]> {
  const starts = new Map<string, number[]>();
  for (const { name, startedAt } of data?.recordings ?? []) {
    const queue = starts.get(name) ?? [];
    queue.push(Math.round(data === undefined ? 0 : data.timeOrigin + startedAt - startTime.getTime()));
    starts.set(name, queue);
  }
  return starts;
}

function isSurface(value: unknown): value is Surface {
  return (SURFACES as readonly unknown[]).includes(value);
}

function environmentRun(shard: ReportedConfig['shard']): RecordRun {
  const attempt = Number(process.env['GITHUB_RUN_ATTEMPT']);
  const pr = PULL_REF.exec(process.env['GITHUB_REF'] ?? '')?.[1];
  return {
    commit: process.env['E2E_COMMIT'] ?? process.env['GITHUB_SHA'] ?? null,
    runId: process.env['GITHUB_RUN_ID'] ?? null,
    runAttempt: Number.isInteger(attempt) && attempt > 0 ? attempt : null,
    event: process.env['GITHUB_EVENT_NAME'] ?? 'local',
    pr: pr === undefined ? null : Number(pr),
    job: process.env['GITHUB_JOB'] ?? null,
    shard: shard === null || shard.total === 1 ? null : `${shard.current}/${shard.total}`,
    rerun: process.env['E2E_RERUN'] === '1',
  };
}

export default class RunRecords {
  private directory = '';
  private testsRoot = '';
  private run: RecordRun = environmentRun(null);
  private projects = new Map<string, ReportedProject>();
  private readonly rows = new Map<string, ReadonlyMap<string, CaseRow>>();
  private readonly problems: string[] = [];
  private written = 0;
  private readonly stepClocks = new WeakMap<ReportedStep, { started: number; elapsedMs?: number }>();

  constructor(private readonly options: { readonly directory?: string; readonly diagnostic?: (message: string) => void } = {}) {}

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: ReportedConfig): void {
    this.testsRoot = config.configFile === undefined ? config.rootDir : dirname(config.configFile);
    const configured = this.options.directory ?? process.env['E2E_RECORDS_DIR'];
    this.directory = configured === undefined || configured === '' ? join(this.testsRoot, 'run-records') : configured;
    this.run = environmentRun(config.shard);
    this.projects = new Map(config.projects.map((project) => [project.name, project]));
  }

  onStepBegin(_test: ReportedTest, _result: ReportedResult, step: ReportedStep): void {
    if (step.category === 'test.step' || step.category === 'expect') {
      this.stepClocks.set(step, { started: performance.now() });
    }
  }

  onStepEnd(_test: ReportedTest, _result: ReportedResult, step: ReportedStep): void {
    const clock = this.stepClocks.get(step);
    if (clock) clock.elapsedMs = performance.now() - clock.started;
  }

  onTestEnd(test: ReportedTest, result: ReportedResult): void {
    if (result.status === 'skipped') return;
    const [, project = '', path = ''] = test.titlePath();
    const file = path.replaceAll('\\', '/');
    const earlier = this.problems.length;
    try {
      this.write(test, result, project, file);
    } catch (error) {
      this.problems.push(`${project} ${file} › ${test.title}: the run record could not be written: ${error instanceof Error ? error.message : String(error)}`);
    }
    const found = this.problems.slice(earlier);
    if (found.length > 0) throw new Error(`run record problems: ${found.join('; ')}`);
  }

  onEnd(): { status: 'failed' } | undefined {
    if (this.problems.length === 0) return undefined;
    const message = `✗ run records: ${this.problems.length} problem(s); ${this.written} record(s) written to ${this.directory}\n`;
    if (this.options.diagnostic) this.options.diagnostic(message);
    else process.stderr.write(message);
    return { status: 'failed' };
  }

  private write(test: ReportedTest, result: ReportedResult, project: string, file: string): void {
    const id = caseId(file, test.title);
    const recordProblemsSeen: string[] = [];
    const data = this.recordData(result, recordProblemsSeen);
    const { media, replays, logs } = this.attachmentsOf(result, data);
    const record = buildRecord({
      case: this.caseOf(test, project, file, id),
      run: this.run,
      attempt: { retry: result.retry, repeat: test.repeatEachIndex, status: result.status, startedAt: result.startTime.toISOString(), durationMs: Math.round(result.duration), worker: result.workerIndex },
      startTime: result.startTime,
      steps: result.steps,
      elapsedMsOf: (step) => this.stepClocks.get(step)?.elapsedMs,
      errors: result.errors,
      data,
      media,
      replays,
      logs,
      metrics: this.metricsOf(result, recordProblemsSeen),
      problems: recordProblemsSeen,
      fileOf: (attachment) => this.frameOf(attachment),
    });
    const invalid = recordProblems(record);
    for (const problem of [...record.problems, ...invalid]) this.problems.push(`${project} ${id}: ${problem}`);
    const name = `${createHash('sha256').update(`${project}\u0000${id}`).digest('hex').slice(0, 16)}-${test.repeatEachIndex}-${result.retry}${this.run.rerun ? '-rerun' : ''}`;
    const target = join(this.directory, 'records', project);
    mkdirSync(target, { recursive: true });
    const final = invalid.length === 0 ? record : { ...record, problems: [...record.problems, ...invalid] };
    writeFileSync(join(target, `${name}.json`), `${JSON.stringify(final)}\n`);
    writeFileSync(join(target, `${name}.md`), renderMarkdown(final));
    this.written += 1;
  }

  private caseOf(test: ReportedTest, project: string, file: string, id: string): RecordCase {
    const use = this.projects.get(project)?.use;
    const row = file.startsWith('scenarios/') ? this.rowOf(file) : undefined;
    return {
      id,
      file,
      line: lineOf(test),
      title: test.title,
      intent: row?.intent ?? null,
      source: row?.source ?? null,
      notes: row?.notes ?? null,
      project,
      surface: isSurface(use?.surface) ? use.surface : null,
      variant: typeof use?.variant === 'string' ? use.variant : null,
      platform: process.platform,
    };
  }

  private rowOf(file: string): CaseRow | undefined {
    const folder = dirname(file);
    let rows = this.rows.get(folder);
    if (rows === undefined) {
      const readme = join(this.testsRoot, folder, 'README.md');
      rows = existsSync(readme) ? caseRows(readFileSync(readme, 'utf8')) : new Map();
      this.rows.set(folder, rows);
    }
    return rows.get(basename(file, '.spec.ts'));
  }

  private recordData(result: ReportedResult, problems: string[]): RecordData | undefined {
    const body = result.attachments.find((attachment) => attachment.name === RECORD_DATA)?.body;
    if (body === undefined) return undefined;
    try {
      const data = JSON.parse(body.toString('utf8')) as RecordData;
      const cleanup = result.attachments.find(attachment => attachment.name === WINDOWS_CLEANUP)?.body;
      if (data.expectsDesktopCleanup && !cleanup) problems.push('Windows Desktop cleanup evidence is missing');
      return cleanup ? { ...data, desktopCleanup: JSON.parse(cleanup.toString('utf8')) as DesktopCleanup } : data;
    } catch (error) {
      problems.push(`the record data attachment is not JSON: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  private metricsOf(result: ReportedResult, problems: string[]): Metric[] {
    return result.attachments.flatMap((attachment) => {
      if (!attachment.name.startsWith(METRIC_PREFIX) || attachment.body === undefined) return [];
      try {
        return [parseMetric(attachment.name, attachment.body.toString('utf8'))];
      } catch (error) {
        problems.push(`metric ${attachment.name}: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      }
    });
  }

  private attachmentsOf(result: ReportedResult, data: RecordData | undefined): { media: MediaFile[]; replays: ReplayText[]; logs: LogText[] } {
    const starts = recordingStarts(data, result.startTime);
    const media: MediaFile[] = [];
    const replays: ReplayText[] = [];
    const logs: LogText[] = [];
    for (const attachment of result.attachments) {
      if (attachment.name === RECORD_DATA || attachment.name.startsWith(METRIC_PREFIX) || FRAME.test(attachment.name)) continue;
      const bytes = bytesOf(attachment);
      if (bytes === undefined) continue;
      const file: MediaFile = { name: attachment.name, contentType: attachment.contentType, sha256: sha256(bytes), bytes: bytes.byteLength };
      const startMs = starts.get(attachment.name)?.shift();
      const stored = isRecording(attachment) ? this.store('recordings', file, bytes) : undefined;
      media.push({ ...file, ...(startMs === undefined ? {} : { startMs }), ...(stored === undefined ? {} : { file: stored }) });
      if (MARKED_TYPES.has(attachment.contentType)) replays.push({ name: attachment.name, contentType: attachment.contentType, text: bytes.toString('utf8') });
      if (attachment.name.startsWith(PRODUCT_LOG)) logs.push({ name: attachment.name, sha256: file.sha256, text: bytes.toString('utf8') });
    }
    return { media, replays, logs };
  }

  private store(folder: string, file: MediaFile, bytes: Buffer): string {
    const stored = `${folder}/${file.sha256}.${EXTENSIONS[file.contentType] ?? 'bin'}`;
    const target = join(this.directory, stored);
    if (!existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    return stored;
  }

  private frameOf(attachment: ReportedAttachment): MediaFile | undefined {
    const bytes = bytesOf(attachment);
    if (bytes === undefined) return undefined;
    const file: MediaFile = { name: attachment.name, contentType: attachment.contentType, sha256: sha256(bytes), bytes: bytes.byteLength };
    if (attachment.body !== undefined) this.store('frames', file, attachment.body);
    return file;
  }
}
