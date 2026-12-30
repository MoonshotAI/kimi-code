import { createHash } from 'node:crypto';

import type { DesktopCleanup } from './windows-desktop';
import type { Metric } from './metrics';
import { evidenceText, failureEvidence, type FailureEvidence } from './failure-evidence';
import { CLOSING_TITLE, type DiskChange, type RecordData, type ReplySummary, type SelfTestTarget } from './record-data';
import { logExcerpt, logTimeline, markerProblems, replayMarkers, SECOND_TERMINAL_CAST, type LogLine, type LogSpan } from './replay';
import { SECOND_TERMINAL_VERBS, VERB_NAMES } from './verbs';

export const RECORD_SCHEMA = 1;

export type AttemptStatus = 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';

export interface ReportedLocation {
  readonly file: string;
  readonly line: number;
}

export interface ReportedError {
  readonly message?: string;
  readonly stack?: string;
}

export interface ReportedAttachment {
  readonly name: string;
  readonly contentType: string;
  readonly path?: string;
  readonly body?: Buffer;
}

export interface ReportedStep {
  readonly title: string;
  readonly category: string;
  readonly startTime: Date;
  readonly duration: number;
  readonly error?: ReportedError;
  readonly location?: ReportedLocation;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly attachments: readonly ReportedAttachment[];
  readonly steps: readonly ReportedStep[];
}

export interface CaseRow {
  readonly intent: string;
  readonly source: string | null;
  readonly notes: string | null;
}

export interface RecordCase {
  readonly selfTest?: SelfTestTarget;
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly title: string;
  readonly intent: string | null;
  readonly source: string | null;
  readonly notes: string | null;
  readonly project: string;
  readonly surface: string | null;
  readonly variant: string | null;
  readonly platform: string;
}

export interface RecordRun {
  readonly commit: string | null;
  readonly runId: string | null;
  readonly runAttempt: number | null;
  readonly event: string;
  readonly pr: number | null;
  readonly job: string | null;
  readonly shard: string | null;
  readonly rerun: boolean;
}

export interface RecordAttempt {
  readonly retry: number;
  readonly repeat: number;
  readonly status: AttemptStatus;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly worker: number;
}

export interface MediaFile {
  readonly name: string;
  readonly contentType: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly startMs?: number;
  readonly file?: string;
}

export interface RecordLog {
  readonly name: string;
  readonly sha256: string;
  readonly lines: number;
  readonly timed: number;
  readonly steps: readonly LogSpan[];
}

export interface LogText {
  readonly name: string;
  readonly sha256: string;
  readonly text: string;
}

export interface ReplayText {
  readonly name: string;
  readonly contentType: string;
  readonly text: string;
}

export interface RecordStep {
  readonly index: number;
  readonly callId?: string;
  readonly title: string;
  readonly action: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly status: 'passed' | 'failed';
  readonly interrupted?: true;
  readonly wallDurationMs?: number;
  readonly location: string | null;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly requests?: readonly number[];
  readonly frame?: MediaFile;
  readonly error?: string;
}

export interface RecordRequest {
  readonly index: number;
  readonly lane: string;
  readonly laneIndex: number;
  readonly state: string;
  readonly receivedMs: number;
  readonly replyStartedMs: number | null;
  readonly settledMs: number | null;
  readonly messages: number;
  readonly bytes: number;
  readonly tools: number;
  readonly lastUserText: string;
  readonly reply: ReplySummary | null;
}

export interface RecordFailure {
  readonly hold?: {
    readonly name: string;
    readonly beforeUnit?: number;
    readonly requestIndex?: number;
    readonly timeoutMs: number;
    readonly waitStartedMs: number;
    readonly timedOutMs: number;
    readonly reachedMs?: number;
    readonly teardownStartedMs: number;
    readonly observedMs: number;
  };
  readonly step: number | null;
  readonly message: string;
  readonly expected: string | null;
  readonly actual: string | null;
  readonly stack: string | null;
  readonly frame: MediaFile | null;
  readonly log: readonly string[];
}

type CleanupSample = DesktopCleanup['samples'][number] & { readonly driverStep?: number };
type CleanupRecord = Omit<DesktopCleanup, 'samples'> & { readonly samples: readonly CleanupSample[] };

