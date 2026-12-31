
import type { Translator } from '../contracts';
import { BROWSER_TOOL_NAME } from './browserToolName';
import { formatDuration } from './formatDuration';
import { normalizeToolName } from './normalizeToolName';
import { bashCommandTextFromArg, isBenignExitOne, programFromBashArg } from './shellCommandLabel';
import { activityToolSummary, toolFilePath } from './toolText';

export interface ActivitySummaryTool {
  name: string;
  arg: string;
  status: 'ok' | 'running' | 'error' | 'cancelled';
  id?: string;
  output?: readonly string[];
}

export type ActivitySummaryItem =
  | { kind: 'thinking' }
  | { kind: 'tool'; tool: ActivitySummaryTool }
  | { kind: 'notification'; items: readonly unknown[] };

export type SummaryTone = 'normal' | 'faint';

export interface SummaryFragment {
  text: string;
  tone: SummaryTone;
}

export interface SummaryClause {
  fragments: SummaryFragment[];
  title?: string;
}

export interface ActivitySummary {
  clauses: SummaryClause[];
  headline: SummaryClause[];
  capped: boolean;
  plain: string;
  hasError: boolean;
  detail?: string;
}

export interface LiveSummary {
  current: SummaryClause | null;
  done: SummaryClause[];
  shown: SummaryClause[];
  capped: boolean;
  plain: string;
  detail?: string;
}

export interface ActivityClauseProvider {
  readonly kind: string;
  done(tools: readonly ActivitySummaryTool[], live: boolean): SummaryClause[] | undefined;
  doing?(tool: ActivitySummaryTool, finished: readonly ActivitySummaryTool[]): string | undefined;
  tail?(tools: readonly ActivitySummaryTool[], live: boolean): SummaryClause | undefined;
  detail?(tools: readonly ActivitySummaryTool[]): string | undefined;
}

const OTHER_KIND = 'other';
const MERGED_KINDS: Readonly<Record<string, string>> = { glob: 'grep' };
const KIND_WEIGHTS: Readonly<Record<string, number>> = { edit: 0, write: 0, bash: 1, browser: 2, web_fetch: 3, search: 3, read: 4, grep: 5, ls: 6 };
const OTHER_WEIGHT = 7;
const NOTIFICATION_WEIGHT = 8;
const REST_WEIGHT = 9;
const HEADLINE_LIMIT = 3;
const FILE_KINDS = new Set(['read', 'edit', 'write']);

interface WeightedClause {
  clause: SummaryClause;
  weight: number;
  kind?: string;
}
const TYPED_KINDS = new Set(['read', 'bash', 'grep', 'search', 'glob', 'ls', 'web_fetch', 'edit', 'write', 'browser']);

function clauseKind(name: string): string {
  if (name === BROWSER_TOOL_NAME) return 'browser';
  const kind = normalizeToolName(name);
  return kind === 'multi_edit' ? 'edit' : kind;
}

interface KindAcc {
  count: number;
  errors: number;
  tools: ActivitySummaryTool[];
}

interface Aggregate {
  order: string[];
  byKind: Map<string, KindAcc>;
  notifications: number;
}

function isSoftBashExit(tool: ActivitySummaryTool): boolean {
  if (clauseKind(tool.name) !== 'bash') return false;
  return isBenignExitOne(bashCommandTextFromArg(tool.arg), tool.output ?? []);
}

function aggregate(
  items: ActivitySummaryItem[],
  providers: readonly ActivityClauseProvider[],
): Aggregate {
  const order: string[] = [];
  const byKind = new Map<string, KindAcc>();
  let notifications = 0;
  for (const item of items) {
    if (item.kind === 'thinking') continue;
    if (item.kind === 'notification') {
      notifications += item.items.length;
      continue;
    }
    const toolKind = clauseKind(item.tool.name);
    const typed = TYPED_KINDS.has(toolKind) || providerFor(providers, toolKind) ? toolKind : OTHER_KIND;
    const kind = MERGED_KINDS[typed] ?? typed;
    let acc = byKind.get(kind);
    if (!acc) {
      acc = { count: 0, errors: 0, tools: [] };
      byKind.set(kind, acc);
      order.push(kind);
    }
    acc.count++;
    acc.tools.push(item.tool);
    if (item.tool.status === 'error' && !isSoftBashExit(item.tool)) acc.errors++;
  }
  return { order, byKind, notifications };
}

function weightOf(kind: string): number {
  return KIND_WEIGHTS[kind] ?? OTHER_WEIGHT;
}

