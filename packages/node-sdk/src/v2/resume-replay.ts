import { open } from 'node:fs/promises';

import {
  FOLD_CARRYOVER_WIRE_TYPES,
  FOLD_RELEVANT_WIRE_TYPES,
  foldWireRecords,
  isRealUserInput,
  type AgentReplayRecord as V2AgentReplayRecord,
  type ContextMessage as V2ContextMessage,
  type WireRecord,
} from '@moonshot-ai/agent-core-v2';
import { fromCoreMessage } from '@moonshot-ai/agent-core-v2/human/message';
import { fromPersistentWireRecord } from '@moonshot-ai/agent-core-v2/wire/v1x/messageCodec';

import { SurveyTurnCounter } from '@moonshot-ai/kimi-code-product/session-rating/node';

import type { ContextMessage } from '#/context';
import {
  isAgentReplayUserTurnMessage,
  limitAgentReplayByTurns,
  type AgentReplayRecord,
} from '#/replay';

export interface FoldedAgentReplay {
  readonly replay: readonly AgentReplayRecord[];
  readonly toolStore: Readonly<Record<string, unknown>>;
  readonly userTurnCount?: number;
  readonly warning?: string;
  readonly error?: string;
}

const EMPTY_FOLD: FoldedAgentReplay = { replay: [], toolStore: {} };

export async function foldAgentWireReplay(
  wirePath: string,
  turnLimit?: number,
): Promise<FoldedAgentReplay> {
  if (turnLimit === undefined) return foldAgentWireReplayFull(wirePath);
  try {
    const limited = await foldAgentWireReplayWindowed(wirePath, turnLimit);
    if (limited !== undefined) return limited;
  } catch {}
  const full = await foldAgentWireReplayFull(wirePath);
  return {
    replay: limitAgentReplayByTurns(full.replay, turnLimit),
    toolStore: full.toolStore,
    userTurnCount: full.userTurnCount,
    warning: full.warning,
    error: full.error,
  };
}

async function foldAgentWireReplayFull(wirePath: string): Promise<FoldedAgentReplay> {
  const userTurns = new SurveyTurnCounter();
  let parsed: Awaited<ReturnType<typeof parseWireRecordsFile>>;
  try {
    parsed = await parseWireRecordsFile(wirePath, userTurns);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_FOLD;
    return { ...EMPTY_FOLD, error: formatReplayError(error) };
  }
  const { entries, skippedLines } = parsed;
  if (entries.length === 0) {
    if (skippedLines.length > 0) {
      return { ...EMPTY_FOLD, error: formatSkippedRecordsWarning(skippedLines) };
    }
    return { ...EMPTY_FOLD, userTurnCount: userTurns.count };
  }
  try {
    const folded = foldWireRecords(
      entries.map((entry) => entry.record),
      fromPersistentWireRecord,
    );
    return {
      replay: folded.replay.map(mapReplayRecord),
      toolStore: folded.toolStore,
      userTurnCount: userTurns.count,
      warning: formatSkippedRecordsWarning(skippedLines),
    };
  } catch (error) {
    return salvageFoldedReplay(entries, skippedLines, error);
  }
}

function salvageFoldedReplay(
  entries: readonly ParsedWireEntry[],
  initialSkippedLines: readonly number[],
  initialError: unknown,
): FoldedAgentReplay {
  const header = entries[0]?.record.type === 'metadata' ? entries[0] : undefined;
  if (header !== undefined) {
    try {
      foldWireRecords([header.record], fromPersistentWireRecord);
    } catch (error) {
      return { ...EMPTY_FOLD, error: formatReplayError(error) };
    }
  }
  const kept: WireRecord[] = header === undefined ? [] : [header.record];
  const skippedLines = [...initialSkippedLines];
  for (const entry of header === undefined ? entries : entries.slice(1)) {
    const probe = header === undefined ? [entry.record] : [header.record, entry.record];
    try {
      const probed = foldWireRecords(probe, fromPersistentWireRecord);
      probed.replay.map(mapReplayRecord);
      kept.push(entry.record);
    } catch {
      skippedLines.push(entry.lineNumber);
    }
  }
  const hasContent = kept.length > (header === undefined ? 0 : 1);
  if (!hasContent) {
    return { ...EMPTY_FOLD, error: formatReplayError(initialError) };
  }
  try {
    const folded = foldWireRecords(kept, fromPersistentWireRecord);
    const sortedLines = skippedLines.toSorted((a, b) => a - b);
    return {
      replay: folded.replay.map(mapReplayRecord),
      toolStore: folded.toolStore,
      warning: formatSkippedRecordsWarning(sortedLines),
    };
  } catch (error) {
    return { ...EMPTY_FOLD, error: formatReplayError(error) };
  }
}

