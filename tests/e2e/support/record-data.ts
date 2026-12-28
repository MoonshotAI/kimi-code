import type { DirectoryChange } from '@moonshot-ai/testkit/fixtures';
import type { FakeModel, ModelRequest, ScriptedStep } from '@moonshot-ai/testkit/model';
import { fileURLToPath } from 'node:url';

import { firstSendOf, type FirstSend } from './first-send';
import type { DesktopShutdown } from './desktop-shutdown';
import type { DesktopCleanup } from './windows-desktop';
import type { RecordingStart } from './replay';
import type { Verb } from './verbs';

export const RECORD_DATA = 'e2e-record-data';
export const CLOSING_TITLE = '收尾检查';
export const DEFINED_AT = 'defined at';
export const SELF_TEST = 'tested action';
export const CLEANUP_ERROR = 'failed cleanup';
export const EXCLUSIONS = { surface: 'not run on surface', platform: 'not run on platform', variant: 'not run on variant' } as const;

const LONGEST_TEXT = 200;
const CASE_DIRECTORIES = ['/tests/e2e/scenarios/', '/tests/e2e/self-test/'];
const STACK_FRAME = /^at (?:.*? \()?(.+?):(\d+):(\d+)\)?$/;

export interface SourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export function scenarioLocation(stack: string): SourceLocation | undefined {
  for (const line of stack.split('\n')) {
    const match = STACK_FRAME.exec(line.trim());
    if (match === null) continue;
    const [, file = '', at = '0', column = '0'] = match;
    const path = file.startsWith('file://') ? fileURLToPath(file) : file;
    if (CASE_DIRECTORIES.some((directory) => path.replaceAll('\\', '/').includes(directory))) return { file: path, line: Number(at), column: Number(column) };
  }
  return undefined;
}

export interface StepRequests {
  readonly step: string;
  readonly before: number;
  readonly after: number;
}

export interface SelfTestTarget {
  readonly verb: Verb;
  readonly kind: 'positive' | 'negative';
}

export interface DriverEvidence {
  input?: 'queue-key' | 'interrupt-click' | 'escape' | 'cancel-notification';
  observed?: 'queued' | 'stopped' | 'reply-found' | 'reply-missing' | 'reply-hidden' | 'reply-repeated';
}

export interface ActionCall extends DriverEvidence {
  readonly step: string;
  readonly action: string;
  readonly client: number;
  phase: 'entered' | 'validated' | 'dispatch' | 'driver';
  outcome?: 'returned' | 'threw';
}

export type CheckSource = 'model' | 'service' | 'network' | 'image' | 'workspace' | 'cache' | 'process' | 'web-page';

export interface ReplySummary {
  readonly kind: ScriptedStep['kind'];
  readonly label: string;
  readonly text?: string;
  readonly calls?: readonly { readonly name: string; readonly args: string }[];
  readonly error?: string;
}

export interface RequestSummary {
  readonly index: number;
  readonly lane: string;
  readonly laneIndex: number;
  readonly state: ModelRequest['state'];
  readonly receivedAt: number;
  readonly replyStartedAt: number | null;
  readonly settledAt: number | null;
  readonly messages: number;
  readonly bytes: number;
  readonly tools: number;
  readonly lastUserText: string;
  readonly reply: ReplySummary | null;
}

export interface DiskChange {
  readonly path: string;
  readonly kind: DirectoryChange['kind'];
  readonly declared: boolean;
}

export interface ClosingChecks {
  readonly ran: boolean;
  readonly problems: readonly string[];
}

type HoldTimeout = NonNullable<ReturnType<FakeModel['holdTimeout']>>;

export interface RecordData {
  readonly holdTimeout?: HoldTimeout & { readonly teardownStartedAt: number; readonly observedAt: number };
  readonly firstSend?: FirstSend | null;
  readonly calls?: readonly ActionCall[];
  readonly checks?: readonly CheckSource[];
  readonly desktopCommands?: number;
  readonly desktopShutdown?: readonly DesktopShutdown[];
  readonly desktopCleanup?: DesktopCleanup;
  readonly expectsDesktopCleanup?: true;
  readonly timeOrigin: number;
  readonly launches: number;
  readonly steps: readonly StepRequests[];
  readonly requests: readonly RequestSummary[];
  readonly setup: Readonly<Record<string, unknown>>;
  readonly disk: readonly DiskChange[] | null;
  readonly closing: ClosingChecks;
  readonly recordings: readonly RecordingStart[];
}

export function readRecordData(body: Buffer): RecordData {
  const data = JSON.parse(body.toString('utf8')) as RecordData;
  return { ...data, firstSend: firstSendOf(data.firstSend) };
}

export function clipped(text: string): string {
  return text.length > LONGEST_TEXT ? `${text.slice(0, LONGEST_TEXT)}…` : text;
}

export function plainValue(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === 'function') return '[function]';
      if (typeof item === 'bigint') return String(item);
      if (item instanceof Uint8Array) return `[${item.byteLength} bytes]`;
      return item;
    }) ?? 'null',
  ) as unknown;
}

function replyOf(step: ScriptedStep | null): ReplySummary | null {
  if (step === null) return null;
  switch (step.kind) {
    case 'reply': {
      const text = step.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
      const calls = step.parts.flatMap((part) => (part.type === 'call' ? [{ name: part.call.name, args: clipped(JSON.stringify(part.call.args)) }] : []));
      return { kind: step.kind, label: step.label, ...(text === '' ? {} : { text: clipped(text) }), ...(calls.length === 0 ? {} : { calls }) };
    }
    case 'error':
      return { kind: step.kind, label: step.label, error: clipped(`${step.error.status} ${step.error.message}`) };
    case 'raw':
    case 'network-error':
      return { kind: step.kind, label: step.label };
  }
}

export function requestSummaries(model: FakeModel): RequestSummary[] {
  return model.requests().map((request) => ({
    index: request.index,
    lane: request.lane,
    laneIndex: request.laneIndex,
    state: request.state,
    receivedAt: request.receivedAt,
    replyStartedAt: request.replyStartedAt ?? null,
    settledAt: request.settledAt ?? null,
    messages: request.view.messages.length,
    bytes: Buffer.byteLength(request.rawBody),
    tools: request.tools.length,
    lastUserText: clipped(request.userTextsSinceReply.at(-1) ?? ''),
    reply: replyOf(request.step),
  }));
}

export function fullRequests(model: FakeModel): unknown {
  return model.requests().map((request) => ({
    index: request.index,
    lane: request.lane,
    laneIndex: request.laneIndex,
    state: request.state,
    path: request.path,
    model: request.view.model ?? null,
    tools: request.tools,
    system: request.view.system,
    messages: request.view.messages,
    reply: plainValue(request.step),
  }));
}
