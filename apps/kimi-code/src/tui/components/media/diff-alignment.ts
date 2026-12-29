export function buildDeletionTable(
  m: number,
  n: number,
  matches: (oldIndex: number, newIndex: number) => boolean,
): (i: number, j: number) => boolean {
  const longest = Math.max(m, n);
  let radius = Math.max(8, Math.abs(m - n));
  for (;;) {
    const lengths = new Uint32Array(n + 1);
    const rows: Uint8Array[] = [];
    for (let i = 1; i <= m; i++) {
      const start = Math.max(1, i - radius);
      const end = Math.min(n, i + radius);
      const deletes = new Uint8Array(end - start + 1);
      rows.push(deletes);
      let diagonal = lengths[start - 1]!;
      let left = 0;
      for (let j = start; j <= end; j++) {
        const above = lengths[j]!;
        if (matches(i - 1, j - 1)) {
          left = diagonal + 1;
        } else if (above > left) {
          left = above;
          deletes[j - start] = 1;
        }
        diagonal = above;
        lengths[j] = left;
      }
    }
    const maxUnmatched = longest - lengths[n]!;
    if (maxUnmatched <= radius) {
      return (i: number, j: number) => rows[i - 1]![j - Math.max(1, i - radius)] === 1;
    }
    const wider = radius * 4;
    radius = wider * 2 >= maxUnmatched ? maxUnmatched : wider;
  }
}