function formatReplayError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function mapReplayRecord(record: V2AgentReplayRecord): AgentReplayRecord {
  if (record.type === 'config_updated') {
    return {
      type: 'config_updated',
      time: record.time,
      config: {
        modelAlias: record.config.modelAlias,
        profileName: record.config.profileName,
        thinkingEffort: record.config.thinkingLevel,
        systemPrompt: record.config.systemPrompt,
      },
    };
  }
  if (record.type === 'message') {
    const message = fromCoreMessage(record.message);
    return {
      ...record,
      message: {
        ...record.message,
        ...message,
        toolCalls: message.role === 'assistant' ? message.toolCalls : [],
      },
    } as unknown as AgentReplayRecord;
  }
  return record as unknown as AgentReplayRecord;
}

interface ParsedWireEntry {
  readonly lineNumber: number;
  readonly record: WireRecord;
}

const FULL_SCAN_CHUNK_BYTES = 1024 * 1024;

async function parseWireRecordsFile(
  wirePath: string,
  userTurns: SurveyTurnCounter,
): Promise<{ entries: ParsedWireEntry[]; skippedLines: number[] }> {
  const entries: ParsedWireEntry[] = [];
  const skippedLines: number[] = [];
  let lineIndex = 0;
  const consume = (line: string, tolerateCorrupt: boolean): void => {
    const index = lineIndex++;
    if (line.length === 0) return;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isWireRecordObject(parsed)) throw new SyntaxError('Malformed wire record');
      userTurns.observe(parsed, index);
      entries.push({ lineNumber: index + 1, record: parsed });
    } catch {
      userTurns.invalidate();
      if (!tolerateCorrupt) skippedLines.push(index + 1);
    }
  };
  const handle = await open(wirePath, 'r');
  try {
    const buffer = Buffer.alloc(FULL_SCAN_CHUNK_BYTES);
    let fragments: Buffer[] = [];
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      let start = 0;
      while (start < bytesRead) {
        const nl = buffer.indexOf(0x0a, start);
        if (nl === -1 || nl >= bytesRead) {
          fragments.push(Buffer.from(buffer.subarray(start, bytesRead)));
          break;
        }
        const slice = buffer.subarray(start, nl);
        const lineBytes = fragments.length === 0 ? slice : Buffer.concat([...fragments, slice]);
        fragments = [];
        consume(decodeLine(lineBytes), false);
        start = nl + 1;
      }
    }
    if (fragments.length > 0) consume(decodeLine(Buffer.concat(fragments)), true);
    return { entries, skippedLines };
  } finally {
    await handle.close();
  }
}

function formatSkippedRecordsWarning(skippedLines: readonly number[]): string | undefined {
  if (skippedLines.length === 0) return undefined;
  const noun = skippedLines.length === 1 ? 'record' : 'records';
  const label = skippedLines.length === 1 ? 'line' : 'lines';
  return `Skipped ${skippedLines.length} corrupt ${noun} while replaying session history (${label} ${skippedLines.join(', ')}).`;
}

function isWireRecordObject(value: unknown): value is WireRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>)['type'] === 'string'
  );
}

