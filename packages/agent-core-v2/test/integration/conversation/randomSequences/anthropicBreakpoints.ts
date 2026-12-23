import type { FakeModel, PromptCacheEntry } from '@moonshot-ai/testkit/model';

export const LOOKBACK_BLOCKS = 20;

interface AnthropicBody {
  readonly messages?: readonly { readonly content?: string | readonly { readonly cache_control?: unknown }[] }[];
}

export interface BreakpointFindings {
  readonly problems: readonly string[];
  readonly notes: readonly string[];
}

export function messageBreakpoint(body: unknown): number | undefined {
  let position = 0;
  let marked: number | undefined;
  for (const message of (body as AnthropicBody).messages ?? []) {
    const blocks = typeof message.content === 'string' ? [{}] : (message.content ?? []);
    for (const block of blocks) {
      if (block.cache_control !== undefined) marked = position;
      position += 1;
    }
  }
  return marked;
}

export function breakpointFindings(model: FakeModel, entries: readonly PromptCacheEntry[]): BreakpointFindings {
  const problems: string[] = [];
  const notes: string[] = [];
  for (const entry of entries) {
    if (entry.protocol !== 'anthropic' || entry.role !== 'main' || entry.rejected || entry.baseline === undefined || entry.break !== undefined) continue;
    const before = messageBreakpoint(model.request(entry.baseline).body);
    if (before === undefined) continue;
    const after = messageBreakpoint(model.request(entry.request).body);
    const pair = `request #${String(entry.request)} continues request #${String(entry.baseline)}`;
    if (after === undefined) {
      problems.push(`${pair}, but drops the cache breakpoint that #${String(entry.baseline)} put on message block ${String(before)}`);
    } else if (after < before) {
      problems.push(`${pair}, but moves the cache breakpoint back from message block ${String(before)} to ${String(after)}`);
    } else if (after - before > LOOKBACK_BLOCKS) {
      notes.push(`${pair} and puts its cache breakpoint ${String(after - before)} message blocks after the one of #${String(entry.baseline)}, past the ${String(LOOKBACK_BLOCKS)}-block lookback`);
    }
  }
  return { problems, notes };
}
