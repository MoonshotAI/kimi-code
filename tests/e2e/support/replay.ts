import { writeFile } from 'node:fs/promises';

export const RECORD_MODES = ['failure', 'on', 'off'] as const;

export type RecordMode = (typeof RECORD_MODES)[number];

export const REPLAY_TYPES = {
  cast: 'application/x-asciicast',
  wire: 'application/x-ndjson',
  video: 'video/webm',
  trace: 'application/zip',
} as const;

export const TRACE = 'trace';
export const SECOND_TERMINAL_CAST = 'tui-second-terminal.cast';

export const PRODUCT_LOG = 'product-log-';

export interface Recording {
  readonly name: string;
  readonly path: string;
  readonly contentType: string;
  readonly startedAt: number;
}

export interface RecordingStart {
  readonly name: string;
  readonly startedAt: number;
}

const CAST_LIMIT = 8 * 1024 * 1024;
const WIRE_LIMIT = 16 * 1024 * 1024;
const WIRE_MESSAGE_LIMIT = 64 * 1024;
const COMPACT_AFTER = 4096;
export const TRUNCATED_MARKER = '录制超过上限，更早的内容已截掉';
const LOG_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s/;
const LOG_EXCERPT_BEFORE = 30;
const LOG_EXCERPT_AFTER = 10;

export function recordMode(): RecordMode {
  return parseRecordMode(process.env['E2E_RECORD']);
}

export function parseRecordMode(value: string | undefined): RecordMode {
  if (value === undefined || value === '') return 'failure';
  const mode = RECORD_MODES.find((each) => each === value);
  if (mode === undefined) throw new Error(`E2E_RECORD is ${JSON.stringify(value)}; set it to one of ${RECORD_MODES.join(', ')}, or leave it unset to keep recordings of failed cases only.`);
  return mode;
}

export function keepsRecordings(mode: RecordMode, clean: boolean): boolean {
  return !clean || mode === 'on';
}

type Entry<T> = { readonly at: number; readonly value: T } | { readonly at: number; readonly marker: string };

export class Timeline<T> {
  private events: { readonly at: number; readonly value: T; readonly size: number }[] = [];
  private readonly markers: { readonly at: number; readonly marker: string }[] = [];
  private first = 0;
  private size = 0;
  private droppedEvents = 0;

  constructor(
    private readonly limit: number,
    private readonly now: () => number = () => performance.now(),
  ) {}

  add(value: T, size: number): void {
    this.events.push({ at: this.now(), value, size });
    this.size += size;
    while (this.size > this.limit && this.first < this.events.length - 1) {
      this.size -= this.events[this.first]?.size ?? 0;
      this.first += 1;
      this.droppedEvents += 1;
    }
    if (this.first >= COMPACT_AFTER) {
      this.events = this.events.slice(this.first);
      this.first = 0;
    }
  }

  mark(label: string): void {
    this.markers.push({ at: this.now(), marker: label });
  }

  get dropped(): number {
    return this.droppedEvents;
  }

  entries(): Entry<T>[] {
    const kept = this.events.slice(this.first);
    const merged: Entry<T>[] = [];
    let marker = 0;
    for (const event of kept) {
      while (marker < this.markers.length && (this.markers[marker]?.at ?? Number.POSITIVE_INFINITY) <= event.at) merged.push(this.markers[marker++] as Entry<T>);
      merged.push({ at: event.at, value: event.value });
    }
    merged.push(...this.markers.slice(marker));
    if (this.droppedEvents === 0) return merged;
    return [{ at: merged[0]?.at ?? 0, marker: TRUNCATED_MARKER }, ...merged];
  }
}

type CastCode = 'o' | 'i' | 'r' | 'x';

function seconds(milliseconds: number): number {
  return Math.round(Math.max(0, milliseconds)) / 1000;
}

function clipped(text: string, limit: number): { readonly text: string; readonly truncated?: number } {
  const size = Buffer.byteLength(text);
  if (size <= limit) return { text };
  const bytes = Buffer.from(text);
  let end = limit;
  while (end > 0 && (bytes[end] ?? 0) >> 6 === 0b10) end -= 1;
  return { text: bytes.subarray(0, end).toString(), truncated: size };
}

function epochOf(at: number): number {
  return Date.now() - performance.now() + at;
}

export class CastRecorder {
  readonly startedAt: number;
  private readonly timeline: Timeline<{ readonly code: CastCode; readonly data: string }>;

  constructor(
    private readonly term: { readonly cols: number; readonly rows: number; readonly type: string },
    { limit = CAST_LIMIT, now = () => performance.now() }: { readonly limit?: number; readonly now?: () => number } = {},
  ) {
    this.timeline = new Timeline(limit, now);
    this.startedAt = now();
  }

  output(data: string): void {
    this.timeline.add({ code: 'o', data }, Buffer.byteLength(data));
  }

  input(data: string): void {
    this.timeline.add({ code: 'i', data }, Buffer.byteLength(data));
  }

  resize(cols: number, rows: number): void {
    this.timeline.add({ code: 'r', data: `${cols}x${rows}` }, 16);
  }

  exit(code: number): void {
    this.timeline.add({ code: 'x', data: String(code) }, 16);
  }

  mark(label: string): void {
    this.timeline.mark(label);
  }

