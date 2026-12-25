import type { AppProjectMergePreview } from '../../core/api';

export type MergePreviewItem = AppProjectMergePreview['items'][number];
export type NotInMainState = 'solving' | 'working' | 'pullRequest' | 'inTheWay' | 'branch';

export function openPullRequest(item: MergePreviewItem): MergePreviewItem['pullRequest'] {
  return item.pullRequest?.state === 'open' ? item.pullRequest : undefined;
}

function isFinished(item: MergePreviewItem): boolean {
  return item.finished ?? item.blockedBy !== 'working';
}

export function notInMainState(item: MergePreviewItem): NotInMainState {
  if (item.finishing === true) return 'solving';
  if (item.blockedBy === 'working') return 'working';
  if (openPullRequest(item) !== undefined) return 'pullRequest';
  return item.blockedBy === 'main_dirty' ? 'inTheWay' : 'branch';
}

export function notInMain(items: readonly MergePreviewItem[]): MergePreviewItem[] {
  return items
    .filter((item) => item.pullRequest?.state !== 'merged')
    .toSorted((a, b) => Number(isFinished(b)) - Number(isFinished(a)));
}
