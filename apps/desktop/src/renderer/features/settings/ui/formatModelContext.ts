export function formatModelContext(size: string): string {
  const n = Number(size);
  if (!Number.isFinite(n) || n <= 0) return size;
  if (n >= 1048576) return `${Math.round(n / 1048576)}M`;
  if (n >= 1024) return `${Math.round(n / 1024)}k`;
  return size;
}
