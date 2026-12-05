export interface NativeWindowInspection {
  covered: boolean;
  foreground: boolean;
  exStyle: number;
  topClass: string;
  style: number;
  window?: { x: number; y: number; width: number; height: number };
  monitor?: { x: number; y: number; width: number; height: number };
}

export function parseNativeWindowInspection(stdout: string): NativeWindowInspection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error('diagnostics-overlay-inspect-invalid');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('diagnostics-overlay-inspect-invalid');
  }
  const inspection = parsed as Record<string, unknown>;
  if (typeof inspection['covered'] !== 'boolean') {
    throw new Error('diagnostics-overlay-inspect-invalid');
  }
  return inspection as unknown as NativeWindowInspection;
}
