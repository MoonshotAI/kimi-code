export function formatDevicePlatform(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (value === 'darwin' || value.includes('mac')) return 'macOS';
  if (value.includes('win')) return 'Windows';
  if (value.includes('linux') || value.includes('ubuntu') || value.includes('debian')) return 'Linux';
  return raw.trim() || '—';
}
