import type { PromptCacheEntry } from '@moonshot-ai/testkit/model';

export const REBUILD_COVERAGE = 'prompt-cache-rebuilds';

export interface Rebuild {
  readonly step: string;
  readonly before: number;
  readonly after: number;
}

export interface RebuildCoverage {
  readonly rebuilds: number;
  readonly seen: readonly string[];
  readonly compared: readonly string[];
}

export function uncomparedRebuilds(entries: readonly PromptCacheEntry[], rebuilds: readonly Rebuild[]): Rebuild[] {
  return rebuilds.filter((rebuild) => hadHistoryBefore(entries, rebuild) && comparisonAcross(entries, rebuild) === undefined);
}

export function rebuildCoverage(
  entries: readonly PromptCacheEntry[],
  rebuilds: readonly Rebuild[],
  featuresOfRequest: (request: number) => readonly string[],
): RebuildCoverage {
  const seen = entries.filter((entry) => entry.role === 'main' && !entry.rejected).flatMap((entry) => featuresOfRequest(entry.request));
  const compared = rebuilds.flatMap((rebuild) => {
    const baseline = comparisonAcross(entries, rebuild)?.baseline;
    return baseline === undefined ? [] : featuresOfRequest(baseline);
  });
  return { rebuilds: rebuilds.length, seen: [...new Set(seen)].toSorted(), compared: [...new Set(compared)].toSorted() };
}

export function rebuildCoverageLines(coverages: readonly RebuildCoverage[]): string[] {
  const rebuilt = coverages.filter((coverage) => coverage.rebuilds > 0);
  const seenIn = countScenarios(coverages.map((coverage) => coverage.seen));
  const comparedIn = countScenarios(coverages.map((coverage) => coverage.compared));
  const features = [...seenIn.keys()].toSorted();
  const never = features.filter((feature) => !comparedIn.has(feature));
  const compared = features.filter((feature) => comparedIn.has(feature));
  return [
    `缓存账本：重建历史之后被比较过的内容。${coverages.length} 个通过的场景里，${rebuilt.length} 个重启、重载、切换或分叉过会话；重建之后的请求延续了重建之前的请求，那个请求里的历史内容才算比较过。`,
    '',
    never.length === 0 ? '出现过的历史内容都在重建之后被比较过。' : `出现过、但从没在重建之后被比较过的 ${never.length} 种：`,
    ...never.map((feature) => `- \`${feature}\`：${seenIn.get(feature) ?? 0} 个场景里出现`),
    '',
    `<details><summary>在重建之后被比较过的 ${compared.length} 种</summary>`,
    '',
    ...compared.map((feature) => `- \`${feature}\`：${seenIn.get(feature) ?? 0} 个场景里出现，${comparedIn.get(feature) ?? 0} 个场景在重建之后比较过`),
    '',
    '</details>',
  ];
}

function hadHistoryBefore(entries: readonly PromptCacheEntry[], rebuild: Rebuild): boolean {
  return entries.some((entry) => entry.role === 'main' && !entry.rejected && entry.request < rebuild.before);
}

function comparisonAcross(entries: readonly PromptCacheEntry[], rebuild: Rebuild): PromptCacheEntry | undefined {
  return entries.find(
    (entry) =>
      (entry.role === 'main' || entry.role === 'compaction') &&
      !entry.rejected &&
      entry.request >= rebuild.after &&
      entry.baseline !== undefined &&
      entry.baseline < rebuild.before &&
      entry.break === undefined,
  );
}

function countScenarios(lists: readonly (readonly string[])[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const list of lists) for (const feature of list) counts.set(feature, (counts.get(feature) ?? 0) + 1);
  return counts;
}