const SCAN_CHUNK_BYTES = 4 * 1024 * 1024;
const TYPE_PREFIX = '{"type":"';
const TYPE_MARKER = '"type"';
const TYPE_MARKER_BYTES = Buffer.from(TYPE_MARKER);
const CARRYOVER_TYPE_PREFIXES = ['goal.', 'tools.update_store', 'forked'];
const HEAD_TYPE_PREFIXES = [
  ...CARRYOVER_TYPE_PREFIXES,
  'context.undo',
  'context.clear',
  'context.apply_compaction',
  'turn.prompt',
  'turn.steer',
  'turn.cancel',
  'context.append_message',
];
const HEAD_HEADER_BYTES =
  TYPE_PREFIX.length + Math.max(...HEAD_TYPE_PREFIXES.map((prefix) => prefix.length));

function observeSurveyLine(counter: SurveyTurnCounter, bytes: Buffer, start: number): void {
  const line = decodeLine(bytes);
  if (line.length === 0) return;
  try {
    counter.observe(JSON.parse(line), start);
  } catch {
    counter.invalidate();
  }
}

interface ScannedRecord {
  readonly start: number;
  readonly record: WireRecord;
}

async function foldAgentWireReplayWindowed(
  wirePath: string,
  turnLimit: number,
): Promise<FoldedAgentReplay | undefined> {
  const handle = await open(wirePath, 'r');
  try {
    const stats = await handle.stat();
    if (stats.isDirectory()) return undefined;
    const { size } = stats;
    if (size === 0) return { ...EMPTY_FOLD, userTurnCount: 0 };
    const scan = new WireReplayScan(turnLimit);
    let carry = Buffer.alloc(0);
    let pos = size;
    let tailChunk = true;
    const readChunk = async (start: number, length: number) => {
      const chunk = Buffer.alloc(length);
      const { bytesRead } = await handle.read(chunk, 0, length, start);
      return chunk.subarray(0, bytesRead);
    };
    let start = Math.max(0, pos - SCAN_CHUNK_BYTES);
    let pending = readChunk(start, pos - start);
    while (true) {
      const view = await pending;
      pos = start;
      let following: ReturnType<typeof readChunk> | undefined;
      if (pos > 0) {
        start = Math.max(0, pos - SCAN_CHUNK_BYTES);
        following = readChunk(start, pos - start);
      }
      const firstNl = view.indexOf(0x0a);
      if (firstNl < 0) {
        carry = carry.length === 0 ? Buffer.from(view) : Buffer.concat([view, carry]);
      } else {
        scan.processChunk(view, firstNl + 1, carry, pos, tailChunk && view.at(-1) !== 0x0a);
        carry = view.subarray(0, firstNl);
      }
      if (pos === 0) break;
      pending = following!;
      tailChunk = false;
    }
    return scan.finish(carry);
  } finally {
    await handle.close();
  }
}

class WireReplayScan {
  private mode: 'boundary' | 'extend' | 'head';
  private found = 0;
  private skip = 0;
  private endsAfter = 0;
  private beginsAfter = 0;
  private balanceAtBoundary = 0;
  private boundaryStart = -1;
  private windowStart = -1;
  private walkStepBalance = 0;
  private readonly walkCalls = new Set<string>();
  private readonly walkResults = new Set<string>();
  private readonly windowLines: ScannedRecord[] = [];
  private readonly seeds: ScannedRecord[] = [];
  private readonly turnAppends: ScannedRecord[] = [];
  private readonly legacyCompactionStarts: number[] = [];
  private readonly userTurns = new SurveyTurnCounter();

  constructor(private readonly turnLimit: number) {
    this.mode = turnLimit > 0 ? 'boundary' : 'head';
  }

