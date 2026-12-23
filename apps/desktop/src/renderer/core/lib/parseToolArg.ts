export function parseToolArg(arg: string): Record<string, unknown> | null {
  const s = arg.trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return null;
  try {
    const v: unknown = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
