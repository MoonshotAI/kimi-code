import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'pathe';

import type { ProjectDailyUsage } from './projectTypes';

/** Token counts of one kind each; the order is that of the bar in Totals. */
export interface DayTokens {
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number;
}

const KINDS = ['input', 'output', 'cacheCreation', 'cacheRead'] as const;
const WIRE_FILE = 'wire.jsonl';
const RECORD_MARK = '"usage.record"';
/** Every time zone is a whole number of quarter hours from UTC, so quarter hours fall on one local day each. */
export const QUARTER_MS = 15 * 60 * 1000;
const NEWLINE = 10;

/** Usage of one wire file by quarter hour since the epoch. */
interface WireScan {
  size: number;
  mtimeMs: number;
  /** Bytes read so far; always just after a line end. */
  offset: number;
  readonly quarters: Map<number, DayTokens>;
}

export function emptyTokens(): DayTokens {
  return { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };
}

function addTo(total: DayTokens, added: DayTokens): void {
  for (const kind of KINDS) total[kind] += added[kind];
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** The tokens of a usage record of the wire, or undefined for any other line. */
export function usageRecordOf(line: string): { time: number; tokens: DayTokens } | undefined {
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (record === null || typeof record !== 'object') return undefined;
  const { type, time, usage } = record as { type?: unknown; time?: unknown; usage?: unknown };
  if (type !== 'usage.record' || typeof time !== 'number' || usage === null || typeof usage !== 'object') return undefined;
  const value = usage as Record<string, unknown>;
  return {
    time,
    tokens: {
      input: count(value['inputOther']),
      output: count(value['output']),
      cacheCreation: count(value['inputCacheCreation']),
      cacheRead: count(value['inputCacheRead']),
    },
  };
}

/** Names local days as YYYY-MM-DD; an unknown time zone falls back to the one of the engine. */
export function dayNamer(timeZone: string | undefined): { timeZone: string; dayOf: (ms: number) => string } {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    format = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  const resolved = format.resolvedOptions().timeZone;
  return {
    timeZone: resolved,
    dayOf: (ms) => {
      const parts = Object.fromEntries(format.formatToParts(ms).map((part) => [part.type, part.value]));
      return `${parts['year']}-${parts['month']}-${parts['day']}`;
    },
  };
}

/** Adds up usage by quarter hour into local days. */
export function sumByDay(
  quarters: Iterable<readonly [number, DayTokens]>,
  dayOf: (ms: number) => string,
): Map<string, DayTokens> {
  const days = new Map<string, DayTokens>();
  for (const [quarter, tokens] of quarters) {
    const day = dayOf(quarter * QUARTER_MS);
    let total = days.get(day);
    if (total === undefined) days.set(day, (total = emptyTokens()));
    addTo(total, tokens);
  }
  return days;
}

/** Splits a whole number by weights into whole numbers that add up to it exactly. */
function split(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const exact = weights.map((weight) => (total * weight) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((value, index) => ({ index, rest: value - Math.floor(value) })).toSorted((a, b) => b.rest - a.rest);
  for (const { index } of order) {
    if (left <= 0) break;
    parts[index]! += 1;
    left -= 1;
  }
  return parts;
}

/**
 * Makes the days of a session add up to what the session counts in total, kind by kind. The wire can have more
 * (what was used before the session belonged to the project) or less (logs of older versions, deleted helpers):
 * the difference is spread over the days in proportion; without any day of the wire it goes on `fallbackDay`.
 */
export function fitToTotal(days: Map<string, DayTokens>, total: DayTokens, fallbackDay: string): Map<string, DayTokens> {
  const names = [...days.keys()];
  const fitted = new Map(names.map((name) => [name, emptyTokens()]));
  const dayTotals = names.map((name) => KINDS.reduce((sum, kind) => sum + days.get(name)![kind], 0));
  for (const kind of KINDS) {
    if (total[kind] <= 0) continue;
    const own = names.map((name) => days.get(name)![kind]);
    const weights = own.some((value) => value > 0) ? own : dayTotals;
    if (weights.some((value) => value > 0)) {
      split(total[kind], weights).forEach((value, index) => (fitted.get(names[index]!)![kind] = value));
    } else {
      if (!fitted.has(fallbackDay)) fitted.set(fallbackDay, emptyTokens());
      fitted.get(fallbackDay)![kind] = total[kind];
    }
  }
  return fitted;
}

/** Reads the usage records of the wire files of sessions; a file is read again only from where it grew. */
export class WireUsageCache {
  private readonly scans = new Map<string, WireScan>();
  private readonly reading = new Map<string, Promise<WireScan | undefined>>();

  /** Usage of all agents of a session by quarter hour, without what was used before `since`. */
  async sessionQuarters(sessionDir: string, since: number): Promise<Map<number, DayTokens>> {
    const quarters = new Map<number, DayTokens>();
    const first = Math.floor(since / QUARTER_MS);
    for (const file of await wireFiles(sessionDir)) {
      const scan = await this.scan(file);
      if (scan === undefined) continue;
      for (const [quarter, tokens] of scan.quarters) {
        if (quarter < first) continue;
        let total = quarters.get(quarter);
        if (total === undefined) quarters.set(quarter, (total = emptyTokens()));
        addTo(total, tokens);
      }
    }
    return quarters;
  }

  private scan(file: string): Promise<WireScan | undefined> {
    const running = this.reading.get(file);
    if (running !== undefined) return running;
    const next = this.refresh(file).finally(() => this.reading.delete(file));
    this.reading.set(file, next);
    return next;
  }

  private async refresh(file: string): Promise<WireScan | undefined> {
    let info;
    try {
      info = await stat(file);
    } catch {
      this.scans.delete(file);
      return undefined;
    }
    let scan = this.scans.get(file);
    if (scan !== undefined && scan.size === info.size && scan.mtimeMs === info.mtimeMs) return scan;
    // A file that got shorter was written anew.
    if (scan === undefined || info.size < scan.offset) scan = { size: 0, mtimeMs: 0, offset: 0, quarters: new Map() };
    try {
      if (info.size > scan.offset) scan.offset = await readFrom(file, scan.offset, info.size, scan.quarters);
    } catch {
      // What was read in part is not known; the next time starts over.
      this.scans.delete(file);
      return undefined;
    }
    scan.size = info.size;
    scan.mtimeMs = info.mtimeMs;
    this.scans.set(file, scan);
    return scan;
  }
}

/** Reads complete lines from `start` up to `end` in chunks, so a large log never holds up the engine. */
async function readFrom(file: string, start: number, end: number, quarters: Map<number, DayTokens>): Promise<number> {
  let offset = start;
  let rest: Buffer | undefined;
  for await (const chunk of createReadStream(file, { start, end: end - 1, highWaterMark: 1 << 20 })) {
    const buffer: Buffer = rest === undefined ? (chunk as Buffer) : Buffer.concat([rest, chunk as Buffer]);
    let from = 0;
    for (let at = buffer.indexOf(NEWLINE); at !== -1; at = buffer.indexOf(NEWLINE, from)) {
      const line = buffer.subarray(from, at);
      if (line.includes(RECORD_MARK)) {
        const record = usageRecordOf(line.toString('utf8'));
        if (record !== undefined) {
          const quarter = Math.floor(record.time / QUARTER_MS);
          let total = quarters.get(quarter);
          if (total === undefined) quarters.set(quarter, (total = emptyTokens()));
          addTo(total, record.tokens);
        }
      }
      offset += at + 1 - from;
      from = at + 1;
    }
    rest = from < buffer.length ? buffer.subarray(from) : undefined;
  }
  return offset;
}

async function wireFiles(sessionDir: string): Promise<readonly string[]> {
  const files = [join(sessionDir, WIRE_FILE)];
  try {
    const entries = await readdir(join(sessionDir, 'agents'), { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name === WIRE_FILE) files.push(join(entry.parentPath, entry.name));
    }
  } catch {
    // No helpers or threads yet.
  }
  return files;
}

/** Days with use, oldest first. */
export function toDailyUsage(days: Map<string, DayTokens>): ProjectDailyUsage[] {
  return [...days]
    .filter(([, tokens]) => KINDS.some((kind) => tokens[kind] > 0))
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, tokens]) => ({ date, ...tokens }));
}

export function addDays(total: Map<string, DayTokens>, days: Map<string, DayTokens>): void {
  for (const [name, tokens] of days) {
    let sum = total.get(name);
    if (sum === undefined) total.set(name, (sum = emptyTokens()));
    addTo(sum, tokens);
  }
}