  processChunk(
    view: Buffer,
    from: number,
    tailFragment: Buffer,
    dataFileStart: number,
    tolerateTailLine: boolean,
  ): void {
    if (this.mode === 'head') {
      this.scanHeadRegion(view, from, view.length, tailFragment, dataFileStart, tolerateTailLine);
      return;
    }
    let end = view.length;
    let tailLine = true;
    while (end > from) {
      const nl = view.lastIndexOf(0x0a, end - 1);
      const lineStart = nl < from ? from : nl + 1;
      const joined =
        tailLine && tailFragment.length > 0
          ? Buffer.concat([view.subarray(lineStart, end), tailFragment])
          : view.subarray(lineStart, end);
      this.processLine(dataFileStart + lineStart, joined, tailLine && tolerateTailLine);
      const mode = this.mode as 'boundary' | 'extend' | 'head';
      if (mode === 'head') {
        this.scanHeadRegion(view, from, lineStart, EMPTY_BUFFER, dataFileStart);
        return;
      }
      tailLine = false;
      end = nl < from ? from : nl;
    }
  }

  finish(firstLineBytes: Buffer): FoldedAgentReplay | undefined {
    const firstLine = decodeLine(firstLineBytes);
    if (firstLine.length === 0) return undefined;
    let firstRecord: WireRecord;
    try {
      const parsed: unknown = JSON.parse(firstLine);
      if (!isWireRecordObject(parsed)) return undefined;
      firstRecord = parsed;
    } catch {
      return undefined;
    }
    this.userTurns.observe(firstRecord, 0);
    const boundaryFound = this.boundaryStart >= 0;
    const windowStart = this.mode === 'head' ? this.windowStart : boundaryFound ? 0 : -1;
    if (
      boundaryFound &&
      windowStart > 0 &&
      this.legacyCompactionStarts.some((start) => start >= windowStart)
    ) {
      return undefined;
    }
    const records: WireRecord[] = [firstRecord];
    const windowRecords: WireRecord[] = [];
    const includedWindowStarts = new Set<number>();
    for (let index = this.windowLines.length - 1; index >= 0; index--) {
      const line = this.windowLines[index]!;
      if (line.start < windowStart) continue;
      includedWindowStarts.add(line.start);
      windowRecords.push(line.record);
    }
    const seeds = this.seeds.toSorted((a, b) => a.start - b.start);
    for (const seed of seeds) {
      if (!includedWindowStarts.has(seed.start)) records.push(seed.record);
    }
    records.push(...windowRecords);
    const matchingByStart = new Map<number, WireRecord>([[0, firstRecord]]);
    for (const scanned of [...this.seeds, ...this.turnAppends, ...this.windowLines]) {
      matchingByStart.set(scanned.start, scanned.record);
    }
    const matchingRecords = [...matchingByStart.entries()]
      .toSorted((a, b) => a[0] - b[0])
      .map((entry) => entry[1]);
    const folded = foldWireRecords(records, fromPersistentWireRecord, matchingRecords);
    if (!boundaryFound || windowStart <= 0) {
      return {
        replay: limitAgentReplayByTurns(folded.replay.map(mapReplayRecord), this.turnLimit),
        toolStore: folded.toolStore,
        userTurnCount: this.userTurns.count,
      };
    }
    const turnStarts = folded.replay.flatMap((record, index) =>
      record.type === 'message' &&
      isAgentReplayUserTurnMessage(record.message as unknown as ContextMessage)
        ? [index]
        : [],
    );
    if (turnStarts.length < this.turnLimit) return undefined;
    return {
      replay: folded.replay
        .slice(turnStarts[turnStarts.length - this.turnLimit])
        .map(mapReplayRecord),
      toolStore: folded.toolStore,
      userTurnCount: this.userTurns.count,
    };
  }

  private processLine(start: number, joined: Buffer, tolerate: boolean): void {
    const line = decodeLine(joined);
    if (line.length === 0) return;
    const sniffed = sniffWireTypeBytes(joined);
    if (sniffed !== undefined && !FOLD_RELEVANT_WIRE_TYPES.has(sniffed)) {
      if (tolerate) observeSurveyLine(this.userTurns, joined, start);
      return;
    }
    const record = parseJsonLine(line, tolerate);
    if (record === undefined) {
      this.userTurns.invalidate();
      return;
    }
    this.userTurns.observe(record, start);
    const parsedType = record['type'];
    const type = typeof parsedType === 'string' ? parsedType : sniffed;
    if (type === undefined || !FOLD_RELEVANT_WIRE_TYPES.has(type)) return;
    const scanned = { start, record };
    this.windowLines.push(scanned);
    if (type === 'context.append_message') this.turnAppends.push(scanned);
    if (FOLD_CARRYOVER_WIRE_TYPES.has(type)) this.seeds.push(scanned);
    if (this.mode === 'boundary') this.processBoundaryLine(type, start, record);
    else this.processExtendLine(type, start, record);
  }

