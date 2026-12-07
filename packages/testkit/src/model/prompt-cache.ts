import { TestkitError } from '#/errors';
import { estimateTokens } from '#/model/emission';
import type { BuiltInLaneName } from '#/model/lanes';
import type { ProtocolName } from '#/model/types';

export type PromptRegion = 'params' | 'system' | 'tools' | 'messages';

export type CacheBreakPart = 'header' | 'history';

export interface PromptSegment {
  readonly region: PromptRegion;
  readonly label: string;
  readonly text: string;
  readonly fromModel?: boolean;
}

export interface PromptPrefix {
  readonly cacheKey?: string;
  readonly model?: string;
  readonly segments: readonly PromptSegment[];
}

export interface ObservedRequest {
  readonly request: number;
  readonly lane: string;
  readonly role: BuiltInLaneName;
  readonly protocol: ProtocolName;
  readonly agent?: string;
  readonly continues?: boolean;
  readonly compacts?: boolean;
}

export interface CacheBreakOptions {
  readonly at?: CacheBreakPart;
  readonly keepsBefore?: string;
}

export interface PromptDifferenceOptions {
  readonly keepsBefore?: string;
}

export interface PromptCacheLedgerOptions {
  readonly requireCacheKey?: boolean;
}

export interface PromptCacheBreak {
  readonly index: number;
  readonly region: PromptRegion;
  readonly part: CacheBreakPart;
  readonly previous: string;
  readonly next?: string;
  readonly detail: string;
}

export interface PromptCacheEntry extends ObservedRequest {
  readonly cacheKey?: string;
  readonly model?: string;
  readonly rejected: boolean;
  readonly totalTokens: number;
  readonly reusedTokens: number;
  readonly reusedFrom?: number;
  readonly baseline?: number;
  readonly break?: PromptCacheBreak;
  readonly explanation?: string;
}

interface Observation {
  readonly source: ObservedRequest;
  readonly cacheKey?: string;
  readonly model?: string;
  readonly segments: readonly PromptSegment[];
  readonly totalTokens: number;
  readonly reusedTokens: number;
  readonly reusedFrom?: number;
  rejected: boolean;
}

interface Comparison {
  readonly observation: Observation;
  readonly previous?: Observation;
  readonly baseline?: number;
  readonly break?: PromptCacheBreak;
  readonly allowance?: string;
}

interface Expectation {
  readonly reason: string;
  readonly at?: CacheBreakPart;
  readonly keepsBefore?: string;
  readonly declaredAfter: number;
}

interface DeclaredBreak {
  readonly baseline?: number;
  readonly part: CacheBreakPart;
  readonly detail: string;
  readonly reason: string;
}

interface Explained {
  readonly comparisons: readonly Comparison[];
  readonly explanations: ReadonlyMap<number, string>;
  readonly unexplained: readonly Comparison[];
  readonly misplaced: readonly string[];
  readonly unused: readonly Expectation[];
}

const AFTER_COMPACTION = 'the history restarts after compaction';
const PREFIX_COMPACTION = 'compaction summarizes a prefix of the last main request';
const KEYLESS_PROTOCOLS: ReadonlySet<ProtocolName> = new Set(['google']);
const UNKEYED_HINT = 'Requests without a prompt cache key carry nothing that tells conversations apart, so every such request to this model counts as one conversation; give each conversation its own model if the test runs several.';
const UNKEYED_REQUIRED = 'A provider reuses a cached prefix only under the key it was cached with, so every main request of a conversation must send one.';
const EXCERPT_BEFORE = 24;
const EXCERPT_AFTER = 48;

export function promptSegment(region: PromptRegion, label: string, value: unknown, fromModel = false): PromptSegment {
  const text = JSON.stringify(value) ?? '';
  return fromModel ? { region, label, text, fromModel } : { region, label, text };
}

export function pickedFields(record: Readonly<Record<string, unknown>>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => record[key] !== undefined).map((key) => [key, record[key]]));
}

export class PromptCacheLedger {
  private readonly observations: Observation[] = [];
  private readonly expectations: Expectation[] = [];
  private readonly allowances = new Map<number, string>();

  constructor(private readonly options: PromptCacheLedgerOptions = {}) {}