function doneClauses(
  t: Translator,
  { order, byKind, notifications }: Aggregate,
  providers: readonly ActivityClauseProvider[],
  live: boolean,
): WeightedClause[] {
  const tone: SummaryTone = live ? 'faint' : 'normal';
  const entries: WeightedClause[] = [];
  for (const kind of order) {
    const acc = byKind.get(kind);
    if (!acc) continue;
    const provided = providerFor(providers, kind)?.done(acc.tools, live);
    if (provided) {
      for (const clause of provided) entries.push({ clause, weight: weightOf(kind), kind });
      continue;
    }
    if (kind === OTHER_KIND) continue;
    const fragments: SummaryFragment[] = [{ text: doneClauseText(t, kind, acc), tone }];
    if (acc.errors > 0) fragments.push(failedFragment(t, acc.errors, tone));
    entries.push({ clause: { fragments }, weight: weightOf(kind), kind });
  }
  for (const kind of order) {
    const tail = providerFor(providers, kind)?.tail?.(byKind.get(kind)?.tools ?? [], live);
    if (tail) entries.push({ clause: tail, weight: weightOf(kind) + 0.5, kind });
  }
  const other = byKind.get(OTHER_KIND);
  if (other) {
    const alone = entries.length === 0;
    const fragments = restFragments(t, other.count, other.errors, alone, tone);
    entries.push({ clause: { fragments }, weight: alone ? OTHER_WEIGHT : REST_WEIGHT, kind: OTHER_KIND });
  }
  if (notifications > 0) {
    const text = t('tools.group.notifications', { count: notifications });
    entries.push({ clause: { fragments: [{ text, tone }] }, weight: NOTIFICATION_WEIGHT });
  }
  return entries
    .map((entry, index) => ({ entry, index }))
    .toSorted((a, b) => a.entry.weight - b.entry.weight || a.index - b.index)
    .map(({ entry }) => entry);
}

function capClauses(
  t: Translator,
  entries: readonly WeightedClause[],
  { byKind }: Aggregate,
  limit: number,
  tone: SummaryTone,
): { shown: SummaryClause[]; capped: boolean } {
  const ranked = entries.filter((entry) => entry.kind !== OTHER_KIND);
  if (ranked.length === 0) return { shown: entries.map((entry) => entry.clause), capped: false };
  const restOf = (kept: readonly WeightedClause[]): { count: number; errors: number } => {
    const keptKinds = new Set(kept.map((entry) => entry.kind));
    let count = 0;
    let errors = 0;
    for (const [kind, acc] of byKind) {
      if (keptKinds.has(kind)) continue;
      count += acc.count;
      errors += acc.errors;
    }
    return { count, errors };
  };
  const full = ranked.slice(0, limit);
  const kept = restOf(full).count === 0 ? full : ranked.slice(0, limit - 1);
  const rest = restOf(kept);
  const shown = kept.map((entry) => entry.clause);
  if (rest.count > 0) shown.push({ fragments: restFragments(t, rest.count, rest.errors, false, tone) });
  return { shown, capped: kept.length < entries.length };
}

function providerFor(providers: readonly ActivityClauseProvider[], kind: string): ActivityClauseProvider | undefined {
  return providers.find((provider) => provider.kind === kind);
}

function detailText(providers: readonly ActivityClauseProvider[], order: string[], byKind: Map<string, KindAcc>): string | undefined {
  const lines = order.flatMap((kind) => {
    const line = providerFor(providers, kind)?.detail?.(byKind.get(kind)?.tools ?? []);
    return line ? [line] : [];
  });
  return lines.length > 0 ? lines.join('\n') : undefined;
}

const filePathCache = new WeakMap<ActivitySummaryTool, { arg: string; path: string | undefined }>();

function cachedFilePath(tool: ActivitySummaryTool): string | undefined {
  const hit = filePathCache.get(tool);
  if (hit && hit.arg === tool.arg) return hit.path;
  const path = toolFilePath(tool.arg);
  filePathCache.set(tool, { arg: tool.arg, path });
  return path;
}

function fileCount(tools: readonly ActivitySummaryTool[]): number {
  const paths = new Set<string>();
  let unnamed = 0;
  for (const tool of tools) {
    const path = cachedFilePath(tool);
    if (path === undefined) unnamed++;
    else paths.add(path);
  }
  return paths.size + unnamed;
}

function doneClauseText(t: Translator, kind: string, acc: KindAcc): string {
  if (FILE_KINDS.has(kind)) return t(`tools.group.typed.${kind}.done`, { count: fileCount(acc.tools) });
  return t(`tools.group.typed.${kind}.done`, { count: acc.count });
}

function restFragments(t: Translator, count: number, errors: number, alone: boolean, tone: SummaryTone): SummaryFragment[] {
  const text = alone ? t('tools.group.countOnly', { count }) : t('tools.group.countOther', { count });
  const fragments: SummaryFragment[] = [{ text, tone }];
  if (errors > 0) fragments.push(failedFragment(t, errors, tone));
  return fragments;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLocaleLowerCase() + text.slice(1);
}

function continued(clause: SummaryClause): SummaryClause {
  const [first, ...rest] = clause.fragments;
  if (!first) return clause;
  return {
    ...clause,
    fragments: [{ ...first, text: lowerFirst(first.text) }, ...rest],
    ...(clause.title === undefined ? {} : { title: lowerFirst(clause.title) }),
  };
}