  private processBoundaryLine(type: string, start: number, record: WireRecord): void {
    switch (type) {
      case 'context.append_message': {
        const message = record['message'] as V2ContextMessage;
        if (this.skip > 0) {
          if (isRealUserInput(message)) this.skip--;
          return;
        }
        if (isAgentReplayUserTurnMessage(message as unknown as ContextMessage)) {
          this.found++;
          if (this.found === this.turnLimit) {
            this.boundaryStart = start;
            this.balanceAtBoundary = this.endsAfter - this.beginsAfter;
            this.mode = 'extend';
          }
        }
        return;
      }
      case 'context.undo': {
        const count = record['count'];
        if (typeof count === 'number' && count > 0) this.skip += count;
        return;
      }
      case 'context.clear':
        this.skip = 0;
        return;
      case 'context.apply_compaction':
        this.skip = 0;
        this.noteCompaction(record, start);
        return;
      case 'context.append_loop_event': {
        const event = record['event'] as { readonly type?: string };
        if (event.type === 'step.end') this.endsAfter++;
        else if (event.type === 'step.begin') this.beginsAfter++;
        return;
      }
      default:
        return;
    }
  }

  private processExtendLine(type: string, start: number, record: WireRecord): void {
    switch (type) {
      case 'context.append_loop_event': {
        const event = record['event'] as {
          readonly type?: string;
          readonly toolCallId?: unknown;
        };
        if (event.type === 'step.end') {
          this.walkStepBalance++;
        } else if (event.type === 'step.begin') {
          if (this.walkStepBalance > 0) this.walkStepBalance--;
          this.finishExtend(start);
        } else if (event.type === 'tool.call') {
          if (typeof event.toolCallId === 'string') this.walkCalls.add(event.toolCallId);
        } else if (event.type === 'tool.result') {
          if (typeof event.toolCallId === 'string') this.walkResults.add(event.toolCallId);
        }
        return;
      }
      case 'context.undo':
      case 'context.clear':
        this.finishExtend(start);
        return;
      case 'context.apply_compaction':
        this.noteCompaction(record, start);
        this.finishExtend(start);
        return;
      default:
        return;
    }
  }

  private noteCompaction(record: WireRecord, start: number): void {
    if (
      typeof record['tokensAfter'] !== 'number' ||
      typeof record['keptUserMessageCount'] !== 'number'
    ) {
      this.legacyCompactionStarts.push(start);
    }
  }

  private finishExtend(clearingStart: number): void {
    const hasPending = [...this.walkCalls].some((id) => !this.walkResults.has(id));
    this.windowStart =
      this.balanceAtBoundary > 0 || hasPending ? clearingStart : this.boundaryStart;
    this.mode = 'head';
  }