export interface RunRecord {
  readonly firstSend?: RecordData['firstSend'];
  readonly schema: typeof RECORD_SCHEMA;
  readonly diagnosis?: FailureEvidence;
  readonly tuiApproval?: { readonly step: number; readonly firstFrame: number; readonly inLastFrame: boolean };
  readonly calls?: RecordData['calls'];
  readonly checks?: RecordData['checks'];
  readonly cleanupError?: 'home' | 'services';
  readonly case: RecordCase;
  readonly run: RecordRun;
  readonly attempt: RecordAttempt;
  readonly steps: readonly RecordStep[];
  readonly model: readonly RecordRequest[];
  readonly setup: Readonly<Record<string, unknown>> | null;
  readonly disk: readonly DiskChange[] | null;
  readonly desktopShutdown?: RecordData['desktopShutdown'];
  readonly desktopCommands?: number;
  readonly desktopCleanup?: CleanupRecord;
  readonly closing: { readonly ran: boolean; readonly problems: readonly string[] } | null;
  readonly failure: RecordFailure | null;
  readonly media: readonly MediaFile[];
  readonly logs: readonly RecordLog[];
  readonly metrics: readonly Metric[];
  readonly problems: readonly string[];
}

export interface RecordInput {
  readonly cleanupError?: RunRecord['cleanupError'];
  readonly case: RecordCase;
  readonly run: RecordRun;
  readonly attempt: RecordAttempt;
  readonly startTime: Date;
  readonly steps: readonly ReportedStep[];
  readonly elapsedMsOf?: (step: ReportedStep) => number | undefined;
  readonly errors: readonly ReportedError[];
  readonly data: RecordData | undefined;
  readonly media: readonly MediaFile[];
  readonly replays: readonly ReplayText[];
  readonly logs: readonly LogText[];
  readonly metrics: readonly Metric[];
  readonly problems: readonly string[];
  readonly fileOf: (attachment: ReportedAttachment) => MediaFile | undefined;
}