  observe(source: ObservedRequest, prefix: PromptPrefix): void {
    const thread: Thread = { protocol: source.protocol, cacheKey: prefix.cacheKey, model: prefix.model };
    let reusedCharacters = 0;
    let reusedFrom: number | undefined;
    for (const earlier of this.observations) {
      if (earlier.rejected || !sameThread(earlier, thread)) continue;
      const shared = sharedCharacters(earlier.segments, prefix.segments);
      if (shared <= reusedCharacters) continue;
      reusedCharacters = shared;
      reusedFrom = earlier.source.request;
    }
    this.observations.push({
      source,
      cacheKey: prefix.cacheKey,
      model: prefix.model,
      segments: prefix.segments,
      totalTokens: tokensOf(prefix.segments.reduce((total, segment) => total + segment.text.length, 0)),
      reusedTokens: tokensOf(reusedCharacters),
      reusedFrom,
      rejected: false,
    });
  }

  reject(request: number): void {
    const observation = this.observations.find((candidate) => candidate.source.request === request);
    if (observation !== undefined) observation.rejected = true;
  }

  reusedTokens(request: number): number {
    return this.observations.find((observation) => observation.source.request === request)?.reusedTokens ?? 0;
  }

  difference(first: number, second: number, options: PromptDifferenceOptions = {}): string | undefined {
    const before = this.observationOf(first);
    const after = this.observationOf(second);
    if (before.cacheKey !== after.cacheKey) return `the prompt cache key changed from ${String(before.cacheKey)} to ${String(after.cacheKey)}`;
    if (before.model !== after.model) return `the model changed from ${String(before.model)} to ${String(after.model)}`;
    const found = breakBetween(before.segments, after.segments);
    if (options.keepsBefore !== undefined) {
      const kept = lastMessageWith(before.segments, options.keepsBefore);
      if (kept === -1) return `request #${String(first)} has no history message with ${JSON.stringify(options.keepsBefore)}`;
      return found !== undefined && found.index < kept ? found.detail : undefined;
    }
    if (found !== undefined) return found.detail;
    const added = after.segments[before.segments.length];
    return added === undefined ? undefined : `${added.label} was added`;
  }

  expect(reason: string, options: CacheBreakOptions): void {
    this.expectations.push({ reason, at: options.at, keepsBefore: options.keepsBefore, declaredAfter: this.observations.length });
  }

  allow(request: number, reason: string): void {
    this.allowances.set(request, reason);
  }

  entries(): readonly PromptCacheEntry[] {
    const { comparisons, explanations } = this.explain();
    return comparisons.map(({ observation, baseline, break: found }) => {
      const { source, segments: _segments, ...rest } = observation;
      const entry: PromptCacheEntry = { ...source, ...rest, baseline, break: found };
      const explanation = explanations.get(source.request);
      return explanation === undefined ? entry : { ...entry, explanation };
    });
  }

  problems(): readonly string[] {
    const { unexplained, misplaced, unused } = this.explain();
    return [
      ...this.unkeyedProblems(),
      ...unexplained.map(describeUnexplained),
      ...misplaced,
      ...unused.map(({ reason, at }) => `expected a prompt cache break${at === undefined ? '' : ` in the ${at}`} (${reason}), but no later request made one`),
    ];
  }

  private observationOf(request: number): Observation {
    const observation = this.observations.find((candidate) => candidate.source.request === request);
    if (observation === undefined) throw new TestkitError(`The prompt cache check has not seen request #${String(request)}`);
    return observation;
  }

  private unkeyedProblems(): readonly string[] {
    if (this.options.requireCacheKey !== true) return [];
    return this.observations
      .filter(({ source, cacheKey, rejected }) => source.role === 'main' && !rejected && cacheKey === undefined && !KEYLESS_PROTOCOLS.has(source.protocol))
      .map(({ source }) => `request #${source.request} (${source.lane}) is a main request without a prompt cache key. ${UNKEYED_REQUIRED}`);
  }