  private scanHeadRegion(
    view: Buffer,
    from: number,
    to: number,
    tailFragment: Buffer,
    dataFileStart: number,
    tolerateTailLine = false,
  ): void {
    let lineStart = from;
    while (lineStart < to) {
      let lineEnd = view.indexOf(0x0a, lineStart);
      if (lineEnd < 0 || lineEnd > to) lineEnd = to;
      const lastLine = lineEnd === to;
      const canonical = startsWithTypePrefix(view, lineStart);
      const selected = canonical
        ? hasTypePrefixAt(view, lineStart + TYPE_PREFIX.length, HEAD_TYPE_PREFIXES)
        : hasTypeMarker(view, lineStart, lineEnd, HEAD_TYPE_PREFIXES);
      if (selected || !canonical || (lastLine && tolerateTailLine)) {
        const bytes =
          lastLine && tailFragment.length > 0
            ? Buffer.concat([view.subarray(lineStart, lineEnd), tailFragment])
            : view.subarray(lineStart, lineEnd);
        const line = decodeLine(bytes);
        if (line.length === 0) {
          if (lastLine) return;
          lineStart = lineEnd + 1;
          continue;
        }
        let record: WireRecord;
        try {
          const parsed: unknown = JSON.parse(line);
          if (!isWireRecordObject(parsed)) throw new SyntaxError('Malformed wire record');
          record = parsed;
        } catch (error) {
          if (!lastLine || !tolerateTailLine) throw error;
          this.userTurns.invalidate();
          return;
        }
        this.userTurns.observe(record, dataFileStart + lineStart);
        const recordType = record['type'];
        if (recordType === 'context.append_message') {
          this.turnAppends.push({ start: dataFileStart + lineStart, record });
        }
        if (typeof recordType === 'string' && FOLD_CARRYOVER_WIRE_TYPES.has(recordType)) {
          this.seeds.push({ start: dataFileStart + lineStart, record });
        }
      } else if (
        lastLine &&
        tailFragment.length > 0 &&
        lineEnd - lineStart < HEAD_HEADER_BYTES
      ) {
        observeSurveyLine(
          this.userTurns,
          Buffer.concat([view.subarray(lineStart, lineEnd), tailFragment]),
          dataFileStart + lineStart,
        );
      }
      if (lastLine) return;
      lineStart = lineEnd + 1;
    }
  }
}

const EMPTY_BUFFER = Buffer.alloc(0);

function sniffWireTypeBytes(data: Buffer): string | undefined {
  if (!startsWithBytes(data, 0, TYPE_PREFIX)) return undefined;
  const end = data.indexOf(0x22, TYPE_PREFIX.length);
  return end < 0 ? undefined : data.subarray(TYPE_PREFIX.length, end).toString('utf-8');
}

function decodeLine(bytes: Buffer): string {
  const raw = bytes.toString('utf-8');
  return raw.endsWith('\r') ? raw.slice(0, -1) : raw;
}

function parseJsonLine(line: string, tolerate: boolean): WireRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isWireRecordObject(parsed)) throw new SyntaxError('Malformed wire record');
    return parsed;
  } catch (error) {
    if (tolerate) return undefined;
    throw error;
  }
}

function startsWithTypePrefix(data: Buffer, start: number): boolean {
  return startsWithBytes(data, start, TYPE_PREFIX);
}

function hasTypePrefixAt(data: Buffer, start: number, prefixes: readonly string[]): boolean {
  for (const prefix of prefixes) {
    if (startsWithBytes(data, start, prefix)) return true;
  }
  return false;
}

function hasTypeMarker(
  data: Buffer,
  start: number,
  end: number,
  prefixes: readonly string[],
): boolean {
  let from = start;
  for (;;) {
    const hit = data.indexOf(TYPE_MARKER_BYTES, from);
    if (hit < 0 || hit >= end) return false;
    let valueStart = hit + TYPE_MARKER.length;
    while (valueStart < end && isJsonWhitespace(data[valueStart])) valueStart += 1;
    if (data[valueStart] !== 0x3a) {
      from = hit + 1;
      continue;
    }
    valueStart += 1;
    while (valueStart < end && isJsonWhitespace(data[valueStart])) valueStart += 1;
    if (data[valueStart] !== 0x22) {
      from = hit + 1;
      continue;
    }
    if (hasTypePrefixAt(data, valueStart + 1, prefixes)) return true;
    from = hit + 1;
  }
}

function isJsonWhitespace(value: number | undefined): boolean {
  return value === 0x20 || value === 0x09 || value === 0x0a || value === 0x0d;
}

function startsWithBytes(data: Buffer, start: number, text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (data[start + index] !== text.codePointAt(index)) return false;
  }
  return true;
}