const ANSI = /\u001b\[[0-9;]*m/g;
const MAIN_CATEGORIES: ReadonlySet<string> = new Set(['test.step', 'expect']);
const FAILED: ReadonlySet<AttemptStatus> = new Set(['failed', 'timedOut', 'interrupted']);
const FRAME = /\.(?:png|txt)$/;
const FAILURE_FRAME = /失败时的画面\.(?:png|txt)$/;
const EXPECTED = /^\s*Expected(?:[\w ]*)?: (.*)$/m;
const RECEIVED = /^\s*Received(?:[\w ]*)?: (.*)$/m;
const SETTLED: ReadonlySet<string> = new Set(['finished', 'aborted', 'cut', 'failed']);
const PLAYING: ReadonlySet<string> = new Set(['streaming', 'held']);
const CASES_HEADING = '## 用例';
const LONGEST_MESSAGE = 4000;
const ACTIONS: ReadonlySet<string> = new Set(VERB_NAMES);
const SECOND_TERMINAL_ACTIONS: ReadonlySet<string> = new Set(SECOND_TERMINAL_VERBS.map((verb) => `secondTerminal.${verb}`));
const SCENARIO_NAME = /^`([a-z0-9][a-z0-9-]*)`$/;

export function plain(text: string): string {
  return text.replaceAll(ANSI, '');
}

export function caseId(file: string, title: string): string {
  return `${file.startsWith('scenarios/') ? file.slice('scenarios/'.length) : file} › ${title}`;
}

export function recordStem(project: string, id: string, repeat: number, retry: number, rerun: boolean): string {
  const hash = createHash('sha256').update(`${project}\u0000${id}`).digest('hex').slice(0, 16);
  return `${hash}-${repeat}-${retry}${rerun ? '-rerun' : ''}`;
}

function cellsOf(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

export function caseRows(readme: string): ReadonlyMap<string, CaseRow> {
  const lines = readme.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === CASES_HEADING);
  if (start === -1) return new Map();
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  const table = lines.slice(start + 1, end === -1 ? undefined : end).filter((line) => line.trim().startsWith('|'));
  const [header, , ...rows] = table;
  if (header === undefined) return new Map();
  const columns = cellsOf(header);
  const column = (name: string): number => columns.indexOf(name);
  const read = (cells: readonly string[], name: string): string | null => {
    const at = column(name);
    const value = at === -1 ? undefined : cells[at];
    return value === undefined || value === '' ? null : value;
  };
  const found = new Map<string, CaseRow>();
  for (const row of rows) {
    const cells = cellsOf(row);
    const name = SCENARIO_NAME.exec(cells[0] ?? '')?.[1];
    const intent = read(cells, '保障什么');
    if (name === undefined || intent === null) continue;
    found.set(name, { intent, source: read(cells, '来源'), notes: read(cells, '改动须知') });
  }
  return found;
}

function attachmentsUnder(step: ReportedStep): ReportedAttachment[] {
  return [...step.attachments, ...step.steps.flatMap(attachmentsUnder)];
}

function mainSteps(steps: readonly ReportedStep[]): ReportedStep[] {
  return steps.flatMap((step) => {
    if (step.category === 'hook' || step.category === 'fixture') return mainSteps(step.steps).filter((inner) => inner.title === CLOSING_TITLE);
    return MAIN_CATEGORIES.has(step.category) ? [step] : [];
  });
}

function relativePath(file: string): string {
  const normalized = file.replaceAll('\\', '/');
  const at = normalized.lastIndexOf('/tests/e2e/');
  return at === -1 ? normalized : normalized.slice(at + '/tests/e2e/'.length);
}

function actionOf(step: ReportedStep): string {
  const action = step.params?.['action'];
  if (typeof action === 'string') return action;
  return step.category === 'expect' ? 'expect' : 'step';
}

function paramsOf(step: ReportedStep): Readonly<Record<string, unknown>> | undefined {
  if (step.params === undefined) return undefined;
  const rest = Object.fromEntries(Object.entries(step.params).filter(([key]) => key !== 'action' && key !== 'step'));
  return Object.keys(rest).length === 0 ? undefined : rest;
}

function firstLine(error: ReportedError | undefined): string | undefined {
  if (error?.message === undefined) return undefined;
  return plain(error.message).trim();
}

function requestsOf(step: ReportedStep, data: RecordData | undefined): number[] | undefined {
  const number = step.params?.['step'];
  if (typeof number !== 'string' || data === undefined) return undefined;
  const span = data.steps.find((each) => each.step === number);
  if (span === undefined || span.after <= span.before) return undefined;
  return Array.from({ length: span.after - span.before }, (_, offset) => span.before + offset);
}

function since(start: number): (at: number | null) => number | null {
  return (at) => (at === null ? null : Math.round(at - start));
}

function modelOf(data: RecordData | undefined, startTime: Date): RecordRequest[] {
  if (data === undefined) return [];
  const relative = since(startTime.getTime() - data.timeOrigin);
  return data.requests.map((request) => ({
    index: request.index,
    lane: request.lane,
    laneIndex: request.laneIndex,
    state: request.state,
    receivedMs: relative(request.receivedAt) ?? 0,
    replyStartedMs: relative(request.replyStartedAt),
    settledMs: relative(request.settledAt),
    messages: request.messages,
    bytes: request.bytes,
    tools: request.tools,
    lastUserText: request.lastUserText,
    reply: request.reply,
  }));
}

function timedOutHold(input: RecordInput): RecordFailure['hold'] {
  const { data } = input;
  if (!data?.holdTimeout || input.attempt.status !== 'failed' || input.errors.length !== 1) return undefined;
  const hold = data.holdTimeout;
  const start = input.startTime.getTime() - data.timeOrigin;
  const ms = (at: number) => Math.round(at - start);
  return {
    name: hold.name, beforeUnit: hold.beforeUnit, requestIndex: hold.requestIndex, timeoutMs: hold.timeoutMs,
    waitStartedMs: ms(hold.waitStartedAt), timedOutMs: ms(hold.timedOutAt),
    reachedMs: hold.reachedAt === undefined ? undefined : ms(hold.reachedAt),
    teardownStartedMs: ms(hold.teardownStartedAt), observedMs: ms(hold.observedAt),
  };
}

function failureOf(input: RecordInput, steps: readonly RecordStep[], frame: MediaFile | null, logs: readonly { readonly name: string; readonly entries: readonly LogLine[] }[]): RecordFailure | null {
  if (!FAILED.has(input.attempt.status)) return null;
  const error = input.errors[0];
  const message = plain(error?.message ?? '').trim();
  const failedSteps = steps.filter((step) => step.status === 'failed');
  const cleanup = input.data?.desktopCleanup;
  const lateFailure = cleanup?.home === 'failed' || (cleanup?.home === 'removed' && cleanup.pending.length > 0);
  const failed = lateFailure ? undefined : failedSteps.find((step) => step.error === message) ?? failedSteps.at(-1);
  return {
    step: failed?.index ?? null,
    hold: !failed && !lateFailure ? timedOutHold(input) : undefined,
    message,
    expected: EXPECTED.exec(message)?.[1]?.trim() ?? null,
    actual: RECEIVED.exec(message)?.[1]?.trim() ?? null,
    stack: error?.stack === undefined ? null : plain(error.stack),
    frame,
    log: logExcerpt(logs, failed?.endMs ?? input.attempt.durationMs),
  };
}

function actionTitles(steps: readonly ReportedStep[], actions: ReadonlySet<string>): string[] {
  return steps.flatMap((step) => {
    const action = step.params?.['action'];
    const own = step.category === 'test.step' && typeof action === 'string' && actions.has(action) ? [step.title] : [];
    return [...own, ...actionTitles(step.steps, actions)];
  });
}

function replayProblems(replays: readonly ReplayText[], steps: readonly ReportedStep[], actions: ReadonlySet<string>): string[] {
  if (replays.length === 0) return [];
  const markers: string[] = [];
  for (const replay of replays) {
    try {
      markers.push(...(replayMarkers(replay.contentType, replay.text) ?? []));
    } catch (error) {
      return [`the replay ${replay.name} could not be read: ${error instanceof Error ? error.message : String(error)}`];
    }
  }
  return markerProblems(actionTitles(steps, actions), markers);
}

function indexCleanup(data: DesktopCleanup, reported: readonly ReportedStep[]): CleanupRecord {
  const samples = data.samples.map(({ step: driverStep, ...sample }) => {
    if (driverStep === undefined) return sample;
    const id = String(driverStep).padStart(2, '0');
    const index = reported.findIndex(step => step.params?.['step'] === id);
    return { ...sample, driverStep, ...(index < 0 ? {} : { step: index + 1 }) };
  });
  return { ...data, samples };
}

export function buildRecord(input: RecordInput): RunRecord {
  const start = input.startTime.getTime();
  let failureFrame: MediaFile | null = null;
  const reported = mainSteps(input.steps);
  const steps = reported.map((step, offset): RecordStep => {
    const frames = attachmentsUnder(step).filter((attachment) => FRAME.test(attachment.name));
    const frame = frames.find((attachment) => !FAILURE_FRAME.test(attachment.name));
    const shown = frame === undefined ? undefined : input.fileOf(frame);
    const error = firstLine(step.error);
    const params = paramsOf(step);
    const requests = requestsOf(step, input.data);
    const startMs = Math.round(step.startTime.getTime() - start);
    const elapsed = step.duration < 0 && Number.isSafeInteger(step.duration) ? input.elapsedMsOf?.(step) : undefined;
    const recovered = elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0;
    const interrupted = step.duration === -1 && !recovered && FAILED.has(input.attempt.status);
    const next = reported[offset + 1]?.startTime.getTime();
    const endMs = interrupted
      ? Math.max(startMs, next === undefined ? input.attempt.durationMs : Math.round(next - start))
      : startMs + Math.round(recovered ? elapsed : step.duration);
    return {
      index: offset + 1,
      ...(input.data?.calls && typeof step.params?.['step'] === 'string' ? { callId: step.params['step'] } : {}),
      title: step.title,
      action: actionOf(step),
      startMs,
      endMs,
      status: error === undefined && !interrupted ? 'passed' : 'failed',
      location: step.location === undefined ? null : `${relativePath(step.location.file)}:${step.location.line}`,
      ...(params === undefined ? {} : { params }),
      ...(requests === undefined ? {} : { requests }),
      ...(shown === undefined ? {} : { frame: shown }),
      ...(error === undefined ? {} : { error }),
      ...(interrupted ? { interrupted: true } : {}),
      ...(recovered ? { wallDurationMs: step.duration } : {}),
    };
  });
  for (const attachment of input.steps.flatMap(attachmentsUnder)) {
    if (FAILURE_FRAME.test(attachment.name)) failureFrame = input.fileOf(attachment) ?? failureFrame;
  }
  const { data } = input;
  const timelines = input.logs.map((log) => ({ ...log, ...logTimeline(log.text, start, steps) }));
  return {
    schema: RECORD_SCHEMA,
    case: input.case,
    run: input.run,
    attempt: input.attempt,
    steps,
    ...(data?.firstSend ? { firstSend: data.firstSend } : {}),
    ...(data?.calls ? { calls: data.calls } : {}),
    ...(data?.checks?.length ? { checks: data.checks } : {}),
    ...(input.cleanupError ? { cleanupError: input.cleanupError } : {}),
    model: modelOf(data, input.startTime),
    setup: data?.setup ?? null,
    disk: data?.disk ?? null,
    closing: data?.closing ?? null,
    ...(data?.desktopShutdown ? { desktopShutdown: data.desktopShutdown } : {}),
    ...(data?.desktopCommands ? { desktopCommands: data.desktopCommands } : {}),
    ...(data?.desktopCleanup ? { desktopCleanup: indexCleanup(data.desktopCleanup, reported) } : {}),
    failure: failureOf(input, steps, failureFrame, timelines),
    media: input.media,
    logs: timelines.map(({ name, sha256, lines, timed, steps: spans }) => ({ name, sha256, lines, timed, steps: spans })),
    metrics: input.metrics,
    problems: [
      ...input.problems,
      ...(data === undefined && input.case.file.startsWith('scenarios/') ? ['the scenario attached no record data, so the model requests, setup and disk changes are missing'] : []),
      ...replayProblems(input.replays.filter((replay) => replay.name !== SECOND_TERMINAL_CAST), input.steps, ACTIONS),
      ...replayProblems(input.replays.filter((replay) => replay.name === SECOND_TERMINAL_CAST), input.steps, SECOND_TERMINAL_ACTIONS),
    ],
  };
}

export function recordProblems(record: RunRecord): string[] {
  const problems: string[] = [];
  for (const request of record.model) {
    if (SETTLED.has(request.state) && request.settledMs === null) problems.push(`model request #${request.index} is ${request.state} but has no settled time`);
    if (PLAYING.has(request.state) && request.replyStartedMs === null) problems.push(`model request #${request.index} is ${request.state} but has no reply start time`);
    if (request.settledMs !== null && request.settledMs < request.receivedMs) problems.push(`model request #${request.index} settled before it arrived`);
  }
  for (const step of record.steps) {
    if (!Number.isFinite(step.startMs) || !Number.isFinite(step.endMs)) problems.push(`step ${step.index} has invalid timing`);
    if (step.endMs < step.startMs) problems.push(`step ${step.index} ends before it starts`);
  }
  if (record.attempt.status === 'passed') {
    const commands = record.desktopCommands;
    if (commands !== undefined && commands !== record.desktopShutdown?.flatMap(item => item.background ?? []).length) {
      problems.push('Desktop background exit evidence is missing or duplicated');
    }
    if (record.desktopCleanup) {
      for (const sample of record.desktopCleanup.samples) {
        if (sample.driverStep !== undefined && sample.step === undefined) problems.push(`Desktop action ${sample.driverStep} has no report step`);
      }
      if (record.desktopCleanup.home !== 'removed') problems.push('Windows Desktop did not remove the test home');
      if (record.desktopCleanup.pending.length || record.desktopShutdown?.some(item => item.context === 'pending')) {
        problems.push('Windows Desktop left a Playwright close pending');
      }
    }
    for (const shutdown of record.desktopShutdown ?? []) {
      if (shutdown.exitCode !== 0 || shutdown.exitMs === null) problems.push(`Desktop launch ${shutdown.launch} has no clean exit`);
      if (shutdown.context === 'rejected') problems.push(`Desktop launch ${shutdown.launch} reported a rejected close`);
      if (shutdown.context === 'pending' && shutdown.pipesReleasedMs === null) problems.push(`Desktop launch ${shutdown.launch} has no verified close or pipe release`);
      for (const command of shutdown.background ?? []) {
        const { pid, started, releasedAfterExitMs: released, verifiedAfterExitMs: verified } = command;
        if (shutdown.context !== 'fulfilled' || shutdown.pipesReleasedMs !== null ||
          !pid || !Number.isSafeInteger(pid) || pid < 1 || !started || started === '0' ||
          command.exitCode !== 0 || released === null || verified === null ||
          !Number.isFinite(released) || !Number.isFinite(verified) || released < 0 || verified < released) {
          problems.push(`Desktop launch ${shutdown.launch} has an unverified background exit`);
        }
      }
    }
  }
  if (FAILED.has(record.attempt.status) && record.failure === null) problems.push('the attempt failed but the record has no failure');
  if (record.failure?.step !== null && record.failure !== null && !record.steps.some((step) => step.index === record.failure?.step)) {
    problems.push(`the failure names step ${record.failure.step}, which the record does not have`);
  }
  return problems;
}

const STATUS_WORDS: Readonly<Record<AttemptStatus, string>> = { passed: '通过', failed: '失败', timedOut: '超时', skipped: '跳过', interrupted: '中断' };
const DISK_WORDS: Readonly<Record<DiskChange['kind'], string>> = { added: '新建', changed: '修改', removed: '删除' };

function cell(text: string): string {
  return text.replaceAll('|', String.raw`\|`).replaceAll(/\s+/g, ' ').trim();
}

function seconds(milliseconds: number): string {
  return `${(milliseconds / 1000).toFixed(1)} 秒`;
}

function replyWords(reply: ReplySummary | null): string {
  if (reply === null) return '（没有剧本）';
  if (reply.error !== undefined) return `报错 ${reply.error}`;
  const calls = (reply.calls ?? []).map((call) => `调用 ${call.name} ${call.args}`);
  return [reply.text === undefined ? '' : `「${reply.text}」`, ...calls].filter((part) => part !== '').join('；') || reply.label;
}

export function renderMarkdown(record: RunRecord): string {
  const { case: scenario, attempt, failure } = record;
  const diagnosis = record.diagnosis ?? failureEvidence(record);
  const lines = [
    `# ${scenario.title}`,
    '',
    `- 用例：\`${scenario.id}\`（${scenario.file}:${scenario.line}）`,
    ...(scenario.intent === null ? [] : [`- 保障什么：${scenario.intent}`]),
    ...(scenario.notes === null ? [] : [`- 改动须知：${scenario.notes}`]),
    `- 跑在：${scenario.project}，${scenario.platform}`,
    `- 结果：${STATUS_WORDS[attempt.status]}，用时 ${seconds(attempt.durationMs)}，开始于 ${attempt.startedAt}${attempt.repeat > 0 ? `，第 ${attempt.repeat + 1} 遍` : ''}${record.run.rerun ? '，失败后复跑' : ''}`,
    '',
    ...(diagnosis ? [`**失败定位**　${evidenceText(diagnosis)}`, ''] : []),
    '## 步骤',
    '',
    '| # | 步骤 | 结果 | 开始 | 耗时 | 模型请求 |',
    '|---|---|---|---|---|---|',
    ...record.steps.map(
      (step) =>
        `| ${step.index} | ${cell(step.title)} | ${step.interrupted ? '中断' : step.status === 'passed' ? '✅' : '❌'} | ${seconds(step.startMs)} | ${step.interrupted ? '—' : seconds(step.endMs - step.startMs)} | ${step.requests === undefined ? '' : step.requests.map((index) => `#${index}`).join(' ')} |`,
    ),
  ];
  for (const step of record.steps) {
    if (step.wallDurationMs !== undefined) {
      lines.push('', `第 ${step.index} 步已结束。Playwright 原始耗时为 ${step.wallDurationMs} 毫秒，表中采用记录器收到开始和结束事件的单调时钟间隔（${step.endMs - step.startMs} 毫秒）。`);
    }
  }
  if (failure !== null) {
    const failed = record.steps.find((step) => step.index === failure.step);
    const label = diagnosis?.phase === 'unknown' ? '记录位置（未确认）' : '哪一步';
    const where = failed === undefined ? '没有明确步骤' : `${failed.index} ${failed.title}${failed.location === null ? '' : `（${failed.location}）`}`;
    lines.push('', '## 失败', '');
    if (diagnosis?.phase === 'cleanup') lines.push('- 失败阶段：收尾之后的清理');
    else if (diagnosis?.phase === 'model-wait' && failure.hold) {
      const hold = failure.hold;
      lines.push(`- 模型等待（从用例开始计）：${hold.waitStartedMs} 毫秒开始，${hold.timedOutMs} 毫秒超时，${hold.teardownStartedMs} 毫秒进入收尾，观察至 ${hold.observedMs} 毫秒。`);
    } else lines.push(`- ${label}：${where}`);
    if (failure.expected !== null) lines.push(`- 期望：${failure.expected}`);
    if (failure.actual !== null) lines.push(`- 实际：${failure.actual}`);
    const message = failure.message.length > LONGEST_MESSAGE ? `${failure.message.slice(0, LONGEST_MESSAGE)}\n…（完整报错在 JSON 记录的 failure.message 里）` : failure.message;
    lines.push('', '```', message, '```');
    if (failure.log.length > 0) lines.push('', '失败前后的产品日志：', '', '```', ...failure.log, '```');
  }
  const ms = (value: number | null) => value === null ? '未观测到' : `${value} ms`;
  for (const shutdown of record.desktopShutdown ?? []) {
    const context = shutdown.context === 'pending'
      ? `观察至 ${ms(shutdown.observedMs)} 仍未完成`
      : `${shutdown.context === 'fulfilled' ? '完成' : '拒绝'}于 ${ms(shutdown.contextMs)}`;
    lines.push('', `## Desktop 第 ${shutdown.launch} 次启动后的关闭（从请求退出开始计时）`, '',
      `- 进程退出 ${ms(shutdown.exitMs)}，退出码 ${shutdown.exitCode ?? '—'}，信号 ${shutdown.signal ?? '—'}`,
      `- 子进程 close 事件 ${ms(shutdown.processCloseMs)}，兜底释放管道 ${ms(shutdown.pipesReleasedMs)}`,
      `- Playwright 关闭${context}`);
    for (const command of shutdown.background ?? []) {
      lines.push(`- 后台脚本 PID ${command.pid ?? '—'}，退出码 ${command.exitCode ?? '—'}。主进程退出后 ${ms(command.releasedAfterExitMs)} 解除等待，${ms(command.verifiedAfterExitMs)} 核实进程退出。`);
    }
  }
  if (record.desktopCleanup) {
    const { home, pending, samples, firstFailure } = record.desktopCleanup;
    lines.push('', '## Windows Desktop 清理', '', `- 测试目录 ${home}，进程快照 ${samples.length} 次`);
    if (pending.length) lines.push(`- 关闭仍未完成的启动序号 ${pending.join(', ')}`);
    for (const { launch, phase, step, timeMs, shells, unavailable } of samples) {
      const processes = shells.map(p => `${p.image} ${p.pid}@${p.started} (parent ${p.parent}, ${p.source})`);
      lines.push(`- #${launch} +${timeMs} ms ${phase}${step === undefined ? '' : ` · 步骤 ${step}`} · ${unavailable ? '读取失败' : processes.join(', ') || '未观察到隔离运行时进程'}`);
    }
    if (firstFailure) {
      const ids = firstFailure.owners.map(p => `${p.pid}@${p.started} (${p.observed ? '本次快照匹配' : '未关联'})`);
      lines.push(`- 首次删除异常 +${firstFailure.timeMs} ms · ${cell(firstFailure.code)} · ${firstFailure.image} · ${firstFailure.status} ${firstFailure.diagnostic ?? ''} · ${ids.join(', ') || '无持有者证据'}`);
    }
  }
  if (record.closing !== null && record.closing.problems.length > 0) {
    lines.push('', '## 收尾检查发现的问题', '', ...record.closing.problems.map((problem) => `- ${cell(problem)}`));
  }
  if (record.model.length > 0) {
    lines.push(
      '',
      '## 假模型收到的请求',
      '',
      '| # | 通道 | 到达 | 结束 | 结局 | 最后一条用户文字 | 剧本的回复 |',
      '|---|---|---|---|---|---|---|',
      ...record.model.map(
        (request) =>
          `| ${request.index} | ${request.lane} #${request.laneIndex} | ${seconds(request.receivedMs)} | ${request.settledMs === null ? '' : seconds(request.settledMs)} | ${request.state} | ${cell(request.lastUserText)} | ${cell(replyWords(request.reply))} |`,
      ),
    );
  }
  if (record.disk !== null && record.disk.length > 0) {
    lines.push('', '## 工作区的变化', '', ...record.disk.map((change) => `- ${DISK_WORDS[change.kind]} \`${change.path}\`${change.declared ? '' : '（场景没有声明）'}`));
  }
  if (record.media.length > 0) {
    lines.push(
      '',
      '## 附件',
      '',
      ...record.media.map((file) => `- ${file.name}（${file.contentType}，${file.bytes} 字节${file.startMs === undefined ? '' : `，从 ${seconds(file.startMs)} 开始录`}）${file.file === undefined ? '' : `：\`${file.file}\``}`),
    );
  }
  if (record.problems.length > 0) {
    lines.push('', '## 记录本身的问题', '', ...record.problems.map((problem) => `- ${problem}`));
  }
  return `${lines.join('\n')}\n`;
}