  render(): string {
    const header = { version: 3, term: { cols: this.term.cols, rows: this.term.rows, type: this.term.type }, timestamp: Math.floor(epochOf(this.startedAt) / 1000) };
    let previous = 0;
    const lines = [JSON.stringify(header)];
    for (const entry of this.timeline.entries()) {
      const elapsed = Math.max(previous, Math.round(entry.at - this.startedAt));
      const interval = (elapsed - previous) / 1000;
      previous = elapsed;
      lines.push(JSON.stringify('marker' in entry ? [interval, 'm', entry.marker] : [interval, entry.value.code, entry.value.data]));
    }
    return `${lines.join('\n')}\n`;
  }

  async save(path: string): Promise<void> {
    await writeFile(path, this.render());
  }
}

type WireFrom = 'editor' | 'agent';
type WireLine = { readonly from: WireFrom; readonly message: unknown } | { readonly from: WireFrom; readonly text: string; readonly truncated?: number };

export class WireRecorder {
  readonly startedAt: number;
  private readonly timeline: Timeline<WireLine>;

  constructor({ limit = WIRE_LIMIT, now = () => performance.now() }: { readonly limit?: number; readonly now?: () => number } = {}) {
    this.timeline = new Timeline(limit, now);
    this.startedAt = now();
  }

  message(from: WireFrom, line: string): void {
    const size = Buffer.byteLength(line);
    if (size > WIRE_MESSAGE_LIMIT) {
      this.text(from, line);
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.timeline.add({ from, text: line }, size);
      return;
    }
    this.timeline.add({ from, message }, size);
  }

  text(from: WireFrom, line: string): void {
    const clip = clipped(line, WIRE_MESSAGE_LIMIT);
    this.timeline.add({ from, ...clip }, Buffer.byteLength(clip.text));
  }

  mark(label: string): void {
    this.timeline.mark(label);
  }

  render(): string {
    const lines = this.timeline.entries().map((entry) => {
      const t = seconds(entry.at - this.startedAt);
      return JSON.stringify('marker' in entry ? { t, step: entry.marker } : { t, ...entry.value });
    });
    return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
  }

  async save(path: string): Promise<void> {
    await writeFile(path, this.render());
  }
}

function jsonLines(text: string): unknown[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as unknown);
}

export function replayMarkers(contentType: string, text: string): string[] | undefined {
  if (contentType === REPLAY_TYPES.cast) {
    const [, ...events] = jsonLines(text);
    return events.flatMap((event) => (Array.isArray(event) && event[1] === 'm' && typeof event[2] === 'string' ? [event[2]] : []));
  }
  if (contentType === REPLAY_TYPES.wire) {
    return jsonLines(text).flatMap((line) => {
      const step = typeof line === 'object' && line !== null && 'step' in line ? line.step : undefined;
      return typeof step === 'string' ? [step] : [];
    });
  }
  return undefined;
}

export function markerProblems(actions: readonly string[], markers: readonly string[]): string[] {
  const found = markers.filter((marker) => marker !== TRUNCATED_MARKER);
  if (found.length === actions.length && found.every((marker, index) => marker === actions[index])) return [];
  const at = found.findIndex((marker, index) => marker !== actions[index]);
  const first = at === -1 ? Math.min(found.length, actions.length) : at;
  return [
    `the replay has ${found.length} step marker(s) for ${actions.length} action step(s); they first differ at action ${first + 1}: ` +
      `the step is ${JSON.stringify(actions[first] ?? null)}, the marker is ${JSON.stringify(found[first] ?? null)}`,
  ];
}

export interface LogStep {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
}

export interface LogSpan {
  readonly step: number;
  readonly first: number;
  readonly last: number;
}

export interface LogLine {
  readonly line: number;
  readonly ms: number | null;
  readonly text: string;
}

export interface LogTimeline {
  readonly lines: number;
  readonly timed: number;
  readonly steps: readonly LogSpan[];
  readonly entries: readonly LogLine[];
}

export function logTimeline(text: string, start: number, steps: readonly LogStep[]): LogTimeline {
  const raw = text.split(/\r?\n/);
  if (raw.at(-1) === '') raw.pop();
  const entries: LogLine[] = [];
  let current: number | null = null;
  let timed = 0;
  for (const [offset, line] of raw.entries()) {
    const stamp = LOG_TIME.exec(line)?.[1];
    if (stamp !== undefined) {
      current = Date.parse(stamp) - start;
      timed += 1;
    }
    entries.push({ line: offset + 1, ms: current, text: line });
  }
  const spans: LogSpan[] = [];
  for (const step of steps) {
    const inside = entries.filter((entry) => entry.ms !== null && entry.ms >= step.startMs && entry.ms <= step.endMs);
    const first = inside[0];
    const last = inside.at(-1);
    if (first !== undefined && last !== undefined) spans.push({ step: step.index, first: first.line, last: last.line });
  }
  return { lines: raw.length, timed, steps: spans, entries };
}

export function logExcerpt(logs: readonly { readonly name: string; readonly entries: readonly LogLine[] }[], untilMs: number): string[] {
  const all = logs
    .flatMap(({ name, entries }) => entries.filter((entry) => entry.ms !== null).map((entry) => ({ ms: entry.ms ?? 0, text: `[${name}] ${entry.text}` })))
    .toSorted((left, right) => left.ms - right.ms);
  const cut = all.findIndex((entry) => entry.ms > untilMs);
  const end = cut === -1 ? all.length : cut;
  return all.slice(Math.max(0, end - LOG_EXCERPT_BEFORE), end + LOG_EXCERPT_AFTER).map((entry) => entry.text);
}