  private compare(): readonly Comparison[] {
    const continued = new Set<Observation>();
    return this.observations.map((observation, position) => {
      const role = observation.source.role;
      if (role === 'side') return { observation };
      const thread = threadOf(observation);
      const earlier = this.observations.slice(0, position).filter((candidate) => !candidate.rejected);
      const pool = earlier.filter((candidate) => sameThread(candidate, thread));
      if (role === 'subagent') {
        const continues = observation.source.continues === true;
        const own = continues ? previousStepOf(observation, pool, continued) : supersededHeadOf(observation, pool, continued);
        if (own !== undefined && !observation.rejected) continued.add(own);
        if (continues) return own === undefined ? { observation } : compared(observation, own);
        if (observation.source.compacts === true) return { observation };
        return newTurnComparison(observation, pool, earlier);
      }
      const baseline = pool.findLast((candidate) => candidate.source.role === 'main');
      if (baseline === undefined) return { observation };
      const comparison = compared(observation, baseline);
      const compactedSinceBaseline = earlier.some(
        (candidate) => sameConversation(candidate, thread) && candidate.source.role === 'compaction' && candidate.source.request > baseline.source.request,
      );
      const restartsAfterCompaction = comparison.break?.part === 'history' && compactedSinceBaseline;
      if (restartsAfterCompaction) return { ...comparison, allowance: AFTER_COMPACTION };
      if (role === 'compaction' && isPrefixCompaction(observation, baseline, comparison.break)) {
        return { ...comparison, allowance: PREFIX_COMPACTION };
      }
      return comparison;
    });
  }

  private explain(): Explained {
    const comparisons = this.compare();
    const remaining = [...this.expectations];
    const explanations = new Map<number, string>();
    const declared: DeclaredBreak[] = [];
    const unexplained: Comparison[] = [];
    const misplaced: string[] = [];
    comparisons.forEach((comparison, position) => {
      const found = comparison.break;
      const request = comparison.observation.source.request;
      if (found === undefined || comparison.observation.rejected) return;
      const allowance = comparison.allowance ?? this.allowances.get(request);
      if (allowance !== undefined) {
        explanations.set(request, allowance);
        return;
      }
      const seen = declared.find((earlier) => earlier.baseline === comparison.baseline && earlier.part === found.part && earlier.detail === found.detail);
      if (seen !== undefined) {
        explanations.set(request, seen.reason);
        return;
      }
      const index = remaining.findIndex(
        (expectation) => expectation.declaredAfter <= position && (expectation.at === undefined || expectation.at === found.part),
      );
      const expectation = remaining[index];
      if (expectation === undefined) {
        unexplained.push(comparison);
        return;
      }
      remaining.splice(index, 1);
      const early = expectation.keepsBefore === undefined ? undefined : breaksTooEarly(comparison, found, expectation.keepsBefore);
      if (early !== undefined) {
        misplaced.push(`${early} The break was declared for: ${expectation.reason}.`);
        return;
      }
      explanations.set(request, expectation.reason);
      declared.push({ baseline: comparison.baseline, part: found.part, detail: found.detail, reason: expectation.reason });
    });
    return { comparisons, explanations, unexplained, misplaced, unused: remaining };
  }
}

interface Thread {
  readonly protocol: ProtocolName;
  readonly cacheKey?: string;
  readonly model?: string;
}

function threadOf(observation: Observation): Thread {
  return { protocol: observation.source.protocol, cacheKey: observation.cacheKey, model: observation.model };
}

function sameConversation(observation: Observation, thread: Thread): boolean {
  return observation.source.protocol === thread.protocol && observation.cacheKey === thread.cacheKey;
}

function sameThread(observation: Observation, thread: Thread): boolean {
  return sameConversation(observation, thread) && observation.model === thread.model;
}

function compared(observation: Observation, previous: Observation): Comparison {
  return { observation, previous, baseline: previous.source.request, break: breakBetween(previous.segments, observation.segments) };
}

function compactedSince(baseline: Observation, pool: readonly Observation[]): boolean {
  const history = historyOf(baseline);
  return pool.some(
    (candidate) =>
      candidate.source.request > baseline.source.request &&
      (candidate.source.role === 'compaction' || candidate.source.compacts === true) &&
      sharedSegments(history, historyOf(candidate)) === history.length,
  );
}

function newTurnComparison(observation: Observation, pool: readonly Observation[], earlier: readonly Observation[]): Comparison {
  const history = historyOf(observation);
  const replyEnd = history.findLastIndex((segment) => segment.fromModel === true);
  if (replyEnd === -1) return { observation };
  let replyStart = replyEnd;
  while (replyStart > 0 && history[replyStart - 1]?.fromModel === true) replyStart -= 1;
  const beforeReply = history.slice(0, replyStart);
  const producedReply = (candidate: Observation): boolean => isConversationStep(candidate) && sameSegments(historyOf(candidate), beforeReply);
  const producer = pool.findLast(producedReply);
  if (producer !== undefined) return compared(observation, producer);
  const { protocol } = observation.source;
  if (earlier.some((candidate) => candidate.source.protocol === protocol && candidate.cacheKey === observation.cacheKey && producedReply(candidate))) {
    return { observation };
  }
  const steps = pool.filter(isConversationStep);
  const header = headerOf(observation);
  const closest = mostSharedHistory(observation, steps) ?? steps.findLast((candidate) => sameSegments(headerOf(candidate), header));
  if (closest === undefined) return { observation };
  const comparison = compared(observation, closest);
  return comparison.break?.part === 'history' && compactedSince(closest, pool) ? { ...comparison, allowance: AFTER_COMPACTION } : comparison;
}

