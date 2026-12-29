import {
  bashCommandTextFromArg,
  isBenignExitOne,
  normalizeToolName,
  summarizeActivity as summarizeActivityBase,
  summarizeLive as summarizeLiveBase,
  type ActivitySummary,
  type ActivitySummaryItem,
  type ActivitySummaryTool,
  type LiveSummary,
  type SummaryClause,
  type SummaryFragment,
} from '../../core/lib';
import type { ToolCall } from '../../core/client/types';
import type { Translator } from '../../core/contracts';
import { browserToolFailed } from '../chat/tool-calls/browserToolPresentation';
import { browserClauseProvider } from '../chat/tool-calls/browserActivity';
import type { BrowserToolContext } from '../chat/tool-calls/browserToolPresentation';

export type {
  ActivitySummary,
  ActivitySummaryItem,
  ActivitySummaryTool,
  LiveSummary,
  SummaryClause,
  SummaryFragment,
  SummaryTone,
} from '../../core/lib';

export interface ActivityBrowserOptions {
  contextOf?: (tool: ToolCall) => BrowserToolContext | undefined;
  recovered?: ReadonlySet<object>;
}

function plainOf(clauses: readonly SummaryClause[]): string {
  return clauses.map((c) => c.title ?? c.fragments.map((f) => f.text).join('')).join(' · ');
}

function toolCounts(items: readonly ActivitySummaryItem[], recovered?: ReadonlySet<object>): { total: number; running: number; done: number; errors: number } {
  let total = 0;
  let running = 0;
  let errors = 0;
  for (const item of items) {
    if (item.kind !== 'tool') continue;
    total++;
    if (item.tool.status === 'running') running++;
    if (toolFailed(item.tool, recovered)) errors++;
  }
  return { total, running, done: total - running, errors };
}

function toolFailed(tool: ActivitySummaryTool, recovered?: ReadonlySet<object>): boolean {
  if (recovered?.has(tool)) return false;
  if (normalizeToolName(tool.name) === 'bash' && isBenignExitOne(bashCommandTextFromArg(tool.arg), tool.output ?? [])) return false;
  if (tool.status === 'error') return true;
  return browserToolFailed(tool as unknown as ToolCall);
}

export function summarizeActivity(
  t: Translator,
  items: ActivitySummaryItem[],
  opts: { durationMs?: number; locale?: string; browser?: ActivityBrowserOptions } = {},
): ActivitySummary {
  const detail = summarizeActivityBase(t, items, {
    locale: opts.locale,
    providers: [browserClauseProvider(t, opts.browser)],
  }).detail;
  const counts = toolCounts(items, opts.browser?.recovered);
  const fragments: SummaryFragment[] = [];
  if (counts.total > 0) {
    fragments.push({ text: t('tools.activity.summaryCount', { count: counts.total }), tone: 'normal' });
    if (counts.errors > 0) fragments.push({ text: t('tools.activity.failedClause', { count: counts.errors }), tone: 'normal' });
  }
  const clauses: SummaryClause[] = fragments.length > 0 ? [{ fragments }] : [];
  return { clauses, plain: plainOf(clauses), hasError: counts.errors > 0, detail };
}

export function summarizeLive(
  t: Translator,
  items: ActivitySummaryItem[],
  current: ActivitySummaryItem | null,
  browser?: ActivityBrowserOptions,
): LiveSummary {
  const base = summarizeLiveBase(t, items, current, [browserClauseProvider(t, browser)]);
  const counts = toolCounts(items, browser?.recovered);
  const done: SummaryClause[] = counts.total > 0
    ? [{ fragments: [{ text: t('tools.activity.progressDone', { done: counts.done, total: counts.total }), tone: 'faint' }] }]
    : [];
  const currentClause = base.current ?? null;
  const plain = plainOf(currentClause ? [currentClause, ...done] : done);
  return { current: currentClause, done, plain, detail: base.detail };
}
