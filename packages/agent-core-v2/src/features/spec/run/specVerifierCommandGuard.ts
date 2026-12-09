const ALLOWED_PREFIXES = [
  'bun test',
  'bun run test',
  'bun run typecheck',
  'bun run check:lint',
  'bun run check:deep-imports',
  'bun run check:boundaries',
  'bun run check:prompt-ownership',
  'tsc --noEmit',
  'vitest run',
  'git status',
  'git diff',
] as const;

const REJECTED = [
  /\bbun\s+-e\b/,
  /\bnode\s+-e\b/,
  /\bpython\s+-c\b/,
  /\b(?:sh|bash)\s+-c\b/,
  /(^|[^>])>(?!>)/,
  /\btee\b/,
  /\brm\b/,
  /\bmv\b/,
  /\bcp\b/,
  /\bmkdir\b/,
  /\btouch\b/,
  /\bgit\s+commit\b/,
] as const;

export interface SpecVerifierCommandDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

export function isSpecVerifierCommandAllowed(
  command: string,
  workspace: string,
): SpecVerifierCommandDecision {
  const trimmed = command.trim();
  if (trimmed === '') return { allowed: false, reason: 'empty command' };
  for (const pattern of REJECTED) {
    if (pattern.test(trimmed)) return { allowed: false, reason: 'command contains a forbidden operation' };
  }
  const cd = /^cd\s+(\S+)\s*&&\s*(.+)$/.exec(trimmed);
  if (cd !== null) {
    const target = cd[1] ?? '';
    const rest = cd[2] ?? '';
    if (isAbsoluteOutside(target, workspace)) {
      return { allowed: false, reason: 'cd target is outside the workspace' };
    }
    return isSpecVerifierCommandAllowed(rest, workspace);
  }
  if (!ALLOWED_PREFIXES.some((prefix) => trimmed === prefix || trimmed.startsWith(`${prefix} `))) {
    return { allowed: false, reason: 'command is not on the verifier allowlist' };
  }
  if (hasAbsolutePathOutside(trimmed, workspace)) {
    return { allowed: false, reason: 'absolute path is outside the workspace' };
  }
  return { allowed: true };
}

function isAbsoluteOutside(target: string, workspace: string): boolean {
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(target)) return false;
  const normalizedTarget = target.replaceAll('\\', '/').replace(/\/+$/, '');
  const normalizedWorkspace = workspace.replaceAll('\\', '/').replace(/\/+$/, '');
  return normalizedTarget !== normalizedWorkspace && !normalizedTarget.startsWith(`${normalizedWorkspace}/`);
}

function hasAbsolutePathOutside(command: string, workspace: string): boolean {
  for (const token of command.split(/\s+/)) {
    if (isAbsoluteOutside(token, workspace)) return true;
  }
  return false;
}
