export function downloadTimeLeftMs(receivedBytes: number, totalBytes: number, bytesPerSecond: number | undefined): number | undefined {
  if (totalBytes <= 0 || bytesPerSecond === undefined || !(bytesPerSecond > 0) || receivedBytes > totalBytes) return undefined;
  return ((totalBytes - receivedBytes) * 1_000) / bytesPerSecond;
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export function formatDownloadBytes(value: number): string {
  let amount = Math.max(0, value);
  let unit = 0;
  while (amount >= 1_024 && unit < BYTE_UNITS.length - 1) {
    amount /= 1_024;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(amount)} B` : `${amount.toFixed(amount < 100 ? 1 : 0)} ${BYTE_UNITS[unit]}`;
}