function inSentence(clauses: readonly SummaryClause[], opensSentence = true): SummaryClause[] {
  return clauses.map((clause, index) => (index === 0 && opensSentence ? clause : continued(clause)));
}

function plainText(t: Translator, clauses: SummaryClause[]): string {
  return clauses.map((c) => c.title ?? c.fragments.map((f) => f.text).join('')).join(t('tools.group.separator'));
}

function failedFragment(t: Translator, count: number, tone: SummaryTone): SummaryFragment {
  return { text: t('tools.activity.failedClause', { count }), tone };
}

export function summarizeActivity(
  t: Translator,
  items: ActivitySummaryItem[],
  opts: { durationMs?: number; locale?: string; providers?: readonly ActivityClauseProvider[] } = {},
): ActivitySummary {
  const providers = opts.providers ?? [];
  const aggregated = aggregate(items, providers);
  const entries = doneClauses(t, aggregated, providers, false);
  const clauses = entries.map((entry) => entry.clause);
  const { shown: headline, capped } = capClauses(t, entries, aggregated, HEADLINE_LIMIT, 'normal');
  const hasError = [...aggregated.byKind.values()].some((acc) => acc.errors > 0);
  if (opts.durationMs !== undefined) {
    const span = formatDuration(opts.durationMs, opts.locale ?? 'en');
    if (span) {
      const clause: SummaryClause = { fragments: [{ text: span, tone: 'faint' }] };
      clauses.push(clause);
      headline.push(clause);
    }
  }
  return {
    clauses: inSentence(clauses),
    headline: inSentence(headline),
    capped,
    plain: plainText(t, inSentence(clauses)),
    hasError,
    detail: detailText(providers, aggregated.order, aggregated.byKind),
  };
}

function currentClause(
  t: Translator,
  current: Exclude<ActivitySummaryItem, { kind: 'notification' }>,
  providers: readonly ActivityClauseProvider[],
  finished: Map<string, KindAcc>,
): SummaryClause {
  if (current.kind === 'thinking') {
    return { fragments: [{ text: t('thinking.streaming'), tone: 'normal' }] };
  }
  const kind = clauseKind(current.tool.name);
  const provided = providerFor(providers, kind)?.doing?.(current.tool, finished.get(kind)?.tools ?? []);
  if (provided) return { fragments: [{ text: provided, tone: 'normal' }] };
  if (kind === 'browser') return { fragments: [{ text: t('tools.activity.doing.browser'), tone: 'normal' }] };
  if (kind === 'bash') {
    const program = programFromBashArg(current.tool.arg);
    const text = program && program !== 'shell'
      ? t('tools.activity.doing.bashProgram', { program })
      : t('tools.activity.doing.bash');
    return { fragments: [{ text, tone: 'normal' }] };
  }
  const stripCreatedChip = (value: string): string => {
    if (kind !== 'write') return value;
    const chip = t('tools.chip.created');
    return value.endsWith(chip) ? value.slice(0, value.length - chip.length).trimEnd() : value;
  };
  const subject = stripCreatedChip(activityToolSummary(t, current.tool.name, current.tool.arg));
  if (!TYPED_KINDS.has(kind)) return { fragments: [{ text: t('tools.activity.busy'), tone: 'normal' }] };
  if (!subject) return { fragments: [{ text: t(`tools.activity.doingBare.${kind}`), tone: 'normal' }] };
  const titleSubject = stripCreatedChip(activityToolSummary(t, current.tool.name, current.tool.arg, true));
  const text = t(`tools.activity.doing.${kind}`, { subject });
  const title = titleSubject && titleSubject !== subject ? t(`tools.activity.doing.${kind}`, { subject: titleSubject }) : undefined;
  return { fragments: [{ text, tone: 'normal' }], ...(title ? { title } : {}) };
}

export function summarizeLive(
  t: Translator,
  items: ActivitySummaryItem[],
  current: ActivitySummaryItem | null,
  providers: readonly ActivityClauseProvider[] = [],
): LiveSummary {
  const rest = items.filter(
    (item) => item !== current && !(item.kind === 'tool' && item.tool.status === 'running'),
  );
  const aggregated = aggregate(rest, providers);
  const entries = doneClauses(t, aggregated, providers, true);
  const done = entries.map((entry) => entry.clause);
  const currentC = current === null || current.kind === 'notification' ? null : currentClause(t, current, providers, aggregated.byKind);
  const limit = currentC ? HEADLINE_LIMIT - 1 : HEADLINE_LIMIT;
  const everything = aggregate(items, providers);
  const { shown, capped } = capClauses(t, entries, aggregated, limit, 'faint');
  return {
    current: currentC,
    done: inSentence(done, currentC === null),
    shown: inSentence(shown, currentC === null),
    capped,
    plain: plainText(t, inSentence(currentC ? [currentC, ...done] : done)),
    detail: detailText(providers, everything.order, everything.byKind),
  };
}