function isConversationStep({ source }: Observation): boolean {
  return (source.role === 'main' || source.role === 'subagent') && source.compacts !== true;
}

function historyOf(observation: Observation): readonly PromptSegment[] {
  return observation.segments.filter((segment) => segment.region === 'messages');
}

function headerOf(observation: Observation): readonly PromptSegment[] {
  return observation.segments.filter((segment) => segment.region !== 'messages');
}

function isPrefixCompaction(
  observation: Observation,
  baseline: Observation,
  found: PromptCacheBreak | undefined,
): boolean {
  if (found === undefined || found.part !== 'history') return false;
  if (!sameSegments(headerOf(observation), headerOf(baseline))) return false;
  const replaced = baseline.segments[found.index];
  if (replaced === undefined) return false;
  const replacedItem = historyItemOf(replaced.label);
  if (replacedItem === undefined || replacedItem.role === 'user') return false;
  const trailing = observation.segments.slice(found.index);
  const indexes = new Set<string>();
  let role: string | undefined;
  for (const segment of trailing) {
    const item = historyItemOf(segment.label);
    if (item === undefined) return false;
    indexes.add(item.index);
    role ??= item.role;
  }
  if (indexes.size !== 1 || role !== 'user') return false;
  const index = [...indexes][0]!;
  const observationItem = historyOf(observation).filter((segment) => historyItemOf(segment.label)?.index === index);
  const baselineItem = baseline.segments
    .slice(0, found.index)
    .filter((segment) => historyItemOf(segment.label)?.index === index);
  return baselineItem.every((segment, position) => {
    const counterpart = observationItem[position];
    return counterpart !== undefined && sameSegment(segment, counterpart);
  });
}

function historyItemOf(label: string): { readonly index: string; readonly role: string } | undefined {
  const match = /^(?:messages|contents|input)\[(\d+)\] (\S+)/.exec(label);
  return match === null ? undefined : { index: match[1]!, role: match[2]! };
}

function sameSegments(previous: readonly PromptSegment[], next: readonly PromptSegment[]): boolean {
  return previous.length === next.length && sharedSegments(previous, next) === next.length;
}

function supersededHeadOf(observation: Observation, pool: readonly Observation[], continued: ReadonlySet<Observation>): Observation | undefined {
  return headsOf(observation, pool, continued).findLast(
    (earlier) => earlier.segments.length < observation.segments.length && breakBetween(earlier.segments, observation.segments) === undefined,
  );
}

function headsOf(observation: Observation, pool: readonly Observation[], continued: ReadonlySet<Observation>): readonly Observation[] {
  return pool.filter((earlier) => earlier.source.role === 'subagent' && earlier.source.agent === observation.source.agent && !continued.has(earlier));
}

function previousStepOf(observation: Observation, pool: readonly Observation[], continued: ReadonlySet<Observation>): Observation | undefined {
  const candidates = pool.filter((earlier) => earlier.source.role === 'subagent' && earlier.source.agent === observation.source.agent);
  const heads = headsOf(observation, pool, continued);
  const extended = heads.findLast((earlier) => breakBetween(earlier.segments, observation.segments) === undefined);
  return extended ?? mostSharedHistory(observation, heads) ?? mostSharedHistory(observation, candidates);
}

function mostSharedHistory(observation: Observation, candidates: readonly Observation[]): Observation | undefined {
  const history = historyOf(observation);
  let best: Observation | undefined;
  let bestShared = 0;
  for (const earlier of candidates) {
    const shared = sharedSegments(historyOf(earlier), history);
    if (shared === 0 || shared < bestShared) continue;
    best = earlier;
    bestShared = shared;
  }
  return best;
}

