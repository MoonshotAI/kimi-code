import type { WireRecord } from './record';

const WIRE_TURN_CLOCK_ONLY = Symbol('wire.turn.clock-only');

export function markWireTurnClockOnly(record: WireRecord): WireRecord {
  const marked = { ...record } as WireRecord & { [WIRE_TURN_CLOCK_ONLY]?: true };
  marked[WIRE_TURN_CLOCK_ONLY] = true;
  return marked;
}

export function isWireTurnClockOnly(record: WireRecord): boolean {
  return (record as WireRecord & { [WIRE_TURN_CLOCK_ONLY]?: true })[WIRE_TURN_CLOCK_ONLY] === true;
}

export interface WireTurnInputMatch {
  readonly appendIndex: number;
  readonly inputIndex?: number;
  readonly visibleTurnIndex: number;
  readonly turnId?: number;
}

export function matchWireTurnInputRecords(
  records: readonly WireRecord[],
  allUserMessages = false,
): WireTurnInputMatch[] {
  const inputIndices: number[] = [];
  const appends: {
    readonly record: WireRecord;
    readonly index: number;
    readonly visibleTurnIndex: number;
  }[] = [];
  const turnIds = new Map<number, number>();
  const cancelledTurnIds = new Set<number>();
  let currentTurnId: number | undefined;
  let nextTurnId = 0;
  let visibleTurnIndex = 0;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (
      record.type === 'context.undo' ||
      record.type === 'context.clear' ||
      record.type === 'context.apply_compaction'
    ) {
      currentTurnId = undefined;
    }
    if (record.type === 'turn.cancel') {
      const turnId = record['turnId'];
      if (record['target'] !== undefined && typeof turnId === 'number' && turnId >= nextTurnId) {
        cancelledTurnIds.add(turnId);
        while (cancelledTurnIds.delete(nextTurnId)) nextTurnId += 1;
      }
      continue;
    }
    if (record.type === 'turn.prompt') {
      const explicitTurnId = record['turnId'];
      const turnId = typeof explicitTurnId === 'number' ? explicitTurnId : nextTurnId;
      currentTurnId = turnId;
      turnIds.set(index, turnId);
      nextTurnId = Math.max(nextTurnId, turnId + 1);
      while (cancelledTurnIds.delete(nextTurnId)) nextTurnId += 1;
    } else if (record.type === 'turn.steer') {
      const explicitTurnId = record['turnId'];
      const turnId = typeof explicitTurnId === 'number' ? explicitTurnId : currentTurnId;
      if (turnId !== undefined) turnIds.set(index, turnId);
    }
    const isInput = allUserMessages
      ? record.type === 'turn.prompt' || record.type === 'turn.steer'
      : isVisibleWireTurnInput(record);
    if (isInput && !isWireTurnClockOnly(record)) inputIndices.push(index);
    const isAppend = allUserMessages
      ? record.type === 'context.append_message' &&
        wireRecordObject(record['message'])?.['role'] === 'user'
      : isVisibleWireTurnAppend(record);
    if (!isAppend) continue;
    appends.push({ record, index, visibleTurnIndex });
    visibleTurnIndex += 1;
  }
  const candidates = inputIndices.map((index) => buildInputCandidate(records[index]!, index));
  const targets = appends.map((append) => buildAppendTarget(append));
  const byId = new Map<string, TurnInputCandidate[]>();
  const byContent = new Map<string | undefined, TurnInputCandidate[]>();
  const byKind = new Map<string, TurnInputCandidate[]>();
  const byNormalizedKind = new Map<unknown, TurnInputCandidate[]>();
  const withStringKind: TurnInputCandidate[] = [];
  for (const candidate of candidates) {
    if (candidate.idKey !== undefined) pushCandidate(byId, candidate.idKey, candidate);
    pushCandidate(byContent, candidate.contentKey, candidate);
    if (candidate.kindValid) {
      withStringKind.push(candidate);
      pushCandidate(byKind, candidate.kind as string, candidate);
    }
    pushCandidate(byNormalizedKind, candidate.normalizedKind, candidate);
  }

  const matches: WireTurnInputMatch[] = [];
  for (const target of targets) {
    const idBucket = target.idKey === undefined ? undefined : byId.get(target.idKey);
    const contentBucket = byContent.get(target.contentKey);
    const exact = selectCandidate(
      [idBucket, contentBucket],
      (candidate) => candidateMatches(candidate, target, true, allUserMessages),
    );
    const looseBucket = allUserMessages
      ? byNormalizedKind.get(target.normalizedKind)
      : target.kindValid
        ? target.kind === undefined
          ? withStringKind
          : byKind.get(target.kind)
        : undefined;
    const loose =
      exact ??
      selectCandidate(
        [idBucket, looseBucket],
        (candidate) => candidateMatches(candidate, target, false, allUserMessages),
      );
    if (loose !== undefined) loose.used = true;
    const inputIndex = loose?.index;
    matches.push({
      appendIndex: target.index,
      inputIndex,
      visibleTurnIndex: target.visibleTurnIndex,
      turnId: inputIndex === undefined ? undefined : turnIds.get(inputIndex),
    });
  }
  return matches;
}

interface TurnInputCandidate {
  readonly index: number;
  readonly prompt: boolean;
  readonly idKey: string | undefined;
  readonly kind: string | undefined;
  readonly kindValid: boolean;
  readonly normalizedKind: unknown;
  readonly contentKey: string | undefined;
  used: boolean;
}

