export const SESSION_LIFECYCLE_BATCH_CONCURRENCY = 8;

export async function mapBatchOrdered<T, R>(
  items: readonly T[],
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const outcomes: R[] = items.map(() => undefined as R);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(SESSION_LIFECYCLE_BATCH_CONCURRENCY, items.length) },
    async () => {
      while (next < items.length) {
        const index = next++;
        outcomes[index] = await fn(items[index] as T);
      }
    },
  );
  await Promise.all(workers);
  return outcomes;
}
