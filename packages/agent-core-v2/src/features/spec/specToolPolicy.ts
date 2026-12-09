export type SpecFormat = 'legacy' | 'ledger-v1';
export type SpecRunPhase = 'authoring' | 'implementing' | 'verifying';
export type SpecAgentRole = 'main' | 'spec-worker' | 'spec-verifier';

export interface SpecToolPolicyInput {
  readonly format: SpecFormat;
  readonly phase: SpecRunPhase;
  readonly agent: SpecAgentRole;
  readonly tool: string;
  readonly path?: string;
  readonly specDir: string;
  readonly allowedPaths?: readonly string[];
  readonly delegatedProfile?: string;
}

export interface SpecToolPolicyDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

const SHELL_TOOLS = new Set(['Bash', 'Shell', 'Terminal']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);

export function isPathWithin(path: string, dir: string): boolean {
  const normalizedPath = path.replaceAll('\\', '/').replace(/\/+$/, '');
  const normalizedDir = dir.replaceAll('\\', '/').replace(/\/+$/, '');
  return normalizedPath === normalizedDir || normalizedPath.startsWith(`${normalizedDir}/`);
}

export function specAgentProfileAllowed(profile: string | undefined): boolean {
  return profile === 'spec-worker' || profile === 'spec-verifier';
}

export function evaluateSpecToolPolicy(input: SpecToolPolicyInput): SpecToolPolicyDecision {
  if (input.format === 'legacy') return { allowed: true };
  const tool = input.tool;
  if (input.phase === 'authoring') {
    if (SHELL_TOOLS.has(tool)) {
      return { allowed: false, reason: 'ledger-v1 authoring does not allow shell tools' };
    }
    if (WRITE_TOOLS.has(tool) && input.path !== undefined && !isPathWithin(input.path, input.specDir)) {
      return { allowed: false, reason: 'ledger-v1 authoring can only write inside the spec directory' };
    }
    return { allowed: true };
  }

  if (input.agent === 'spec-worker') {
    if (input.path !== undefined && input.path.endsWith('/tasks.md')) {
      return { allowed: false, reason: 'spec-worker cannot read tasks.md' };
    }
    if (!READ_TOOLS.has(tool) && !WRITE_TOOLS.has(tool)) {
      return { allowed: false, reason: 'spec-worker may only Read, Write or Edit' };
    }
    if (WRITE_TOOLS.has(tool)) {
      if (input.path !== undefined && input.path.endsWith('/tasks.md')) {
        return { allowed: false, reason: 'spec-worker cannot write tasks.md' };
      }
      if (
        input.allowedPaths !== undefined &&
        input.allowedPaths.length > 0 &&
        (input.path === undefined || !input.allowedPaths.some((allowed) => isPathWithin(input.path ?? '', allowed)))
      ) {
        return { allowed: false, reason: 'spec-worker may only write Target-Files and Target-Tests' };
      }
    }
    return { allowed: true };
  }

  if (input.agent === 'spec-verifier') {
    if (READ_TOOLS.has(tool) || SHELL_TOOLS.has(tool)) return { allowed: true };
    return { allowed: false, reason: 'spec-verifier is read-only' };
  }

  if (input.phase === 'implementing') {
    if (SHELL_TOOLS.has(tool)) {
      return { allowed: false, reason: 'ledger-v1 implementing does not allow Bash on the main agent' };
    }
    if (WRITE_TOOLS.has(tool) && input.path !== undefined && !isPathWithin(input.path, input.specDir)) {
      return { allowed: false, reason: 'ledger-v1 implementing can only write inside the spec directory' };
    }
    if (tool === 'Agent' && !specAgentProfileAllowed(input.delegatedProfile)) {
      return { allowed: false, reason: 'only spec-worker or spec-verifier may be delegated' };
    }
  }
  return { allowed: true };
}