interface TurnAppendTarget {
  readonly index: number;
  readonly visibleTurnIndex: number;
  readonly matchable: boolean;
  readonly idKey: string | undefined;
  readonly kind: string | undefined;
  readonly kindValid: boolean;
  readonly normalizedKind: unknown;
  readonly contentKey: string | undefined;
}

function pushCandidate<K>(
  index: Map<K, TurnInputCandidate[]>,
  key: K,
  candidate: TurnInputCandidate,
): void {
  const bucket = index.get(key);
  if (bucket === undefined) {
    index.set(key, [candidate]);
    return;
  }
  bucket.push(candidate);
}

function selectCandidate(
  buckets: readonly (readonly TurnInputCandidate[] | undefined)[],
  predicate: (candidate: TurnInputCandidate) => boolean,
): TurnInputCandidate | undefined {
  let best: TurnInputCandidate | undefined;
  for (const bucket of buckets) {
    if (bucket === undefined) continue;
    for (const candidate of bucket) {
      if (candidate.used || !predicate(candidate)) continue;
      if (best === undefined || candidate.index < best.index) best = candidate;
      break;
    }
  }
  return best;
}

function buildInputCandidate(record: WireRecord, index: number): TurnInputCandidate {
  const prompt = record.type === 'turn.prompt';
  const steer = record.type === 'turn.steer';
  const origin = wireRecordObject(record['origin']);
  const rawKind = origin?.['kind'];
  const idKey = prompt
    ? typeof record['promptId'] === 'string'
      ? record['promptId']
      : undefined
    : steer && typeof record['messageId'] === 'string'
      ? record['messageId']
      : undefined;
  return {
    index,
    prompt,
    idKey,
    kind: typeof rawKind === 'string' ? rawKind : undefined,
    kindValid: typeof rawKind === 'string',
    normalizedKind: wireTurnInputOriginKind(record['origin']),
    contentKey: JSON.stringify(record['input']),
    used: false,
  };
}

function buildAppendTarget(append: {
  readonly record: WireRecord;
  readonly index: number;
  readonly visibleTurnIndex: number;
}): TurnAppendTarget {
  const message = wireRecordObject(append.record['message']);
  const matchable =
    append.record.type === 'context.append_message' &&
    message !== undefined &&
    message['role'] === 'user';
  const rawKind = message === undefined ? undefined : wireRecordObject(message['origin'])?.['kind'];
  return {
    index: append.index,
    visibleTurnIndex: append.visibleTurnIndex,
    matchable,
    idKey:
      message !== undefined && typeof message['id'] === 'string' ? message['id'] : undefined,
    kind: typeof rawKind === 'string' ? rawKind : undefined,
    kindValid: rawKind === undefined || typeof rawKind === 'string',
    normalizedKind:
      message === undefined ? undefined : wireTurnInputOriginKind(message['origin']),
    contentKey: message === undefined ? undefined : JSON.stringify(message['content']),
  };
}

function candidateMatches(
  candidate: TurnInputCandidate,
  target: TurnAppendTarget,
  compareContent: boolean,
  anyOrigin: boolean,
): boolean {
  if (!target.matchable) return false;
  if (candidate.prompt && candidate.index >= target.index) return false;
  if (!anyOrigin) {
    if (!candidate.kindValid || !target.kindValid) return false;
    if (candidate.kind === 'user') {
      if (target.kind !== undefined && target.kind !== 'user') return false;
    } else if (candidate.kind !== target.kind) {
      return false;
    }
  }
  if (candidate.idKey !== undefined && target.idKey !== undefined) {
    return candidate.idKey === target.idKey;
  }
  if (anyOrigin && candidate.normalizedKind !== target.normalizedKind) return false;
  return !compareContent || candidate.contentKey === target.contentKey;
}

function isVisibleWireTurnInput(record: WireRecord): boolean {
  if (record.type !== 'turn.prompt' && record.type !== 'turn.steer') return false;
  const origin = wireRecordObject(record['origin']);
  switch (origin?.['kind']) {
    case 'user':
      return true;
    case 'skill_activation':
    case 'plugin_command':
      return origin?.['trigger'] === 'user-slash';
    case 'shell_command':
      return origin?.['phase'] === 'input';
    default:
      return false;
  }
}

export function isVisibleWireTurnAppend(record: WireRecord): boolean {
  if (record.type !== 'context.append_message') return false;
  const message = wireRecordObject(record['message']);
  if (message === undefined || message['role'] !== 'user') return false;
  const origin = wireRecordObject(message['origin']);
  switch (origin?.['kind']) {
    case undefined:
    case 'user':
      return true;
    case 'skill_activation':
    case 'plugin_command':
      return origin?.['trigger'] === 'user-slash';
    case 'shell_command':
      return origin?.['phase'] === 'input';
    default:
      return false;
  }
}

function wireTurnInputOriginKind(value: unknown): unknown {
  const origin = wireRecordObject(value);
  const kind = origin?.['kind'];
  if (
    (kind === 'skill_activation' || kind === 'plugin_command') &&
    typeof origin?.['trigger'] !== 'string'
  ) {
    return 'user';
  }
  if (kind === 'shell_command' && typeof origin?.['phase'] !== 'string') return 'user';
  return kind ?? 'user';
}

export function wireRecordObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
