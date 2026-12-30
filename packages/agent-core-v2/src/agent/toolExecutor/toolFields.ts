const RESULT_TOOL_FIELD_KEYS: ReadonlySet<string> = new Set([
  'note',
  'brief',
  'isError',
  'spill',
  'truncated',
]);

export function progressToolFields(
  fields: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(fields).filter(([key, value]) => value !== undefined && !RESULT_TOOL_FIELD_KEYS.has(key)),
  );
}
