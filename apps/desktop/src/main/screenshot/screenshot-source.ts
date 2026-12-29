export interface DisplaySourceLike {
  display_id: string;
}

export function findSingleDisplaySourceFallback<T extends DisplaySourceLike>(
  sources: readonly T[],
  displayCount: number,
): T | undefined {
  if (displayCount !== 1 || sources.length !== 1) return undefined;
  const source = sources[0]!;
  if (process.platform === 'linux' || source.display_id === '') return source;
  return undefined;
}