function sharedSegments(previous: readonly PromptSegment[], next: readonly PromptSegment[]): number {
  let shared = 0;
  while (shared < previous.length && shared < next.length && sameSegment(previous[shared]!, next[shared]!)) shared += 1;
  return shared;
}

function sharedCharacters(previous: readonly PromptSegment[], next: readonly PromptSegment[]): number {
  let shared = 0;
  for (let index = 0; index < previous.length && index < next.length; index += 1) {
    if (!sameSegment(previous[index]!, next[index]!)) break;
    shared += previous[index]!.text.length;
  }
  return shared;
}

function breakBetween(previous: readonly PromptSegment[], next: readonly PromptSegment[]): PromptCacheBreak | undefined {
  const index = previous.findIndex((segment, position) => {
    const counterpart = next[position];
    return counterpart === undefined || !sameSegment(segment, counterpart);
  });
  const before = previous[index];
  if (before === undefined) return undefined;
  const after = next[index];
  return {
    index,
    region: before.region,
    part: before.region === 'messages' ? 'history' : 'header',
    previous: before.label,
    next: after?.label,
    detail: describeChange(previous, next, index),
  };
}

function sameSegment(previous: PromptSegment, next: PromptSegment): boolean {
  return previous.region === next.region && previous.text === next.text;
}

function describeChange(previous: readonly PromptSegment[], next: readonly PromptSegment[], index: number): string {
  const before = previous[index]!;
  const after = next[index];
  if (after === undefined) return `${before.label} is missing`;
  if (after.region !== before.region) {
    return countIn(next, before.region) < countIn(previous, before.region)
      ? `${before.label} is missing`
      : `${after.label} was inserted before ${before.label}`;
  }
  if (after.label !== before.label) return `${before.label} became ${after.label}`;
  let start = 0;
  while (start < before.text.length && start < after.text.length && before.text[start] === after.text[start]) start += 1;
  const from = Math.max(0, start - EXCERPT_BEFORE);
  const excerpt = (text: string): string =>
    `${from > 0 ? '…' : ''}${text.slice(from, start + EXCERPT_AFTER)}${text.length > start + EXCERPT_AFTER ? '…' : ''}`;
  return `${before.label} changed from ${excerpt(before.text)} to ${excerpt(after.text)}`;
}

function countIn(segments: readonly PromptSegment[], region: PromptRegion): number {
  return segments.filter((segment) => segment.region === region).length;
}

function lastMessageWith(segments: readonly PromptSegment[], text: string): number {
  const needle = JSON.stringify(text).slice(1, -1);
  const found = segments.findLastIndex((segment) => segment.region === 'messages' && segment.text.includes(needle));
  const label = segments[found]?.label;
  if (label === undefined) return found;
  const message = segments.findLastIndex((segment, index) => index < found && segment.region === 'messages' && label.startsWith(`${segment.label} `));
  return message === -1 ? found : message;
}

function breaksTooEarly(comparison: Comparison, found: PromptCacheBreak, keepsBefore: string): string | undefined {
  const { observation, previous, baseline } = comparison;
  const kept = lastMessageWith(previous?.segments ?? [], keepsBefore);
  const head = `request #${observation.source.request} (${observation.source.lane}) breaks the prompt cache of request #${baseline}`;
  if (kept === -1) return `${head}, but request #${baseline} has no history message with ${JSON.stringify(keepsBefore)}, so the break cannot be checked against it.`;
  if (found.index >= kept) return undefined;
  const keptLabel = previous?.segments[kept]?.label;
  return `${head} at ${found.previous}, before ${keptLabel} with ${JSON.stringify(keepsBefore)}: ${found.detail}. Everything before that message must stay as it was.`;
}

function describeUnexplained({ observation, baseline, break: found }: Comparison): string {
  const key = observation.cacheKey === undefined ? 'without a prompt cache key' : `under prompt cache key ${JSON.stringify(observation.cacheKey)}`;
  return [
    `request #${observation.source.request} (${observation.source.lane}) does not extend request #${baseline} ${key}: ${found?.detail}.`,
    `It reuses ${observation.reusedTokens} of ${observation.totalTokens} estimated tokens.`,
    ...(observation.cacheKey === undefined ? [UNKEYED_HINT] : []),
    'Declare an intended break with model.expectCacheBreak(reason) before the request that makes it.',
  ].join(' ');
}

function tokensOf(characters: number): number {
  return characters === 0 ? 0 : estimateTokens(characters);
}
